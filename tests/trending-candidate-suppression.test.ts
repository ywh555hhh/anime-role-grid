// @vitest-environment node
/**
 * 热榜的候选级抑制（与模板统计同一条 k 口径，只是聚合维度不同）
 *
 * 背景（backlog 复核追加 P1「`/api/trending` 仍公开 1~2 票候选」，2026-12-05 人工
 * 拍板走方案 ③）：热榜没有模板维度，所以「候选级 k」在这里落成「榜维度的 `其他`
 * 桶」——逐候选独立贡献者不足 3 的**不进榜、不出现名字与自己的票数**，按周期
 * 汇总成一条 `其他`；`其他` 只在合计 ≥ 3 时出现，只报合计、不报有几个候选。
 * 三个周期（24h / week / all）一律同一规则，不按周期开特例。
 *
 * 这个文件用**真实 SQLite**（node:sqlite 内存库）跑 Worker 的真实 SQL + 读取端
 * handler，守住：
 *   1. 24h 里 2 票 + 1 票 → 榜上无具名候选，`其他` 合计 3
 *   2. 同上但合计 2 → `其他` 不出现；榜为空时接口仍是 200 + 空数组（不许 500/404）
 *   3. 三个周期用同一规则（只在 all 窗口达标的候选照样发布，其余周期各自抑制）
 *   4. 具名候选与 `其他` 同榜时 `其他` 排最后
 *
 * 反向守卫：把 `STATS_MIN_CONTRIBUTORS` 改回 1，第 1 条用例立刻变红（两个候选会
 * 带着各自的名字和精确票数进榜）。
 */
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestGet as trendingHandler } from '../functions/api/trending'
import {
    STATS_MIN_CONTRIBUTORS,
    STATS_OTHER_BUCKET_LABEL,
    TRENDING_SNAPSHOT_VERSION,
} from '../shared/stats-publish'
import worker from '../workers/snapshot-refresh/src/index'

const TEMPLATE = 'sixxy'

// ---------------------------------------------------------------- 边缘缓存桩

interface StoredEntry {
    body: string
    status: number
    headers: Record<string, string>
}

const cacheStore = new Map<string, StoredEntry>()

;(globalThis as unknown as { caches: unknown }).caches = {
    default: {
        async match(req: Request): Promise<Response | undefined> {
            const hit = cacheStore.get(req.url)
            if (!hit) return undefined
            return new Response(hit.body, { status: hit.status, headers: hit.headers })
        },
        async put(req: Request, res: Response): Promise<void> {
            cacheStore.set(req.url, {
                body: await res.text(),
                status: res.status,
                headers: Object.fromEntries(res.headers),
            })
        },
    },
}

// ---------------------------------------------------------------- 真实 SQLite + D1 适配

const SCHEMA = `
CREATE TABLE saves (
    id TEXT PRIMARY KEY,
    template_id TEXT NOT NULL,
    user_hash TEXT NOT NULL,
    custom_title TEXT,
    device_type TEXT,
    referer TEXT,
    idempotency_key TEXT,
    hash_version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE save_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    save_id TEXT NOT NULL,
    slot_index INTEGER,
    slot_label TEXT,
    character_name TEXT,
    img_url TEXT,
    bangumi_id INTEGER,
    item_category TEXT,
    subject_type TEXT
);
CREATE TABLE custom_templates (id TEXT PRIMARY KEY, type TEXT, title TEXT, config TEXT, created_at INTEGER);
CREATE TABLE statistics_cache (
    template_id TEXT NOT NULL,
    period TEXT NOT NULL,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (template_id, period)
);
CREATE TABLE snapshot_cache (key TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
`

function makeD1() {
    const sqlite = new DatabaseSync(':memory:')
    sqlite.exec(SCHEMA)

    const db = {
        prepare(sql: string) {
            let binds: unknown[] = []
            return {
                bind(...values: unknown[]) {
                    binds = values
                    return this
                },
                async first() {
                    return sqlite.prepare(sql).get(...(binds as never[])) ?? null
                },
                async all() {
                    return { results: sqlite.prepare(sql).all(...(binds as never[])) }
                },
                async run() {
                    sqlite.prepare(sql).run(...(binds as never[]))
                    return { success: true }
                },
            }
        },
        async batch(statements: Array<{ run: () => Promise<unknown> }>) {
            for (const statement of statements) await statement.run()
        },
    }

    return { sqlite, db }
}

interface SeedSave {
    user: string
    /** 该存档里的候选（热榜按 `item_category = 'character'` 过滤） */
    items: Array<{ bangumiId: number; name: string }>
    /** 存档时间距离现在的秒数（决定落在哪个周期窗口） */
    ageSeconds?: number
}

const HOUR = 3600
const DAY = 24 * HOUR

function seed(sqlite: DatabaseSync, saves: SeedSave[]): void {
    const now = Math.floor(Date.now() / 1000)
    for (const save of saves) {
        const saveId = crypto.randomUUID()
        sqlite
            .prepare(
                'INSERT INTO saves (id, template_id, user_hash, hash_version, created_at) VALUES (?, ?, ?, ?, ?)',
            )
            .run(saveId, TEMPLATE, save.user, 2, now - (save.ageSeconds ?? 60))
        save.items.forEach((item, index) => {
            sqlite
                .prepare(
                    `INSERT INTO save_items (save_id, slot_index, slot_label, character_name, img_url, bangumi_id, item_category)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(saveId, index, '本命', item.name, null, item.bangumiId, 'character')
        })
    }
}

/** 跑一次 Worker 的全量刷新（热榜 / 热门模板 / 统计三件套） */
async function refresh(sqlite: DatabaseSync, db: unknown): Promise<void> {
    const res = await worker.fetch(
        new Request('https://snapshot.internal/refresh', {
            method: 'POST',
            headers: { authorization: 'Bearer test-token' },
        }),
        { DB: db, REFRESH_TOKEN: 'test-token' } as never,
        {} as never,
    )
    const outcome = (await res.json()) as { failures: unknown[] }
    if (outcome.failures.length > 0) {
        throw new Error(`snapshot worker had failures: ${JSON.stringify(outcome.failures)}`)
    }
    void sqlite
}

const snapshotKey = (period: string) => `trending:v${TRENDING_SNAPSHOT_VERSION}:${period}`

function readSnapshot(sqlite: DatabaseSync, period: string): Array<Record<string, unknown>> {
    const row = sqlite
        .prepare('SELECT data FROM snapshot_cache WHERE key = ?')
        .get(snapshotKey(period)) as { data: string } | undefined
    return JSON.parse(String(row?.data ?? '[]')) as Array<Record<string, unknown>>
}

/** 走真实的读取端 handler（同时验证快照键与边缘缓存键的版本对齐） */
async function callTrendingApi(db: unknown, period = '24h'): Promise<{
    status: number
    json: { results: Array<Record<string, unknown>> }
}> {
    const res = await trendingHandler({
        request: new Request(`https://oshigrid.me/api/trending?period=${period}`),
        env: { DB: db },
        waitUntil: () => undefined,
    } as never)
    return { status: res.status, json: (await res.json()) as { results: Array<Record<string, unknown>> } }
}

const A = { bangumiId: 42, name: '角色 A' }
const B = { bangumiId: 7, name: '角色 B' }
const C = { bangumiId: 8, name: '角色 C' }

/** 热榜的 `其他` 条目：带显式 `other: true` 标记（前端不靠 id/名字识别） */
const otherEntry = (count: number) => ({
    name: STATS_OTHER_BUCKET_LABEL,
    id: null,
    image: null,
    count,
    other: true as const,
})

/** 24h 窗口里 2 票 + 1 票：两个候选都不足 k */
const TWO_ONE_RECENT: SeedSave[] = [
    { user: 'voter-1', items: [A] },
    { user: 'voter-2', items: [A] },
    { user: 'voter-3', items: [B] },
]

/** 24h 窗口里只有一个 2 票候选：合计 2 < k → 榜应为空 */
const TWO_RECENT: SeedSave[] = [
    { user: 'voter-1', items: [A] },
    { user: 'voter-2', items: [A] },
]

/**
 * 一个人在同一天投了三个不同候选：每个候选 1 票、合计 3，但独立贡献者只有 1 个。
 * 桶的准入必须看独立贡献者，不能只看票数合计，否则 `其他: 3` 就等于告诉别人
 * 「今天只有 1 个人在投」。
 */
const ONE_USER_THREE_CANDIDATES: SeedSave[] = [
    { user: 'lone-voter', items: [A, B, C] },
]

/** 对照组：3 个不同的人各投 1 个候选（合计 3、独立贡献者 3）→ 桶应该出现 */
const THREE_USERS_THREE_CANDIDATES: SeedSave[] = [
    { user: 'voter-1', items: [A] },
    { user: 'voter-2', items: [B] },
    { user: 'voter-3', items: [C] },
]

beforeEach(() => {
    cacheStore.clear()
})

// ---------------------------------------------------------------- 用例

describe('合并桶按独立贡献者准入，不只按票数合计', () => {
    it('一个人投了 3 个候选（合计 3、独立贡献者 1）→ 三个周期都不出现 `其他`', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, ONE_USER_THREE_CANDIDATES)
        await refresh(sqlite, db)

        for (const period of ['24h', 'week', 'all']) {
            expect(readSnapshot(sqlite, period)).toEqual([])
        }
        const { json } = await callTrendingApi(db, '24h')
        expect(json).toEqual({ results: [] })
    })

    it('对照组：3 个不同的人各投 1 个候选 → `其他` 合计 3 出现', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, THREE_USERS_THREE_CANDIDATES)
        await refresh(sqlite, db)

        expect(readSnapshot(sqlite, '24h')).toEqual([otherEntry(3)])
    })
})

describe('热榜候选级抑制（与统计同一条 k 口径）', () => {
    it('24h 里 2 票 + 1 票 → 榜上无具名候选，`其他` 合计 3', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, TWO_ONE_RECENT)
        await refresh(sqlite, db)

        const snapshot = readSnapshot(sqlite, '24h')
        expect(snapshot).toEqual([otherEntry(STATS_MIN_CONTRIBUTORS)])

        // 两个候选的名字与各自的精确票数一个字都不能出现
        const serialized = JSON.stringify(snapshot)
        expect(serialized).not.toContain('角色 A')
        expect(serialized).not.toContain('角色 B')
        expect(serialized).not.toContain('"count":1')
        expect(serialized).not.toContain('"count":2')

        // 读取端（新的快照键 + 边缘缓存键）返回同样的内容
        const { status, json } = await callTrendingApi(db, '24h')
        expect(status).toBe(200)
        expect(json.results).toEqual([otherEntry(STATS_MIN_CONTRIBUTORS)])
    })

    it('合计 2 < k → `其他` 不出现，榜为空且接口仍返回 200 空数组', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, TWO_RECENT)
        await refresh(sqlite, db)

        expect(readSnapshot(sqlite, '24h')).toEqual([])

        const { status, json } = await callTrendingApi(db, '24h')
        expect(status).toBe(200)
        expect(json).toEqual({ results: [] })
    })

    it('三个周期一律用同一规则：只在 all 窗口达标的候选照样发布，其余周期各自抑制', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, [
            // A 的 3 票都在 7 天前 → 只有 all 窗口达标
            { user: 'a1', items: [A], ageSeconds: 10 * DAY },
            { user: 'a2', items: [A], ageSeconds: 10 * DAY },
            { user: 'a3', items: [A], ageSeconds: 10 * DAY },
            // B 只有 2 票且是刚刚 → 三个窗口都不足 k
            { user: 'b1', items: [B] },
            { user: 'b2', items: [B] },
        ])
        await refresh(sqlite, db)

        // 24h / week：A 的票不在窗口内，B 只有 2 票 → 空榜
        expect(readSnapshot(sqlite, '24h')).toEqual([])
        expect(readSnapshot(sqlite, 'week')).toEqual([])
        // all：A 3 票正常发布；B 的合计 2 < k，不出现 `其他`
        expect(readSnapshot(sqlite, 'all')).toEqual([
            { name: '角色 A', id: 42, image: null, count: 3 },
        ])
    })

    it('具名候选与 `其他` 同榜时，`其他` 排最后', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, [
            // A 3 票 → 达标发布
            { user: 'a1', items: [A] },
            { user: 'a2', items: [A] },
            { user: 'a3', items: [A] },
            // B 2 票 + C 1 票 → 合计 3，进 `其他`
            { user: 'b1', items: [B] },
            { user: 'b2', items: [B] },
            { user: 'c1', items: [C] },
        ])
        await refresh(sqlite, db)

        const board = readSnapshot(sqlite, '24h')
        expect(board).toEqual([
            { name: '角色 A', id: 42, image: null, count: 3 },
            otherEntry(3),
        ])
        // 桶固定最后，且不透露被合并了几个候选
        expect(board[board.length - 1].name).toBe(STATS_OTHER_BUCKET_LABEL)
        expect(JSON.stringify(board)).not.toContain('角色 B')
        expect(JSON.stringify(board)).not.toContain('角色 C')
    })
})
