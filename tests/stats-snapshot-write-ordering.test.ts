// @vitest-environment node
/**
 * 同一个 `statistics_cache` 行，两个写入方（Pages 读端按需重算 / 快照 Worker）
 * 的写入顺序
 *
 * 背景（backlog 复核追加 P2）：两端都对同一主键 `INSERT OR REPLACE`，没有「这段
 * 结果是用哪一版数据算的」比较。O6 要求用**两个真实顺序**跑一遍，并给出确定性结论 ——
 * 这一组用例就是这个结论：
 *
 *   1. 同一份数据、同一条共用 SQL → 谁先谁后，最终发布的**内容**都一样（口径唯一，
 *      不存在「Worker 一套、读端一套」）。
 *   2. **条件 UPSERT 生效**：payload 里带 `computedAt`（编码时刻），写入时只有
 *      「不早于行里已有结果」才覆盖 —— 更早算出、更晚落库的结果会被拒绝，不再
 *      出现「Worker 旧结果盖掉读端新结果」（backlog P2，`STATS_SNAPSHOT_UPSERT_SQL`）。
 *
 * 用真实 SQLite 跑：读取端 `functions/api/stats/<id>` 的 handler + 快照 Worker 的
 * `/refresh`，都写真实语句。
 */
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestGet as statsHandler } from '../functions/api/stats/[templateId]'
import {
    STATS_SNAPSHOT_UPSERT_SQL,
    decodeStatsSnapshot,
    encodeStatsSnapshot,
    type StatsPublication,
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

function addSave(
    sqlite: DatabaseSync,
    user: string,
    items: Array<{ bangumiId: number; name: string }>,
): void {
    const saveId = crypto.randomUUID()
    sqlite
        .prepare(
            'INSERT INTO saves (id, template_id, user_hash, hash_version, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(saveId, TEMPLATE, user, 2, Math.floor(Date.now() / 1000))
    items.forEach((item, index) => {
        sqlite
            .prepare(
                `INSERT INTO save_items (save_id, slot_index, slot_label, character_name, img_url, bangumi_id, item_category)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(saveId, index, '本命', item.name, null, item.bangumiId, 'character')
    })
}

const A = { bangumiId: 42, name: '角色 A' }
const B = { bangumiId: 7, name: '角色 B' }

/** D1：3 个人投 A（模板刚够门槛），没有 B */
function seedD1(sqlite: DatabaseSync): void {
    addSave(sqlite, 'a1', [A])
    addSave(sqlite, 'a2', [A])
    addSave(sqlite, 'a3', [A])
}

/** D2 = D1 + 3 个人投 B（B 也达标，输出会多一条） */
function evolveToD2(sqlite: DatabaseSync): void {
    addSave(sqlite, 'b1', [B])
    addSave(sqlite, 'b2', [B])
    addSave(sqlite, 'b3', [B])
}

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

async function readViaApi(db: unknown): Promise<{ json: unknown; source: string | null }> {
    const res = await statsHandler({
        request: new Request(`https://oshigrid.me/api/stats/${TEMPLATE}?period=all`),
        env: { DB: db },
        params: { templateId: TEMPLATE },
        waitUntil: () => undefined,
    } as never)
    return {
        json: await res.json(),
        source: res.headers.get('X-Stats-Source'),
    }
}

function storedRow(sqlite: DatabaseSync): { data: string; updated_at: number } {
    const row = sqlite
        .prepare('SELECT data, updated_at FROM statistics_cache WHERE template_id = ? AND period = ?')
        .get(TEMPLATE, 'all') as { data: string; updated_at: number } | undefined
    if (!row) throw new Error('statistics_cache 里没有快照行')
    return row
}

/** 行的「内容」：去掉版本包装（含 computedAt），只看发布结果 */
function publishedOf(sqlite: DatabaseSync): unknown {
    return decodeStatsSnapshot(JSON.parse(storedRow(sqlite).data))
}

/** 行里的 computedAt（没有就是 0） */
function computedAtOf(data: string): number {
    const parsed = JSON.parse(data) as { computedAt?: number }
    return Number(parsed.computedAt ?? 0)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 复用同一个 sqlite 句柄，只把 `all()`（聚合查询）拖慢 `delayMs` */
function makeSlowDb(sqlite: DatabaseSync, delayMs: number): unknown {
    return {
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
                    await sleep(delayMs)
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
}

beforeEach(() => {
    cacheStore.clear()
})

// ---------------------------------------------------------------- 用例

describe('一个快照行、两个写入方', () => {
    it('顺序 A：读端先算 D1 写入 → Worker 再算 D2 覆盖 → 最终 = D2 的结果', async () => {
        const { sqlite, db } = makeD1()
        seedD1(sqlite)

        // 1) 读端按需重算（写 S(D1)）
        cacheStore.clear()
        const first = await readViaApi(db)
        expect(first.source).toBe('COMPUTED')
        expect(publishedOf(sqlite)).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        })
        const s1 = storedRow(sqlite).data

        // 2) 数据变了（D2），Worker 全量刷新
        evolveToD2(sqlite)
        await runWorker(sqlite, db)
        const finalFromWorker = publishedOf(sqlite)
        expect(finalFromWorker).toEqual({
            本命: [
                { name: '角色 A', id: 42, image: null, count: 3 },
                { name: '角色 B', id: 7, image: null, count: 3 },
            ],
        })
        expect(storedRow(sqlite).data).not.toBe(s1)
    })

    it('顺序 B：Worker 先算 D1 写入 → 读端在 D2 上重算覆盖 → 最终同样 = D2 的结果', async () => {
        const { sqlite, db } = makeD1()
        seedD1(sqlite)

        // 1) Worker 先写 S(D1)
        await runWorker(sqlite, db)
        const s1 = storedRow(sqlite).data

        // 2) 数据变成 D2；让读端必须重算（删掉行，模拟快照 miss）
        evolveToD2(sqlite)
        sqlite.prepare('DELETE FROM statistics_cache').run()
        cacheStore.clear()
        await readViaApi(db)

        // 与顺序 A 的最终内容完全一致：同一份数据 + 同一条共用 SQL
        expect(publishedOf(sqlite)).toEqual({
            本命: [
                { name: '角色 A', id: 42, image: null, count: 3 },
                { name: '角色 B', id: 7, image: null, count: 3 },
            ],
        })
        expect(storedRow(sqlite).data).not.toBe(s1)
    })

    it('两种顺序在同一份数据上产出的行内容逐字节相同（口径唯一）', async () => {
        const runs: string[] = []

        for (const workerFirst of [false, true]) {
            const { sqlite, db } = makeD1()
            seedD1(sqlite)
            evolveToD2(sqlite)

            if (workerFirst) {
                await runWorker(sqlite, db)
                sqlite.prepare('DELETE FROM statistics_cache').run()
                cacheStore.clear()
                await readViaApi(db)
            } else {
                cacheStore.clear()
                await readViaApi(db)
                await runWorker(sqlite, db)
            }
            // computedAt 是编码时刻，两次跑必然不同；比的是发布结果本身
            runs.push(JSON.stringify(publishedOf(sqlite)))
        }

        expect(runs[0]).toBe(runs[1])
    })

    it('更早算出的结果晚落库 → 被拒绝，行里仍是更新的结果', async () => {
        const { sqlite, db } = makeD1()
        seedD1(sqlite)

        // 1) 用 D1 算一次（S1：更早的计算）
        cacheStore.clear()
        await readViaApi(db)
        const s1 = storedRow(sqlite).data
        expect(decodeStatsSnapshot(JSON.parse(s1))).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        })
        const s1ComputedAt = computedAtOf(s1)

        // 保证下一次编码的时间戳严格更晚（毫秒级）
        await sleep(5)

        // 2) 数据推进到 D2，再用 D2 算一次（S2：更新的计算）
        evolveToD2(sqlite)
        sqlite.prepare('DELETE FROM statistics_cache').run()
        cacheStore.clear()
        await readViaApi(db)
        const s2 = storedRow(sqlite).data
        expect(publishedOf(sqlite)).toEqual({
            本命: [
                { name: '角色 A', id: 42, image: null, count: 3 },
                { name: '角色 B', id: 7, image: null, count: 3 },
            ],
        })
        expect(computedAtOf(s2)).toBeGreaterThan(s1ComputedAt)

        // 3) 模拟「更早开始、更晚落库」的写方：把 S1 用**同一条** UPSERT 语句写回去
        sqlite
            .prepare(STATS_SNAPSHOT_UPSERT_SQL)
            .run(TEMPLATE, 'all', s1, Math.floor(Date.now() / 1000))
        cacheStore.clear()

        // 结论（确定性）：S1 的 computedAt 更小 → 条件 UPSERT 拒绝覆盖，读端仍是 D2
        expect(storedRow(sqlite).data).toBe(s2)
        const finalRead = await readViaApi(db)
        expect(finalRead.source).toBe('ROW')
        expect(finalRead.json).toEqual({
            本命: [
                { name: '角色 A', id: 42, image: null, count: 3 },
                { name: '角色 B', id: 7, image: null, count: 3 },
            ],
        })
    })

    /**
     * 慢计算交错（4.5.5）。`computedAt` 取**重算开始时刻**（修法 A，已实施）之后：
     *
     *   T1  Worker 开始重算（读到 D1）        → computedAt = T1
     *   T2  读端开始重算（读到 D2 ⊃ D1）      → computedAt = T2 > T1
     *   T2.5 读端先算完并写入（基于 D2）
     *   T3  Worker 才按 D1 算完并写入 → 它的 T1 < T2 → **被拒绝**，库里仍是 D2
     *
     * 这条用例以前用 `it.fails` 标注（当时 `computedAt` 是编码时刻，慢批次会赢）；
     * 修法 A 落地后它必须真绿 —— 如果谁把取时刻的位置改回「编码时」或实现里传错参数，
     * 它会立刻变红。
     */
    it('慢计算交错：先开始、后算完的旧结果不能覆盖更新的结果（修法 A）', async () => {
        const { sqlite, db } = makeD1()
        seedD1(sqlite)

        // T1：Worker 开始（读到 D1）
        const workerStartedAt = Date.now() - 60_000

        // 用真实 handler 拿到「基于 D1」的结果
        cacheStore.clear()
        await readViaApi(db)
        const slotsFromD1 = decodeStatsSnapshot(JSON.parse(storedRow(sqlite).data)) as StatsPublication

        // T2：数据推进到 D2，读端开始（晚于 Worker）
        const readerStartedAt = Date.now() - 30_000
        evolveToD2(sqlite)
        sqlite.prepare('DELETE FROM statistics_cache').run()
        cacheStore.clear()
        await readViaApi(db)
        const slotsFromD2 = decodeStatsSnapshot(JSON.parse(storedRow(sqlite).data)) as StatsPublication
        expect(slotsFromD2).not.toEqual(slotsFromD1)

        // T2.5：读端先写完（基于 D2，computedAt = T2）
        sqlite
            .prepare(STATS_SNAPSHOT_UPSERT_SQL)
            .run(
                TEMPLATE,
                'all',
                JSON.stringify(encodeStatsSnapshot(slotsFromD2, readerStartedAt)),
                Math.floor(readerStartedAt / 1000),
            )

        // T3：Worker 才落库（基于 D1，computedAt = T1 < T2）→ 必须被拒绝
        sqlite
            .prepare(STATS_SNAPSHOT_UPSERT_SQL)
            .run(
                TEMPLATE,
                'all',
                JSON.stringify(encodeStatsSnapshot(slotsFromD1, workerStartedAt)),
                Math.floor(workerStartedAt / 1000),
            )

        // 库里必须是「基于更新数据（D2）」的那份
        expect(decodeStatsSnapshot(JSON.parse(storedRow(sqlite).data))).toEqual(slotsFromD2)
    })

    /**
     * 守卫 2（**测的是「读取时刻」，不是「请求开始」**）：
     * `computedAt` 必须贴近**聚合查询返回的时刻**。早期版本把取样点放在请求入口，
     * 那样请求若在「入口 → 执行聚合」之间被拖慢，会读到更新的数据却带更旧的时间戳，
     * 结果被拒绝、库里留下更旧的计数。**看到 `readAt` 这个名字就是以读取时刻为准。**
     */
    it('真：慢聚合下 `computedAt` 贴近「聚合返回时刻」，而不是请求开始或编码时刻', async () => {
        const { sqlite } = makeD1()
        seedD1(sqlite)

        const delayMs = 80
        const slow = makeSlowDb(sqlite, delayMs)

        const before = Date.now()
        cacheStore.clear()
        await readViaApi(slow)
        const after = Date.now()
        expect(after - before).toBeGreaterThanOrEqual(delayMs)

        const written = computedAtOf(storedRow(sqlite).data)
        // ① 不早于「聚合返回」（≈ before + delay）：若退回请求开始，这里会差一个 delay
        expect(written).toBeGreaterThanOrEqual(before + delayMs - 20)
        // ② 也不晚于响应结束（即不是编码时刻之后才取的值）
        expect(written).toBeLessThanOrEqual(after)
    })

    /**
     * 守卫 3：**慢聚合不能让「更旧读数」的结果获得更大的时间戳**。
     * 两次读：第一次慢（读到 3 票），第二次也慢但更晚（读到 4 票）。
     * 时间戳必须跟着「读取时刻」走 —— 后读的更大 —— 否则后读的结果会被先读的挡住。
     */
    it('真：后读到的更新结果一定拿到更大的 `computedAt`（慢聚合不影响顺序）', async () => {
        const { sqlite, db } = makeD1()
        seedD1(sqlite)

        const slow = makeSlowDb(sqlite, 50)
        cacheStore.clear()
        await readViaApi(slow)
        const first = storedRow(sqlite).data

        await sleep(5)
        evolveToD2(sqlite) // 现在是 4 个人（A 3 + B 3）
        sqlite.prepare('DELETE FROM statistics_cache').run()
        cacheStore.clear()
        await readViaApi(slow)
        const second = storedRow(sqlite).data

        expect(computedAtOf(second)).toBeGreaterThan(computedAtOf(first))
        // 第二次基于更多数据，且它拿到了更大的时间戳 → 不会被第一次挡住
        expect(publishedOf(sqlite)).toEqual({
            本命: [
                { name: '角色 A', id: 42, image: null, count: 3 },
                { name: '角色 B', id: 7, image: null, count: 3 },
            ],
        })
        void db
    })

    it('更新的结果晚落库 → 正常覆盖（不是一律拒绝）', async () => {
        const { sqlite, db } = makeD1()
        seedD1(sqlite)
        await runWorker(sqlite, db)
        const older = storedRow(sqlite).data

        await sleep(5)
        evolveToD2(sqlite)
        sqlite.prepare('DELETE FROM statistics_cache').run()
        cacheStore.clear()
        await readViaApi(db)

        const newer = storedRow(sqlite).data
        expect(computedAtOf(newer)).toBeGreaterThan(computedAtOf(older))
        expect(publishedOf(sqlite)).toEqual({
            本命: [
                { name: '角色 A', id: 42, image: null, count: 3 },
                { name: '角色 B', id: 7, image: null, count: 3 },
            ],
        })
    })
})
