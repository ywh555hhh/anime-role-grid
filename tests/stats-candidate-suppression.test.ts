// @vitest-environment node
/**
 * 统计的**候选级**抑制（B 方案）
 *
 * 背景（backlog P1「伪造 bangumi_id 就能填满抑制门槛」2026-12-05 拍板走 B）：
 * 模板级门槛（k=3 独立贡献者）只保证「整张表至少有 3 个人投」，不保证「每个
 * 候选至少有 3 个人投」。`bangumi_id` / `character_name` 全来自客户端，知道目标
 * 投了哪个模板的人用 2 个 IP 各提交一份带假 id 的存档就能把门槛填满 → 模板发布
 * → 用「总数 − 自己的假票」反推出目标的确切选择。
 *
 * 修法：模板通过门槛后，逐个候选数它的独立贡献者；不足 k 的候选不出现名字、
 * 不出现自己的票数，按格子合并成一个 `其他` 桶（只在合计 >= k 时出现，排最后）。
 *
 * 这个文件用**真实 SQLite**（node:sqlite，内存库）跑两边的真实 SQL：
 *   - 读取端 `functions/api/stats/<id>`
 *   - 写入端 `workers/snapshot-refresh` 的 /refresh
 * 而不是断言 SQL 文本：读端与快照 Worker 用同一条 SQL
 * （`shared/stats-publish.ts` 的 `buildTemplateStatsSql`），这里逐条比对两边
 * 的发布结果，防止「一边按候选抑制、一边按模板发布」。
 *
 * 反向守卫：把 `STATS_MIN_CONTRIBUTORS` 改回 1，第一条用例（2+1 两个候选 →
 * 都不许出现名字、只许出现 `其他` 合计）立刻变红，因为两个候选都会带着自己的
 * 名字和票数被发布，响应里不再有 `其他`。
 */
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestGet as statsHandler } from '../functions/api/stats/[templateId]'
import {
    SAVE_HASH_VERSION,
    STATS_MIN_CONTRIBUTORS,
    STATS_OTHER_BUCKET_LABEL,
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

interface SeedItem {
    /** 候选 id（Bangumi 实体） */
    bangumiId: number
    name: string
    /** 格子标签，默认「本命」 */
    slot?: string
}

interface SeedSave {
    user: string
    items: SeedItem[]
    /** 哈希版本；默认当前版本，传 1 模拟 0008 之前的历史行 */
    hashVersion?: number
}

/** 一个 user 一行 saves；同一 user 出现多次 = 重复提交（幂等/多设备） */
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
const C = { bangumiId: 8, name: '角色 C' }

/**
 * `其他` 汇总桶的完整形状：服务端会给它写显式 `other: true` 标记
 * （前端不靠名字识别，见 src/types.ts 的 isOtherBucket）。
 */
const other = (count: number) => ({
    name: STATS_OTHER_BUCKET_LABEL,
    id: null,
    image: null,
    count,
    other: true as const,
})

/** 3 个独立贡献者分布在 2 个候选：A 拿 2、B 拿 1（模板门槛刚好满足） */
const TWO_ONE: SeedSave[] = [
    { user: 'voter-1', items: [A] },
    { user: 'voter-2', items: [A] },
    { user: 'voter-3', items: [B] },
]

/** 4 个贡献者：A 拿 3、B 拿 1（B 的合计 1 < k，不出现 `其他`） */
const THREE_ONE: SeedSave[] = [
    { user: 'voter-1', items: [A] },
    { user: 'voter-2', items: [A] },
    { user: 'voter-3', items: [A] },
    { user: 'voter-4', items: [B] },
]

/** 3 个贡献者投同一个候选（不能过度抑制） */
const THREE_SAME: SeedSave[] = [
    { user: 'voter-1', items: [A] },
    { user: 'voter-2', items: [A] },
    { user: 'voter-3', items: [A] },
]

/** 同一个人重复提交（幂等/多设备）不能把候选的贡献者数刷上去 */
const DUPLICATE_SUBMIT: SeedSave[] = [
    { user: 'dup-voter', items: [A] },
    { user: 'dup-voter', items: [A] },
    { user: 'voter-2', items: [A] },
    { user: 'voter-3', items: [A] },
]

/**
 * 一个格子同时有「可发布的候选」和「合并桶」：
 * 「本命」A=3（发布），B=2、C=1（合计 3 >= k → `其他`: 3，且排在 A 后面）。
 */
const PUBLISHED_PLUS_OTHER: SeedSave[] = [
    { user: 'a1', items: [A] },
    { user: 'a2', items: [A] },
    { user: 'a3', items: [A] },
    { user: 'b1', items: [B] },
    { user: 'b2', items: [B] },
    { user: 'c1', items: [C] },
]

/**
 * 同名不同 id：2 票的实体与 1 票的实体共用同一个 `character_name`。
 * 按名字分组时它们会被并成 3 票 → 那个只有 1 人的实体连它的 id 一起被发布，
 * 候选级抑制当场失效。按实体 id 分组后两者各自不足 k，只能进 `其他`。
 */
const SAME_NAME_TWO_IDS: SeedSave[] = [
    { user: 'voter-1', items: [{ bangumiId: 42, name: '角色 A' }] },
    { user: 'voter-2', items: [{ bangumiId: 42, name: '角色 A' }] },
    { user: 'voter-3', items: [{ bangumiId: 99, name: '角色 A' }] },
]

/**
 * 同一个 id 的三种写法（用户手改名字）：按名字分组会被拆成 1+1+1 各自不足 k
 * 而过度抑制；按实体 id 分组才能正确算作 3 个人。
 */
const SAME_ID_THREE_NAMES: SeedSave[] = [
    { user: 'voter-1', items: [{ bangumiId: 42, name: '初音ミク' }] },
    { user: 'voter-2', items: [{ bangumiId: 42, name: 'Miku' }] },
    { user: 'voter-3', items: [{ bangumiId: 42, name: 'ミク' }] },
]

/**
 * 51 个达标候选 + 1 个高票桶：服务端每格只下发前 50 个达标候选，桶不计入这个
 * 上限（`其他` 固定排最后）。全部候选票数相同 → 按 `cname ASC` 打破平手，
 * 结果确定：留下「角色 01」..「角色 50」，丢掉字典序最大的「角色 51」。
 */
const MANY_PLUS_BUCKET: SeedSave[] = [
    ...Array.from({ length: 51 }, (_, index) => String(index + 1).padStart(2, '0')).flatMap((n) =>
        Array.from({ length: 3 }, (_, u) => ({
            user: `many-${n}-${u}`,
            items: [{ bangumiId: 1000 + Number(n), name: `角色 ${n}` }],
        })),
    ),
    // 被抑制的候选：2 票 + 1 票 = 合计 3 → `其他` 出现
    { user: 'hidden-a1', items: [{ bangumiId: 5000, name: '隐藏 A' }] },
    { user: 'hidden-a2', items: [{ bangumiId: 5000, name: '隐藏 A' }] },
    { user: 'hidden-b1', items: [{ bangumiId: 5001, name: '隐藏 B' }] },
]

/**
 * 一个贡献者在同一格子里投了三个候选：三个候选各 1 票，票数合计 3，但只有 1 个人。
 * 桶的准入必须看**独立贡献者**，不能只看票数合计，否则等于把「这一格只有 1 个人」
 * 用 `其他: 3` 讲出来。模板门槛靠另一个格子（3 个人投 X）凑够。
 */
const ONE_USER_THREE_CANDIDATES: SeedSave[] = [
    {
        user: 'lone-voter',
        items: [
            { bangumiId: 42, name: '候选 A' },
            { bangumiId: 43, name: '候选 B' },
            { bangumiId: 44, name: '候选 C' },
        ],
    },
    { user: 'other-1', items: [{ bangumiId: 7, name: '副推角色', slot: '副推' }] },
    { user: 'other-2', items: [{ bangumiId: 7, name: '副推角色', slot: '副推' }] },
    { user: 'other-3', items: [{ bangumiId: 7, name: '副推角色', slot: '副推' }] },
]

/** 对照组：三个不同的人各投一个候选（合计 3 且独立贡献者 3）→ 桶应该出现 */
const THREE_USERS_THREE_CANDIDATES: SeedSave[] = [
    { user: 'voter-a', items: [{ bangumiId: 42, name: '候选 A' }] },
    { user: 'voter-b', items: [{ bangumiId: 43, name: '候选 B' }] },
    { user: 'voter-c', items: [{ bangumiId: 44, name: '候选 C' }] },
    { user: 'other-1', items: [{ bangumiId: 7, name: '副推角色', slot: '副推' }] },
    { user: 'other-2', items: [{ bangumiId: 7, name: '副推角色', slot: '副推' }] },
    { user: 'other-3', items: [{ bangumiId: 7, name: '副推角色', slot: '副推' }] },
]

// ---------------------------------------------------------------- 两条路径

async function callStatsApi(db: unknown): Promise<{
    status: number
    json: unknown
    source: string | null
}> {
    const res = await statsHandler({
        request: new Request(`https://oshigrid.me/api/stats/${TEMPLATE}?period=all`),
        env: { DB: db },
        params: { templateId: TEMPLATE },
        waitUntil: () => undefined,
    } as never)
    return {
        status: res.status,
        json: await res.json(),
        source: res.headers.get('X-Stats-Source'),
    }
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
    return decodeStatsSnapshot(JSON.parse(String(row?.data))) as StatsPublication
}

/** 同一份 fixture 在两条路径上必须得到同样的发布结果 */
async function bothPaths(saves: SeedSave[]): Promise<{
    api: unknown
    snapshot: unknown
    source: string | null
    sqlite: DatabaseSync
    db: unknown
}> {
    const { sqlite, db } = makeD1()
    seed(sqlite, saves)
    const { json, source } = await callStatsApi(db)

    // 清掉读取端可能写下的快照，确保快照 Worker 从零重算
    sqlite.prepare('DELETE FROM statistics_cache').run()
    const snapshot = await runSnapshotWorker(sqlite, db)

    return { api: json, snapshot, source, sqlite, db }
}

beforeEach(() => {
    cacheStore.clear()
})

// ---------------------------------------------------------------- 用例

describe('候选级抑制：不足 k 的候选并入 `其他`', () => {
    it('3 个贡献者分布在 2 个候选（2+1）→ 两个候选都不出现名字，`其他` 合计 3', async () => {
        const { api, snapshot } = await bothPaths(TWO_ONE)

        // 期望：该格子只剩一个合并桶，合计刚好等于 k=3
        const expected = { 本命: [other(STATS_MIN_CONTRIBUTORS)] }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)

        // 两个候选的名字与各自票数一个字都不能出现
        expect(JSON.stringify(api)).not.toContain('角色 A')
        expect(JSON.stringify(api)).not.toContain('角色 B')
        // 也不能透出「合并了几个候选」
        expect((api as Record<string, unknown[]>).本命).toHaveLength(1)
    })

    it('3 个贡献者投同一候选 → 正常以名字 + 票数 3 发布（不是过度抑制）', async () => {
        const { api, snapshot } = await bothPaths(THREE_SAME)

        const expected = { 本命: [{ name: '角色 A', id: 42, image: null, count: 3 }] }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)
    })

    it('4 个贡献者：A 拿 3、B 拿 1 → A 正常发布，B 的合计 1 < k 故 `其他` 不出现', async () => {
        const { api, snapshot } = await bothPaths(THREE_ONE)

        const expected = { 本命: [{ name: '角色 A', id: 42, image: null, count: 3 }] }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)
        expect(JSON.stringify(api)).not.toContain('角色 B')
        expect(JSON.stringify(api)).not.toContain(STATS_OTHER_BUCKET_LABEL)
    })

    it('同一 user_hash 重复提交不重复计票', async () => {
        const { api, snapshot } = await bothPaths(DUPLICATE_SUBMIT)

        const expected = { 本命: [{ name: '角色 A', id: 42, image: null, count: 3 }] }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)
    })

    it('候选与合并桶同格共存：合规候选在前，`其他` 固定排最后', async () => {
        const { api, snapshot } = await bothPaths(PUBLISHED_PLUS_OTHER)

        const expected = {
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }, other(3)],
        }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)
    })
})

describe('候选的键是 Bangumi 实体 id，不是客户端给的名字', () => {
    it('同名不同 id（2 票 + 1 票）→ 两个实体都不出现，只合并成 `其他` 合计 3', async () => {
        const { api, snapshot } = await bothPaths(SAME_NAME_TWO_IDS)

        const expected = { 本命: [other(STATS_MIN_CONTRIBUTORS)] }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)

        // 只有 1 个人的那个实体（id 99）不能借同名实体的票数发布出去
        const serialized = JSON.stringify(api)
        expect(serialized).not.toContain('角色 A')
        expect(serialized).not.toContain('99')
        expect((api as Record<string, unknown[]>).本命).toHaveLength(1)
    })

    it('同一 id 三种名字（1+1+1）→ 按实体合并为 3 票正常发布（不是过度抑制）', async () => {
        const { api, snapshot } = await bothPaths(SAME_ID_THREE_NAMES)

        for (const published of [api, snapshot]) {
            const slots = published as Record<string, Array<{ name: string; id: number; count: number }>>
            expect(slots.本命).toHaveLength(1)
            expect(slots.本命[0].id).toBe(42)
            expect(slots.本命[0].count).toBe(STATS_MIN_CONTRIBUTORS)
            expect(slots.本命[0].name).toBeTruthy()
        }
    })
})

describe('合并桶按独立贡献者准入，不只按票数合计', () => {
    it('一个人投了 3 个候选（合计 3、独立贡献者 1）→ 桶不出现，该格子整块消失', async () => {
        const { api, snapshot } = await bothPaths(ONE_USER_THREE_CANDIDATES)

        // 本命：三个候选各 1 票全被抑制，但桶的独立贡献者只有 1 < k → 不发布
        const expected = {
            副推: [{ name: '副推角色', id: 7, image: null, count: 3 }],
        }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)
        expect(JSON.stringify(api)).not.toContain(STATS_OTHER_BUCKET_LABEL)
        expect(JSON.stringify(api)).not.toContain('候选 A')
    })

    it('对照组：3 个不同的人各投 1 个候选（合计 3、独立贡献者 3）→ 桶合计 3 出现', async () => {
        const { api, snapshot } = await bothPaths(THREE_USERS_THREE_CANDIDATES)

        const expected = {
            副推: [{ name: '副推角色', id: 7, image: null, count: 3 }],
            本命: [other(3)],
        }
        expect(api).toEqual(expected)
        expect(snapshot).toEqual(expected)
    })
})

describe('候选上限与合并桶互不挤占', () => {
    it('51 个达标候选 + 高票桶 → 前 50 个达标候选 + 桶，桶不计入上限且排最后', async () => {
        const { api, snapshot } = await bothPaths(MANY_PLUS_BUCKET)

        for (const published of [api, snapshot]) {
            const slots = published as Record<
                string,
                Array<{ name: string; count: number; other?: true }>
            >
            const slot = slots.本命
            // 50 个达标候选 + 1 个桶
            expect(slot).toHaveLength(51)
            expect(slot.slice(0, 50).map((c) => c.name)).toEqual(
                Array.from({ length: 50 }, (_, index) => `角色 ${String(index + 1).padStart(2, '0')}`),
            )
            expect(slot.slice(0, 50).some((c) => c.other === true)).toBe(false)
            // 第 51 个达标候选被上限挤掉，只在桶里以票数形式存在
            expect(slot.slice(0, 50).some((c) => c.name === '角色 51')).toBe(false)
            // 桶在最后，且不被 50 上限吃掉
            expect(slot[50].other).toBe(true)
            expect(slot[50].name).toBe(STATS_OTHER_BUCKET_LABEL)
            expect(slot[50].count).toBe(3)
            expect(JSON.stringify(slot)).not.toContain('隐藏 A')
            expect(JSON.stringify(slot)).not.toContain('隐藏 B')
        }
    })
})

describe('两条路径同口径', () => {
    it('快照 Worker 写下的候选级抑制结果，读端 ROW 路径原样发布', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, TWO_ONE)

        // 先让 Worker 写快照，再读：读端必须按同一条 SQL 的口径发布（不重新公开候选）
        const expected = { 本命: [other(STATS_MIN_CONTRIBUTORS)] }
        expect(await runSnapshotWorker(sqlite, db)).toEqual(expected)

        const { status, json, source } = await callStatsApi(db)
        expect(status).toBe(200)
        expect(source).toBe('ROW')
        expect(json).toEqual(expected)
    })

    it('v3 快照（模板级抑制时代算出的 1 票候选）不再被当作当前格式端出去', async () => {
        const { sqlite, db } = makeD1()
        seed(sqlite, TWO_ONE)
        sqlite
            .prepare(
                'INSERT OR REPLACE INTO statistics_cache (template_id, period, data, updated_at) VALUES (?, ?, ?, ?)',
            )
            .run(
                TEMPLATE,
                'all',
                JSON.stringify({
                    v: 3,
                    slots: {
                        本命: [
                            { name: '角色 A', id: 42, image: null, count: 2 },
                            { name: '角色 B', id: 7, image: null, count: 1 },
                        ],
                    },
                }),
                Math.floor(Date.now() / 1000),
            )

        const { json, source } = await callStatsApi(db)

        expect(source).toBe('COMPUTED')
        expect(json).toEqual({ 本命: [other(STATS_MIN_CONTRIBUTORS)] })
    })
})
