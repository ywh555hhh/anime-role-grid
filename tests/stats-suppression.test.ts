// @vitest-environment node
/**
 * `/api/stats/<templateId>` 的低票数抑制（隐私）
 *
 * 背景（backlog `stats/[templateId].ts:218`）：响应里的 `count` 是
 * `COUNT(DISTINCT user_hash)`。模板只有一两个参与者时，精确票数等于把某个人的
 * 具体选择直接读出来；快照 Worker 也把同样的数字写进 statistics_cache，
 * 从 ROW 路径照样能读到。
 *
 * 这个文件守住：
 *   1. 单参与者模板 → `{suppressed: true, minContributors: 3}`，不跑聚合、
 *      快照里也只有抑制标记（验收项）
 *   2. 贡献者达到阈值 → 正常返回候选与票数（抑制不是「一律隐藏」）
 *   3. 抑制快照不再可信：即使 statistics_cache 里躺着一条新鲜的抑制快照，
 *      也要重新数贡献者（凑够 3 人立刻发布，不再按 26 小时 TTL 压制）
 *   4. 升级前写下的裸对象快照（可能含精确票数）不再被端出去，改为重算并抑制
 *   5. 边缘缓存键带快照版本；抑制响应不写边缘缓存，旧条目里的抑制内容也不返回
 *   6. 读取端与快照 Worker 共用 shared/stats-publish 的阈值与编解码
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestGet as statsHandler } from '../functions/api/stats/[templateId]'
import {
    STATS_MIN_CONTRIBUTORS,
    STATS_SNAPSHOT_VERSION,
    decodeStatsSnapshot,
    encodeStatsSnapshot,
    shouldSuppressStats,
    suppressedStats,
    type StatsSlots,
} from '../shared/stats-publish'

// ---------------------------------------------------------------- 桩

interface DbCall {
    sql: string
    binds: unknown[]
}

interface StoredEntry {
    body: string
    status: number
    headers: Record<string, string>
}

class FakeCache {
    store = new Map<string, StoredEntry>()

    async match(req: Request): Promise<Response | undefined> {
        const hit = this.store.get(req.url)
        if (!hit) return undefined
        return new Response(hit.body, { status: hit.status, headers: hit.headers })
    }

    async put(req: Request, res: Response): Promise<void> {
        this.store.set(req.url, {
            body: await res.text(),
            status: res.status,
            headers: Object.fromEntries(res.headers),
        })
    }
}

const cache = new FakeCache()
;(globalThis as unknown as { caches: unknown }).caches = { default: cache }

const pending: Promise<unknown>[] = []
const ctx = {
    waitUntil: (p: Promise<unknown>) => {
        pending.push(p)
    },
}
const flush = async () => {
    await Promise.all(pending)
    pending.length = 0
}

/**
 * 聚合 SQL 返回的行（列名见 shared/stats-publish.ts 的 `buildTemplateStatsSql`）。
 *
 * 行已经是最终的可发布集合：票数不足 k 的候选已被 SQL 合并成该格子的 `其他`
 * 行，这里只做分组，读端不再有任何抑制判断。
 */
interface StatsRow {
    slot: string
    cname: string
    bid: number | null
    img: string | null
    votes: number
}

interface DbOptions {
    /** statistics_cache 里已有的快照（null = 没有） */
    snapshot?: { data: string; updated_at: number } | null
    /** 模板是否存在（custom_templates / saves 任一命中） */
    exists?: boolean
    /** 该模板的独立贡献者数；默认 1（单参与者，最小泄露场景） */
    contributors?: number
    /** 重算聚合返回的行 */
    rows?: StatsRow[]
}

function makeEnv(options: DbOptions = {}): { env: { DB: unknown }; calls: DbCall[] } {
    const calls: DbCall[] = []

    const DB = {
        prepare(sql: string) {
            return {
                bind(...binds: unknown[]) {
                    const call = { sql, binds }
                    calls.push(call)
                    return {
                        async first() {
                            if (sql.includes('statistics_cache')) return options.snapshot ?? null
                            // 分队列 k：countContributors 现在返回 hist/cur 两列，取 max
                            if (/COUNT\(DISTINCT\s+(?:CASE WHEN|(?:\w+\.)?user_hash)/i.test(sql)) {
                                return { hist: 0, cur: options.contributors ?? 1, contributors: options.contributors ?? 1 }
                            }
                            if (sql.includes('custom_templates')) {
                                return options.exists ? { found: 1 } : null
                            }
                            throw new Error(`unexpected first(): ${sql}`)
                        },
                        async all() {
                            if (sql.includes('save_items')) {
                                // 与真实 SQL 的发布规则一致：没有 bangumi_id 的条目不上榜
                                return {
                                    results: (options.rows ?? []).filter(
                                        (row) => typeof row.bid === 'number' && row.bid > 0,
                                    ),
                                }
                            }
                            throw new Error(`unexpected all(): ${sql}`)
                        },
                        async run() {
                            return { success: true }
                        },
                    }
                },
            }
        },
    }

    return { env: { DB }, calls }
}

function makeContext(env: { DB: unknown }, templateId = 'classic'): unknown {
    return {
        ...ctx,
        env,
        request: new Request(`https://oshigrid.me/api/stats/${templateId}?period=all`),
        params: { templateId },
    }
}

const request = (env: { DB: unknown }) =>
    statsHandler(makeContext(env) as never)

const snapshotOf = (payload: unknown, updatedAt = Math.floor(Date.now() / 1000)) => ({
    data: JSON.stringify(payload),
    updated_at: updatedAt,
})

const writes = (calls: DbCall[]) =>
    // 写入是条件 UPSERT（`INSERT … ON CONFLICT DO UPDATE`），不再是 INSERT OR REPLACE
    calls.filter((c) => /INSERT INTO statistics_cache/i.test(c.sql))

beforeEach(async () => {
    await flush()
    cache.store.clear()
})

// ---------------------------------------------------------------- 用例

describe('/api/stats 低票数抑制', () => {
    it('单参与者模板 → suppressed: true，不跑聚合、不落快照、不进边缘缓存', async () => {
        const { env, calls } = makeEnv({ exists: true, contributors: 1 })

        const res = await request(env)

        expect(res.status).toBe(200)
        expect(res.headers.get('X-Stats-Source')).toBe('COMPUTED')
        expect(res.headers.get('Cache-Control')).toBe('no-store')
        expect(await res.json()).toEqual({
            suppressed: true,
            minContributors: STATS_MIN_CONTRIBUTORS,
        })

        // 没有进入聚合（连角色名都没读）：贡献者查询只走 EXISTS 子查询
        expect(calls.some((c) => /GROUP BY/i.test(c.sql))).toBe(false)
        expect(calls.some((c) => c.sql.includes('character_name'))).toBe(false)

        // 抑制结果不落库：写进去就会被下一次请求读到，又得等 TTL 才能解除压制
        expect(writes(calls)).toHaveLength(0)
        // 也不写边缘缓存：贡献者再涨一人应立即发布
        expect(cache.store.size).toBe(0)
    })

    it('贡献者恰好达到阈值 → 正常发布候选与票数（不是一律隐藏）', async () => {
        const { env, calls } = makeEnv({
            exists: true,
            contributors: STATS_MIN_CONTRIBUTORS,
            rows: [
                {
                    slot: '本命',
                    cname: '角色 A',
                    bid: 42,
                    img: null,
                    votes: STATS_MIN_CONTRIBUTORS,
                },
            ],
        })

        const res = await request(env)
        expect(res.status).toBe(200)

        expect(await res.json()).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: STATS_MIN_CONTRIBUTORS }],
        })

        // 写回的是 v2 slots 快照
        const stored = JSON.parse(String(writes(calls)[0].binds[2])) as Record<string, unknown>
        expect(stored.v).toBe(STATS_SNAPSHOT_VERSION)
        expect(stored.suppressed).toBeUndefined()
        expect(stored.slots).toEqual({
            本命: [{ name: '角色 A', id: 42, image: null, count: STATS_MIN_CONTRIBUTORS }],
        })
    })

    it('新鲜的抑制快照不再按 TTL 信任：贡献者凑够后立刻发布正常统计', async () => {
        // 验收：写一条 suppressed 快照 → 再补两个真实贡献者（contributors = 3）
        // → 立刻请求得到正常统计，而不是被压制到 26 小时后。
        const { env, calls } = makeEnv({
            snapshot: snapshotOf(encodeStatsSnapshot(suppressedStats())),
            exists: true,
            contributors: STATS_MIN_CONTRIBUTORS,
            rows: [
                {
                    slot: '本命',
                    cname: '角色 A',
                    bid: 42,
                    img: null,
                    votes: STATS_MIN_CONTRIBUTORS,
                },
            ],
        })

        const res = await request(env)

        expect(res.status).toBe(200)
        expect(res.headers.get('X-Stats-Source')).toBe('COMPUTED')
        expect(await res.json()).toEqual({
            本命: [
                {
                    name: '角色 A',
                    id: 42,
                    image: null,
                    count: STATS_MIN_CONTRIBUTORS,
                },
            ],
        })

        // 正常结果覆盖抑制快照，后续请求可以走 ROW
        const insert = writes(calls)[0]
        expect(insert).toBeDefined()
        const stored = JSON.parse(String(insert.binds[2])) as Record<string, unknown>
        expect(stored.suppressed).toBeUndefined()
        expect(stored.slots).toBeDefined()
    })

    it('旧的抑制边缘缓存条目（无标记）不被返回，重算后正常发布', async () => {
        // 升级前的代码会把抑制响应写进同一个 v3 缓存键，且条目不带标记。
        cache.store.set(
            `https://stats-cache.internal/classic/all/v${STATS_SNAPSHOT_VERSION}`,
            {
                body: JSON.stringify(suppressedStats()),
                status: 200,
                headers: {
                    'Content-Type': 'application/json',
                    'x-snapshot-fetched-at': String(Math.floor(Date.now() / 1000)),
                },
            },
        )

        const { env } = makeEnv({
            exists: true,
            contributors: STATS_MIN_CONTRIBUTORS,
            rows: [
                {
                    slot: '本命',
                    cname: '角色 B',
                    bid: 7,
                    img: null,
                    votes: STATS_MIN_CONTRIBUTORS,
                },
            ],
        })

        const res = await request(env)
        const body = (await res.json()) as Record<string, Array<{ name: string }>>

        expect(res.status).toBe(200)
        // 没有把旧的 suppressed 条目当 HIT 返回
        expect(res.headers.get('X-Stats-Cache')).toBe('REFRESH')
        expect(res.headers.get('X-Stats-Source')).toBe('COMPUTED')
        expect(body['本命'].map((c) => c.name)).toEqual(['角色 B'])
    })

    it('升级前的裸对象快照（含精确票数）不再端出去，改为重算并抑制', async () => {
        const { env, calls } = makeEnv({
            // 旧格式：没有 v2 包装，里面的 count 就是单参与者的真实选择
            snapshot: snapshotOf({ 本命: [{ name: '不该被看到的角色', id: 7, image: null, count: 1 }] }),
            exists: true,
            contributors: 1,
        })

        const res = await request(env)
        const body = await res.text()

        expect(res.status).toBe(200)
        expect(res.headers.get('X-Stats-Source')).toBe('COMPUTED')
        expect(body).not.toContain('不该被看到的角色')
        expect(JSON.parse(body)).toEqual({
            suppressed: true,
            minContributors: STATS_MIN_CONTRIBUTORS,
        })

        // 抑制结果不落库：旧快照不会被覆盖成新的抑制快照（也就不会靠 TTL 继续压制）
        expect(writes(calls)).toHaveLength(0)
        expect(cache.store.size).toBe(0)
    })

    it('边缘缓存键带版本：旧键里的泄露数据不会被当成本次响应', async () => {
        // 旧版缓存键（没有 /v2）里躺着一份升级前的响应
        cache.store.set('https://stats-cache.internal/classic/all', {
            body: JSON.stringify({ 本命: [{ name: '缓存里的旧角色', id: 7, count: 1 }] }),
            status: 200,
            headers: {
                'Content-Type': 'application/json',
                'x-snapshot-fetched-at': String(Math.floor(Date.now() / 1000)),
            },
        })

        const { env } = makeEnv({ exists: true, contributors: 1 })
        const res = await request(env)
        const body = await res.text()

        expect(res.status).toBe(200)
        // 没有命中旧缓存，而是走了自己的取数路径
        expect(res.headers.get('X-Stats-Cache')).toBe('MISS')
        expect(body).not.toContain('缓存里的旧角色')
        expect(JSON.parse(body)).toEqual({
            suppressed: true,
            minContributors: STATS_MIN_CONTRIBUTORS,
        })
    })
})

describe('shared/stats-publish 发布规则', () => {
    it('阈值边界：2 人抑制、3 人发布；NaN 也按抑制处理（fail closed）', () => {
        expect(shouldSuppressStats(0)).toBe(true)
        expect(shouldSuppressStats(1)).toBe(true)
        expect(shouldSuppressStats(STATS_MIN_CONTRIBUTORS - 1)).toBe(true)
        expect(shouldSuppressStats(STATS_MIN_CONTRIBUTORS)).toBe(false)
        expect(shouldSuppressStats(Number.NaN)).toBe(true)
    })

    it('编码/解码：抑制与 slots 都能往返，旧格式返回 null', () => {
        const slots: StatsSlots = {
            本命: [{ name: '角色 A', id: 42, image: null, count: 3 }],
        }

        expect(decodeStatsSnapshot(JSON.parse(JSON.stringify(encodeStatsSnapshot(slots))))).toEqual(slots)
        expect(
            decodeStatsSnapshot(JSON.parse(JSON.stringify(encodeStatsSnapshot(suppressedStats())))),
        ).toEqual({ suppressed: true, minContributors: STATS_MIN_CONTRIBUTORS })

        // 升级前的裸对象：必须当作 miss
        expect(decodeStatsSnapshot({ 本命: [{ name: 'X', id: 1, count: 1 }] })).toBeNull()
        // 损坏 / 结构不对
        expect(decodeStatsSnapshot(null)).toBeNull()
        expect(decodeStatsSnapshot({ v: STATS_SNAPSHOT_VERSION, slots: [] })).toBeNull()
    })
})
