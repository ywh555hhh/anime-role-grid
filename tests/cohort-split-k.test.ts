// @vitest-environment node
/**
 * 分队列 k（v1 / v2 各自计数、取 max、永不相加）
 *
 * 背景（2026-12-06）：0008 为了堵「同一个人 v1/v2 各算一票」把 v1 整段排除，
 * 结果 12,880 个 v1 已达标的具名候选全部消失。正确做法不是把两个队列相加，
 * 而是**分队列计数后取最大值**：
 *
 *     contributors = max(distinct user_hash where hash_version=1,
 *                        distinct user_hash where hash_version=2)
 *     发布条件 = contributors >= k
 *
 * 这样既恢复 v1 历史数据（3 个不同 v1 哈希 = 3 个不同出网地址，与 0008 之前
 * 口径一致），又不会把「同一个人 v1 一票 + v2 一票」算成 2 个人。
 *
 * 这个文件是**反向守卫**：下面每一条都必须在「相加」的实现下变红。
 *   ① 1 v1 + 2 v2 同一候选 → 不发布（max=2）
 *   ② 3 v1 同一候选 → 发布（count=3）
 *   ③ 3 v2 同一候选 → 发布（count=3）
 *   ④ 2 v1 + 1 v2 同一候选 → 不发布（合计=3，max=2）
 *   ⑤ 同一个人 v1 + v2 再 + 1 个真人 v2 → 不发布（max 仍是 2）
 *   ⑥ 模板级：1 v1 + 2 v2 分散在不同候选 → 模板整体抑制（max=2）
 *   ⑦ 桶：两个被抑制候选的 v1 合计 3、v2 合计 3 → `其他` 出现（跨队列只取 max）
 *   ⑧ 桶：v1 合计 1、v2 合计 2 → `其他` 不出现（合计 3 也不许跨队列凑）
 * 热榜同样跑 ①②④（同一份 SQL 规则，聚合维度不同）。
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestGet as statsHandler } from '../functions/api/stats/[templateId]'
import { onRequestGet as trendingHandler } from '../functions/api/trending'
import {
    STATS_MIN_CONTRIBUTORS,
    STATS_OTHER_BUCKET_LABEL,
    TRENDING_SNAPSHOT_VERSION,
    decodeStatsSnapshot,
} from '../shared/stats-publish'
import worker from '../workers/snapshot-refresh/src/index'

const TEMPLATE = 'sixxy'

// ---------------------------------------------------------------- 边缘缓存桩

const cacheStore = new Map<string, { body: string; status: number; headers: Record<string, string> }>()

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
    items: Array<{ bangumiId: number; name: string; slot?: string }>
    hashVersion?: number
    ageSeconds?: number
}

function seed(sqlite: DatabaseSync, saves: SeedSave[]): void {
    const now = Math.floor(Date.now() / 1000)
    for (const save of saves) {
        const saveId = crypto.randomUUID()
        sqlite
            .prepare(
                'INSERT INTO saves (id, template_id, user_hash, hash_version, created_at) VALUES (?, ?, ?, ?, ?)',
            )
            .run(
                saveId,
                TEMPLATE,
                save.user,
                save.hashVersion ?? 2,
                now - (save.ageSeconds ?? 60),
            )
        save.items.forEach((item, index) => {
            sqlite
                .prepare(
                    `INSERT INTO save_items (save_id, slot_index, slot_label, character_name, img_url, bangumi_id, item_category)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    saveId,
                    index,
                    item.slot ?? '本命',
                    item.name,
                    null,
                    item.bangumiId,
                    'character',
                )
        })
    }
}

const A = { bangumiId: 42, name: '角色 A' }
const B = { bangumiId: 7, name: '角色 B' }
const other = (count: number) => ({
    name: STATS_OTHER_BUCKET_LABEL,
    id: null,
    image: null,
    count,
    other: true as const,
})

async function runWorker(sqlite: DatabaseSync, db: unknown): Promise<void> {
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

async function statsApi(db: unknown): Promise<{ json: unknown; source: string | null }> {
    const res = await statsHandler({
        request: new Request(`https://oshigrid.me/api/stats/${TEMPLATE}?period=all`),
        env: { DB: db },
        params: { templateId: TEMPLATE },
        waitUntil: () => undefined,
    } as never)
    return { json: await res.json(), source: res.headers.get('X-Stats-Source') }
}

/** 读端与 Worker 两条路径都必须给出同一个结果 */
async function bothStatsPaths(saves: SeedSave[]): Promise<{ api: unknown; snapshot: unknown }> {
    const { sqlite, db } = makeD1()
    seed(sqlite, saves)
    const { json } = await statsApi(db)

    sqlite.prepare('DELETE FROM statistics_cache').run()
    await runWorker(sqlite, db)
    const row = sqlite
        .prepare('SELECT data FROM statistics_cache WHERE template_id = ? AND period = ?')
        .get(TEMPLATE, 'all') as { data: string } | undefined
    const snapshot = row ? decodeStatsSnapshot(JSON.parse(row.data)) : null
    return { api: json, snapshot }
}

function trendingSnapshot(sqlite: DatabaseSync, period: string): Array<Record<string, unknown>> {
    const row = sqlite
        .prepare('SELECT data FROM snapshot_cache WHERE key = ?')
        .get(`trending:v${TRENDING_SNAPSHOT_VERSION}:${period}`) as { data: string } | undefined
    return JSON.parse(String(row?.data ?? '[]')) as Array<Record<string, unknown>>
}

async function trendingPath(saves: SeedSave[]): Promise<{
    snapshot: Array<Record<string, unknown>>
    json: { results: Array<Record<string, unknown>> }
}> {
    const { sqlite, db } = makeD1()
    seed(sqlite, saves)
    await runWorker(sqlite, db)
    const res = await trendingHandler({
        request: new Request('https://oshigrid.me/api/trending?period=24h'),
        env: { DB: db },
        waitUntil: () => undefined,
    } as never)
    return { snapshot: trendingSnapshot(sqlite, '24h'), json: (await res.json()) as never }
}

beforeEach(() => {
    cacheStore.clear()
})

// ---------------------------------------------------------------- 文档口径

describe('文档必须与新口径一致（不能再说 v1 被排除）', () => {
    const ROOT = fileURLToPath(new URL('../', import.meta.url))

    it('README 隐私节写「分队列 / 取最大值」，不再写 v1 显式排除', () => {
        const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
        expect(readme).toContain('分队列计数、跨队列取最大值')
        expect(readme).toContain('MAX(distinct user_hash where hash_version = 1')
        expect(readme).not.toContain('统一记为版本 1 并**显式排除**')
    })

    it('DEPLOY-ORDER 有 0.6 节并写明上线顺序与自证数字', () => {
        const doc = fs.readFileSync(path.join(ROOT, 'docs/DEPLOY-ORDER.md'), 'utf8')
        expect(doc).toContain('## 0.6 分队列 k')
        expect(doc).toContain('12,880')
        expect(doc).toContain('MAX(distinct user_hash where hash_version = 1')
        expect(doc).toContain('任何地方都不把两个队列相加')
        expect(doc).toContain('diagnose-trending.mjs')
    })
})

// ---------------------------------------------------------------- 统计：候选级

describe('统计候选级：分队列取 max，跨队列永不相加', () => {
    it('① 1 v1 + 2 v2 同一候选（合计 3，max 2）→ 模板与候选都不发布', async () => {
        const { api, snapshot } = await bothStatsPaths([
            { user: 'old-1', hashVersion: 1, items: [A] },
            { user: 'cur-1', items: [A] },
            { user: 'cur-2', items: [A] },
        ])

        expect(api).toEqual({ suppressed: true, minContributors: STATS_MIN_CONTRIBUTORS })
        expect(snapshot).toBeNull()
    })

    it('② 3 个 v1 用户同一候选 → 正常发布（历史数据恢复）', async () => {
        const { api, snapshot } = await bothStatsPaths([
            { user: 'old-1', hashVersion: 1, items: [A] },
            { user: 'old-2', hashVersion: 1, items: [A] },
            { user: 'old-3', hashVersion: 1, items: [A] },
        ])

        const expected = { 本命: [{ name: '角色 A', id: 42, image: null, count: 3 }] }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)
    })

    it('③ 3 个 v2 用户同一候选 → 正常发布（不回归旧行为）', async () => {
        const { api, snapshot } = await bothStatsPaths([
            { user: 'cur-1', items: [A] },
            { user: 'cur-2', items: [A] },
            { user: 'cur-3', items: [A] },
        ])

        const expected = { 本命: [{ name: '角色 A', id: 42, image: null, count: 3 }] }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)
    })

    it('④ 2 v1 + 1 v2 同一候选（合计 3，max 2）→ 不发布', async () => {
        const { api, snapshot } = await bothStatsPaths([
            { user: 'old-1', hashVersion: 1, items: [A] },
            { user: 'old-2', hashVersion: 1, items: [A] },
            { user: 'cur-1', items: [A] },
        ])

        expect(api).toEqual({ suppressed: true, minContributors: STATS_MIN_CONTRIBUTORS })
        expect(snapshot).toBeNull()
    })

    it('⑤ 同一个人 v1 + v2 再 + 1 个真人 v2 → 不发布（0008 的漏洞不得复活）', async () => {
        const { api } = await bothStatsPaths([
            { user: 'same-person-old-hash', hashVersion: 1, items: [A] },
            { user: 'same-person-new-hash', items: [A] },
            { user: 'real-other', items: [A] },
        ])

        expect(api).toEqual({ suppressed: true, minContributors: STATS_MIN_CONTRIBUTORS })
    })

    it('⑥ 模板级：1 v1 + 2 v2 分散在不同候选（合计 3，max 2）→ 整模板抑制', async () => {
        const { api, snapshot } = await bothStatsPaths([
            { user: 'old-1', hashVersion: 1, items: [A] },
            { user: 'cur-1', items: [B] },
            { user: 'cur-2', items: [{ bangumiId: 9, name: '角色 C' }] },
        ])

        expect(api).toEqual({ suppressed: true, minContributors: STATS_MIN_CONTRIBUTORS })
        expect(snapshot).toBeNull()
    })
})

// ---------------------------------------------------------------- 统计：其他桶

describe('统计其他桶：队列内求和，跨队列只取 max', () => {
    const templateGate = [
        { user: 'gate-1', items: [{ bangumiId: 900, name: '副推', slot: '副推' }] },
        { user: 'gate-2', items: [{ bangumiId: 900, name: '副推', slot: '副推' }] },
        { user: 'gate-3', items: [{ bangumiId: 900, name: '副推', slot: '副推' }] },
    ]

    it('⑦ 两个被抑制候选：v1 合计 3、v2 合计 3 → 其他取 max = 3 出现', async () => {
        // A: 1 v1 + 2 v2（max 2）；B: 2 v1 + 1 v2（max 2）
        const { api } = await bothStatsPaths([
            ...templateGate,
            { user: 'a-old', hashVersion: 1, items: [A] },
            { user: 'a-cur1', items: [A] },
            { user: 'a-cur2', items: [A] },
            { user: 'b-old1', hashVersion: 1, items: [B] },
            { user: 'b-old2', hashVersion: 1, items: [B] },
            { user: 'b-cur', items: [B] },
        ])

        expect(api).toEqual({ 副推: [{ name: '副推', id: 900, image: null, count: 3 }], 本命: [other(3)] })
    })

    it('⑧ 两个被抑制候选：v1 合计 1、v2 合计 2（相加=3）→ 其他不得出现', async () => {
        const { api } = await bothStatsPaths([
            ...templateGate,
            // A: 1 v1；B: 2 v2
            { user: 'a-old', hashVersion: 1, items: [A] },
            { user: 'b-cur1', items: [B] },
            { user: 'b-cur2', items: [B] },
        ])

        expect(api).toEqual({ 副推: [{ name: '副推', id: 900, image: null, count: 3 }] })
        expect(JSON.stringify(api)).not.toContain(STATS_OTHER_BUCKET_LABEL)
    })
})

// ---------------------------------------------------------------- 热榜

describe('热榜：同一套分队列规则', () => {
    it('① 1 v1 + 2 v2 同一候选（合计 3，max 2）→ 不进榜、也不够桶', async () => {
        const { snapshot, json } = await trendingPath([
            { user: 'old-1', hashVersion: 1, items: [A] },
            { user: 'cur-1', items: [A] },
            { user: 'cur-2', items: [A] },
        ])

        expect(snapshot).toEqual([])
        expect(json.results).toEqual([])
    })

    it('② 3 个 v1 用户同一候选 → 具名进榜，count 3', async () => {
        const { snapshot } = await trendingPath([
            { user: 'old-1', hashVersion: 1, items: [A] },
            { user: 'old-2', hashVersion: 1, items: [A] },
            { user: 'old-3', hashVersion: 1, items: [A] },
        ])

        expect(snapshot).toEqual([{ name: '角色 A', id: 42, image: null, count: 3 }])
    })

    it('④ 2 v1 + 1 v2 同一候选（合计 3，max 2）→ 不进榜，且桶也不达标', async () => {
        const { snapshot } = await trendingPath([
            { user: 'old-1', hashVersion: 1, items: [A] },
            { user: 'old-2', hashVersion: 1, items: [A] },
            { user: 'cur-1', items: [A] },
            { user: 'lone-cur', items: [B] },
        ])

        // A 不达标；被抑制队列的合计 v1=2、v2=2 → 跨队列 max 仍是 2，桶不出现。
        // （若实现改成 v1 + v2，这里会冒出一个 其他: 3/4 的桶）
        expect(snapshot).toEqual([])
    })
})
