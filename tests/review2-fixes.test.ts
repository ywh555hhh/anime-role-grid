// @vitest-environment node
/**
 * 第二轮只读复核（2026-12-05，基线 `8ba5c31`）报出的**我们自己引入**的问题，
 * 逐条写成真实 SQLite 用例：
 *
 *   1. **[P1] 热榜混算哈希版本**：同一个 IP 升级前（v1）与升级后（v2）是两个不同的
 *      `user_hash`，热榜原来不筛版本 → 一个人被算成两个贡献者 → 1 个真人 + 1 个旧行
 *      就能让候选凑到 3 票被具名发布。修：热榜的 `per_cand_user` 加
 *      `STATS_HASH_VERSION_PREDICATE`。
 *   2. **[P2] 损坏的快照 JSON 让条件 UPSERT 抛错**：`json_extract` 遇到非法 JSON 直接
 *      报 `malformed JSON`（`COALESCE` 接不住），于是「读端发现坏行 → 重算 → 覆盖」的
 *      自愈路径变成 503。修：先用 `json_valid` 判一次，坏行按 0 处理。
 *   3. **[P2] `COUNT(*)` 把 `NULL user_hash` 算成一票**：正式 schema 允许 `user_hash`
 *      为 NULL，`GROUP BY` 会给它留一组，`COUNT(*)` 把这一组算成一个人。旧的
 *      `COUNT(DISTINCT user_hash)` 天然忽略 NULL，改成「候选 × 用户」粒度后必须显式排除。
 *   4. **[P3] 热榜把「没有 Bangumi id」的条目算进 `其他` 的合计**：那类行进得了
 *      `hidden_votes`（按 id 分组，NULL 自成一组的 `cAll`），却 join 不上 `hidden_users`，
 *      于是 `其他` 的票数比人数多。修：热榜源头筛 `si.bangumi_id > 0`。
 *
 * 反向守卫：把上面任一处修回旧写法，对应用例变红（见每个用例的注释）。
 */
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestGet as statsHandler } from '../functions/api/stats/[templateId]'
import {
    SAVE_HASH_VERSION,
    STATS_MIN_CONTRIBUTORS,
    decodeStatsSnapshot,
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
    user_hash TEXT,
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
    /** `null` 模拟 schema 允许但历史遗留的空哈希 */
    user: string | null
    items: Array<{ bangumiId: number | null; name: string; slot?: string; category?: string }>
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
                save.hashVersion ?? SAVE_HASH_VERSION,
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
                    item.category ?? 'character',
                )
        })
    }
}

async function callStats(db: unknown): Promise<{ status: number; json: unknown }> {
    const res = await statsHandler({
        request: new Request(`https://oshigrid.me/api/stats/${TEMPLATE}?period=all`),
        env: { DB: db },
        params: { templateId: TEMPLATE },
        waitUntil: () => undefined,
    } as never)
    return { status: res.status, json: await res.json() }
}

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

function trendingBoard(sqlite: DatabaseSync, period: string): Array<Record<string, unknown>> {
    const row = sqlite
        .prepare('SELECT data FROM snapshot_cache WHERE key = ?')
        .get(`trending:v2:${period}`) as { data: string } | undefined
    return JSON.parse(String(row?.data ?? '[]')) as Array<Record<string, unknown>>
}

beforeEach(() => {
    cacheStore.clear()
})

// ---------------------------------------------------------------- 用例

describe('复核第二轮：哈希版本 / NULL 哈希 / 坏 JSON / 无 id', () => {
    it('[P1] 热榜不混算哈希版本：一个真人的新旧两行加另一个真人 → 只有 2 票，不具名', async () => {
        // person-1 升级前（v1）与升级后（v2）各一行 = 同一个人
        const { sqlite, db } = makeD1()
        seed(sqlite, [
            { user: 'person-1-old', hashVersion: 1, items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'person-1', hashVersion: 2, items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'person-2', hashVersion: 2, items: [{ bangumiId: 42, name: '角色 A' }] },
        ])
        await refresh(sqlite, db)

        // 真人是 2 个 → 不足 k，既不能具名，也不能凑出 `其他`（桶内也只有 2 个人）
        expect(trendingBoard(sqlite, '24h')).toEqual([])
        expect(trendingBoard(sqlite, 'all')).toEqual([])
    })

    it('[P2] 损坏的快照 JSON 不会让重算写入抛错（坏行被覆盖，接口 200 而不是 503）', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, [
            { user: 'a1', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a2', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a3', items: [{ bangumiId: 42, name: '角色 A' }] },
        ])
        // 「坏行」：不是合法 JSON。读端会当 miss 重算，写入时旧实现会在
        // json_extract 上抛 malformed JSON（COALESCE 接不住）→ 503。
        sqlite
            .prepare(
                'INSERT OR REPLACE INTO statistics_cache (template_id, period, data, updated_at) VALUES (?, ?, ?, ?)',
            )
            .run(TEMPLATE, 'all', '{not json', Math.floor(Date.now() / 1000))

        const first = await callStats(db)
        expect(first.status).toBe(200)
        expect(first.json).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        })

        // 坏行已被合法快照覆盖（自愈成功）
        const row = sqlite
            .prepare('SELECT data FROM statistics_cache WHERE template_id = ? AND period = ?')
            .get(TEMPLATE, 'all') as { data: string }
        expect(decodeStatsSnapshot(JSON.parse(row.data))).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        })

        // 第二次请求也不再 503
        cacheStore.clear()
        const second = await callStats(db)
        expect(second.status).toBe(200)
    })

    it('[P2] `NULL user_hash` 不算一票：2 个真哈希 + 1 个 NULL 不能把候选凑到 k', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, [
            { user: 'voter-1', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'voter-2', items: [{ bangumiId: 42, name: '角色 A' }] },
            // schema 允许 NULL user_hash（历史行）；hash_version 标当前版本才能进聚合
            { user: null, items: [{ bangumiId: 42, name: '角色 A' }] },
            // 另一个格子凑够模板门槛（3 个真哈希）
            {
                user: 'other-1',
                items: [{ bangumiId: 7, name: '副推角色', slot: '副推' }],
            },
            {
                user: 'other-2',
                items: [{ bangumiId: 7, name: '副推角色', slot: '副推' }],
            },
            {
                user: 'other-3',
                items: [{ bangumiId: 7, name: '副推角色', slot: '副推' }],
            },
        ])

        const { status, json } = await callStats(db)
        expect(status).toBe(200)
        // 本命：只有 2 个真哈希（NULL 不算）→ 不发布、也凑不出 `其他`
        expect(json).toEqual({
            副推: [{ name: '副推角色', id: 7, image: null, count: 3 }],
        })
        expect(JSON.stringify(json)).not.toContain('角色 A')
    })

    it('[P3] 合法但结构坏的行（v4 + slots: []）不能挡住自愈写回', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, [
            { user: 'a1', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a2', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a3', items: [{ bangumiId: 42, name: '角色 A' }] },
        ])
        // 合法 JSON、版本号也对，但 `slots` 是数组（读端 decode 会拒绝），
        // 且带着一个很大的 computedAt —— 不加结构校验的话这次重算写回会更新 0 行。
        sqlite
            .prepare(
                'INSERT OR REPLACE INTO statistics_cache (template_id, period, data, updated_at) VALUES (?, ?, ?, ?)',
            )
            .run(
                TEMPLATE,
                'all',
                JSON.stringify({ v: 4, computedAt: Date.now() + 1e9, slots: [] }),
                Math.floor(Date.now() / 1000),
            )

        const res = await callStats(db)
        expect(res.status).toBe(200)
        expect(res.json).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        })
        // 行已被合法快照覆盖（自愈成功）
        const row = sqlite
            .prepare('SELECT data FROM statistics_cache WHERE template_id = ? AND period = ?')
            .get(TEMPLATE, 'all') as { data: string }
        expect(decodeStatsSnapshot(JSON.parse(row.data))).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        })
    })

    it('[P3] 旧版本行即使带很大的 computedAt 也能被覆盖', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, [
            { user: 'a1', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a2', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a3', items: [{ bangumiId: 42, name: '角色 A' }] },
        ])
        sqlite
            .prepare(
                'INSERT OR REPLACE INTO statistics_cache (template_id, period, data, updated_at) VALUES (?, ?, ?, ?)',
            )
            .run(
                TEMPLATE,
                'all',
                JSON.stringify({
                    v: 3,
                    computedAt: Date.now() + 1e9,
                    slots: { 本命: [{ name: '旧角色', id: 1, image: null, count: 9 }] },
                }),
                Math.floor(Date.now() / 1000),
            )

        const res = await callStats(db)
        expect(res.status).toBe(200)
        expect(res.json).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        })
        expect(JSON.stringify(res.json)).not.toContain('旧角色')
    })

    it('[P2] 当前版本、结构合法、但 computedAt 更晚的行仍然受保护（不是一律放行）', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, [
            { user: 'a1', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a2', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a3', items: [{ bangumiId: 42, name: '角色 A' }] },
        ])
        const futureRow = {
            v: 4,
            computedAt: Date.now() + 1e9,
            slots: { 本命: [{ name: '更新的结果', id: 7, image: null, count: 3 }] },
        }
        sqlite
            .prepare(
                'INSERT OR REPLACE INTO statistics_cache (template_id, period, data, updated_at) VALUES (?, ?, ?, ?)',
            )
            .run(
                TEMPLATE,
                'all',
                JSON.stringify(futureRow),
                Math.floor(Date.now() / 1000),
            )

        // 读端会拿这份（结构合法的）快照当 ROW 直接返回，不重算 → 不会被更旧的写入覆盖
        const res = await callStats(db)
        expect(res.json).toEqual({
            本命: [{ name: '更新的结果', id: 7, image: null, count: 3 }],
        })
    })

    it('[P3] 热榜不把「没有 Bangumi id」的条目算进 `其他` 的合计', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, [
            // A 达标（3 人具名发布）
            { user: 'a1', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a2', items: [{ bangumiId: 42, name: '角色 A' }] },
            { user: 'a3', items: [{ bangumiId: 42, name: '角色 A' }] },
            // B 2 票 + C 1 票 → 桶内 3 个人、合计 3
            { user: 'b1', items: [{ bangumiId: 7, name: '角色 B' }] },
            { user: 'b2', items: [{ bangumiId: 7, name: '角色 B' }] },
            { user: 'c1', items: [{ bangumiId: 8, name: '角色 C' }] },
            // 第 4 个人只提交了没有 Bangumi id 的条目：不得进桶的合计
            { user: 'd1', items: [{ bangumiId: null, name: '纯文本' }] },
        ])
        await refresh(sqlite, db)

        // 桶合计必须是 3（三个人三票），不是 4
        expect(trendingBoard(sqlite, '24h')).toEqual([
            { name: '角色 A', id: 42, image: null, count: 3 },
            { name: '其他', id: null, image: null, count: 3, other: true },
        ])
    })
})
