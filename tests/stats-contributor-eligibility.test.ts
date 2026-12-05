// @vitest-environment node
/**
 * 统计发布门槛：贡献者只算「真的投过票」的存档
 *
 * 背景（backlog `stats/[templateId].ts:278`）：贡献者数是
 * `COUNT(DISTINCT user_hash) FROM saves`，完全不看该用户有没有任何可上榜条目；
 * 而 `/api/save` 明确接受 `items: []` 的空存档并照样写 `saves`。于是
 * 1 个真实投票者 + 2 个空存档 = 3 贡献者，凑满 k=3，把那个人的精确选择公开。
 *
 * 这个文件用**真实 SQLite**（node:sqlite，内存库）跑两边的真实 SQL：
 *   - 读取端 `functions/api/stats/<id>`
 *   - 写入端 `workers/snapshot-refresh` 的 /refresh
 * 而不是断言 SQL 文本：谓词写错、只改了一边，都会在这里失败。
 *
 * 守住：
 *   1. 1 个真实投票 + 3 个「空/无 bangumi_id」存档 → suppressed: true（两条路径）
 *   2. 3 个真实投票 → 正常发布 count: 3（两条路径，防止过度抑制）
 */
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestGet as statsHandler } from '../functions/api/stats/[templateId]'
import {
    SAVE_HASH_VERSION,
    STATS_MIN_CONTRIBUTORS,
    decodeStatsSnapshot,
    type StatsPublication,
} from '../shared/stats-publish'
import worker from '../workers/snapshot-refresh/src/index'

const TEMPLATE = 'sixxy' // 5 位字母数字，符合 templateId 格式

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

/** 只实现这些端点用到的 D1 接口：prepare/bind/first/all/run/batch */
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
    items: Array<{ bangumiId: number | null; name?: string; slot?: string }>
    /** 哈希版本；默认当前版本（2），传 1 模拟 0008 之前的历史行 */
    hashVersion?: number
}

/** 一个 user 一行 saves；items 为空数组 = 空存档 */
function seed(sqlite: DatabaseSync, saves: SeedSave[]): void {
    const now = Math.floor(Date.now() / 1000)
    for (const save of saves) {
        const saveId = crypto.randomUUID()
        sqlite
            .prepare(
                'INSERT INTO saves (id, template_id, user_hash, hash_version, created_at) VALUES (?, ?, ?, ?, ?)',
            )
            .run(saveId, TEMPLATE, save.user, save.hashVersion ?? SAVE_HASH_VERSION, now)
        save.items.forEach((item, index) => {
            sqlite
                .prepare(
                    `INSERT INTO save_items (save_id, slot_index, slot_label, character_name, img_url, bangumi_id, item_category)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(saveId, index, item.slot ?? '本命', item.name ?? '角色 A', null, item.bangumiId, 'character')
        })
    }
}

/** 1 个真实投票 + 3 个不该算贡献者的存档（空 / NULL id / 0 id） */
const ONE_REAL_THREE_EMPTY: SeedSave[] = [
    { user: 'real-voter', items: [{ bangumiId: 42, name: '角色 A' }] },
    { user: 'empty-save', items: [] },
    { user: 'text-only', items: [{ bangumiId: null, name: '纯文本不算榜' }] },
    { user: 'zero-id', items: [{ bangumiId: 0, name: '没有 Bangumi id' }] },
]

const THREE_REAL: SeedSave[] = [
    { user: 'voter-1', items: [{ bangumiId: 42, name: '角色 A' }] },
    { user: 'voter-2', items: [{ bangumiId: 42, name: '角色 A' }] },
    { user: 'voter-3', items: [{ bangumiId: 42, name: '角色 A' }] },
]

/**
 * 同一个人升级前（旧哈希）与升级后（新哈希）各一行 + 另一个新哈希用户。
 * 混算 = 3 个 user_hash（凑满 k=3），真实只有 2 个人 → 必须 suppressed。
 */
const TWO_PEOPLE_THREE_HASHES: SeedSave[] = [
    { user: 'same-person-old', hashVersion: 1, items: [{ bangumiId: 42, name: '角色 A' }] },
    { user: 'same-person-new', hashVersion: 2, items: [{ bangumiId: 42, name: '角色 A' }] },
    { user: 'other-person-new', hashVersion: 2, items: [{ bangumiId: 42, name: '角色 A' }] },
]

/** 第三个独立的当前版本哈希 → 真实达到 k=3 */
const THREE_CURRENT_PLUS_OLD: SeedSave[] = [
    ...TWO_PEOPLE_THREE_HASHES,
    { user: 'third-person-new', hashVersion: 2, items: [{ bangumiId: 42, name: '角色 A' }] },
]

const suppressedBody = { suppressed: true, minContributors: STATS_MIN_CONTRIBUTORS }

// ---------------------------------------------------------------- 两条路径

async function callStatsApi(db: unknown): Promise<{ status: number; json: unknown }> {
    const res = await statsHandler({
        request: new Request(`https://oshigrid.me/api/stats/${TEMPLATE}?period=all`),
        env: { DB: db },
        params: { templateId: TEMPLATE },
        waitUntil: () => undefined,
    } as never)
    return { status: res.status, json: await res.json() }
}

async function runSnapshotWorker(sqlite: DatabaseSync, db: unknown): Promise<unknown> {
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
    const row = sqlite
        .prepare('SELECT data FROM statistics_cache WHERE template_id = ? AND period = ?')
        .get(TEMPLATE, 'all') as { data: string } | undefined
    // 抑制的模板**不再写快照**（读端也不写，抑制随时可能解除）→ 行不存在
    if (!row) return null
    return decodeStatsSnapshot(JSON.parse(String(row.data))) as StatsPublication
}

beforeEach(() => {
    cacheStore.clear()
})

// ---------------------------------------------------------------- 用例

describe('贡献者门槛：空存档不能凑数', () => {
    it('读取端：1 个真实投票 + 3 个空/无 id 存档 → suppressed: true', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, ONE_REAL_THREE_EMPTY)

        const { status, json } = await callStatsApi(db)

        expect(status).toBe(200)
        expect(json).toEqual(suppressedBody)
        // 真实投票者的具体选择一个字都不能出现
        expect(JSON.stringify(json)).not.toContain('角色 A')
    })

    it('写入端（快照 Worker）：同一份数据 → **不写抑制快照**，读端重算后仍是 suppressed', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, ONE_REAL_THREE_EMPTY)

        const published = await runSnapshotWorker(sqlite, db)

        // Worker 不写抑制快照（写了只会用一个过期判断覆盖读端刚算好的榜单）
        expect(published).toBeNull()
        // 读端仍然自己数一遍 → 同一个 fixture 得到同样的抑制结果
        const { json } = await callStatsApi(db)
        expect(json).toEqual(suppressedBody)
    })

    it('读取端：3 个真实投票 → 正常发布 count: 3（不是一律隐藏）', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, THREE_REAL)

        const { status, json } = await callStatsApi(db)

        expect(status).toBe(200)
        expect(json).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: STATS_MIN_CONTRIBUTORS }],
        })
    })

    it('写入端：3 个真实投票 → 快照正常发布 count: 3', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, THREE_REAL)

        const published = await runSnapshotWorker(sqlite, db)

        expect(published).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: STATS_MIN_CONTRIBUTORS }],
        })
    })
})

describe('跨哈希版本：同一个人不能算成两个贡献者', () => {
    it('读取端：旧哈希 + 新哈希 + 另一个新哈希 → suppressed（真实 2 人）', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, TWO_PEOPLE_THREE_HASHES)

        const { status, json } = await callStatsApi(db)

        expect(status).toBe(200)
        expect(json).toEqual(suppressedBody)
    })

    it('写入端：同一份数据 → 同样不写抑制快照', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, TWO_PEOPLE_THREE_HASHES)

        const published = await runSnapshotWorker(sqlite, db)

        expect(published).toBeNull()
    })

    it('读取端：再补第三个当前版本哈希 → count=3，旧版本行不计入票数', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, THREE_CURRENT_PLUS_OLD)

        const { status, json } = await callStatsApi(db)

        // 4 行 saves 里只有 3 行是当前版本：票数必须是 3 而不是 4
        expect(status).toBe(200)
        expect(json).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        })
    })

    it('写入端：同一份数据 → 快照 count=3', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, THREE_CURRENT_PLUS_OLD)

        const published = await runSnapshotWorker(sqlite, db)

        expect(published).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        })
    })
})
