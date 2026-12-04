// @vitest-environment node
/**
 * `/api/stats/<templateId>` 的 period / templateId 边界（D1 读写放大回归测试）
 *
 * 背景：旧实现把 query 里的 `period` 原样拼进边缘缓存键和 statistics_cache 的主键。
 * `?period=x1`、`?period=x2`…… 每个新值都是新缓存键 + 新快照行，都会 miss 掉缓存、
 * 跑一次全量聚合、再写一行快照 —— 高基数参数可以持续刷 D1 读写。
 * 另外 templateId 也完全不校验，随便编的 id 同样能为每一条写入一行快照。
 *
 * 这个文件守住：
 *   1. 任意 period 都归一到 `all`：不同 period 共享同一个缓存条目，重复请求 HIT、不再碰 D1
 *   2. 重算只写 `period = 'all'` 的快照，绝不会按请求里的值写入
 *   3. 不存在的 templateId → 200 空统计（`EMPTY`），不跑聚合、不写快照、不写边缘缓存
 *   4. 非法 templateId 格式（含 `/`、`..`）→ 400，一次 D1 都不访问
 *
 * 与 stale-if-error.test.ts 一样用 node 环境 + 桩化 caches/D1，直接调用真实的 onRequestGet。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestGet as statsHandler } from '../functions/api/stats/[templateId]'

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

interface DbOptions {
    /** statistics_cache 里已有的快照（null = 没有） */
    snapshot?: { data: string; updated_at: number } | null
    /** templateExists 的结果 */
    exists?: boolean
    /** 量算聚合返回的行 */
    rows?: Array<{
        slot_label: string
        character_name: string
        bangumi_id: number | null
        img_url: string | null
        vote_count: number
    }>
    /**
     * 该模板的独立贡献者数（发布门槛）。默认 5 ≥ 阈值，保证旧用例拿到正常榜单；
     * 需要验证抑制时传 1 / 2。
     */
    contributors?: number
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
                            // updateStats 先数独立贡献者（发布门槛：低于阈值就抑制，不跑聚合）
                            if (/COUNT\(DISTINCT\s+(?:\w+\.)?user_hash\)/i.test(sql)) {
                                return { contributors: options.contributors ?? 5 }
                            }
                            if (sql.includes('custom_templates')) {
                                return options.exists ? { found: 1 } : null
                            }
                            throw new Error(`unexpected first(): ${sql}`)
                        },
                        async all() {
                            if (sql.includes('save_items')) {
                                const rows = options.rows ?? []
                                // 实现里的发布规则：没有 bangumi_id 的条目不上榜。
                                // 这里按 SQL 是否带过滤条件模拟数据库行为——
                                // 少了这条条件，测试里的“纯文本候选”就会漏进结果。
                                const filterIds = /bangumi_id\s*>\s*0/i.test(sql)
                                return {
                                    results: filterIds
                                        ? rows.filter(
                                              (row) =>
                                                  typeof row.bangumi_id === 'number' &&
                                                  row.bangumi_id > 0,
                                          )
                                        : rows,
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

function makeContext(
    env: { DB: unknown },
    path: string,
    templateId: string | undefined,
): unknown {
    return {
        ...ctx,
        env,
        request: new Request(`https://oshigrid.me${path}`),
        params: templateId === undefined ? {} : { templateId },
    }
}

function countWrites(calls: DbCall[]): number {
    return calls.filter((c) => /^\s*INSERT|^\s*UPDATE|^\s*DELETE/i.test(c.sql)).length
}

beforeEach(async () => {
    await flush()
    cache.store.clear()
})

// ---------------------------------------------------------------- 用例

describe('/api/stats/<templateId> period 与 templateId 校验', () => {
    it('任意 period 都归一到 all：共享缓存键，重复请求 HIT 且不再碰 D1', async () => {
        const rows = [
            {
                slot_label: 'slot0',
                character_name: 'char1',
                bangumi_id: 1,
                img_url: null,
                vote_count: 3,
            },
        ]
        const { env, calls } = makeEnv({ exists: true, rows })

        // ?period=x1（非法值）→ 正常重算，但快照只写 'all'
        let res = await statsHandler(makeContext(env, '/api/stats/classic?period=x1', 'classic') as never)
        expect(res.status).toBe(200)
        expect(res.headers.get('X-Stats-Source')).toBe('COMPUTED')
        expect(await res.text()).toContain('char1')
        await flush()

        const insert = calls.find((c) => /INSERT OR REPLACE INTO statistics_cache/i.test(c.sql))
        expect(insert).toBeDefined()
        // bind: templateId, period, data, updated_at —— period 必须是 'all'
        expect(insert!.binds[1]).toBe('all')

        const keys = [...cache.store.keys()]
        expect(keys).toHaveLength(1)
        expect(keys[0]).toContain('/classic/all')

        // ?period=x2（另一个非法值）→ 命中同一个缓存条目，D1 调用数不变
        const before = calls.length
        res = await statsHandler(makeContext(env, '/api/stats/classic?period=x2', 'classic') as never)
        expect(res.status).toBe(200)
        expect(res.headers.get('X-Stats-Cache')).toBe('HIT')
        expect(calls.length).toBe(before)
        expect(cache.store.size).toBe(1)
    })

    it('不存在的 templateId → 空统计、不重算、不写快照也不写边缘缓存', async () => {
        const { env, calls } = makeEnv({ exists: false })

        // 循环多个随机 id：每一个都不应产生 D1 写入
        for (const id of ['zzz1', 'zzz2', 'zzz3']) {
            const res = await statsHandler(
                makeContext(env, `/api/stats/${id}?period=x9`, id) as never,
            )
            expect(res.status).toBe(200)
            expect(res.headers.get('X-Stats-Source')).toBe('EMPTY')
            expect(await res.text()).toBe('{}')
        }
        await flush()

        expect(calls.some((c) => c.sql.includes('save_items'))).toBe(false)
        expect(countWrites(calls)).toBe(0)
        expect(cache.store.size).toBe(0)
    })

    it('不存在但快照表里躺着一行旧数据 → 仍返回空统计，不返回别人的数据', async () => {
        const { env, calls } = makeEnv({
            exists: false,
            snapshot: { data: JSON.stringify({ slot0: [{ name: 'ghost', count: 1 }] }), updated_at: 0 },
        })

        const res = await statsHandler(
            makeContext(env, '/api/stats/zzz9?period=all', 'zzz9') as never,
        )
        expect(res.status).toBe(200)
        expect(res.headers.get('X-Stats-Source')).toBe('EMPTY')
        expect(await res.text()).toBe('{}')
        expect(countWrites(calls)).toBe(0)
    })

    it('非法 templateId 格式 → 400，且完全不访问 D1', async () => {
        const { env, calls } = makeEnv({ exists: true })

        for (const bad of ['../saves', 'a/b', 'a'.repeat(65)]) {
            const res = await statsHandler(
                makeContext(env, '/api/stats/whatever?period=all', bad) as never,
            )
            expect(res.status).toBe(400)
        }
        expect(calls).toHaveLength(0)
    })

    it('没有 Bangumi id 的客户端纯文本条目不上榜', async () => {
        const { env } = makeEnv({
            exists: true,
            rows: [
                {
                    slot_label: '本命',
                    character_name: '真实角色',
                    bangumi_id: 42,
                    img_url: null,
                    vote_count: 2,
                },
                {
                    slot_label: '本命',
                    character_name: '我来刷榜',
                    bangumi_id: null,
                    img_url: null,
                    vote_count: 1,
                },
            ],
        })

        const res = await statsHandler(
            makeContext(env, '/api/stats/classic?period=all', 'classic') as never,
        )
        expect(res.status).toBe(200)

        const body = (await res.json()) as Record<string, Array<{ name: string }>>
        expect(body['本命'].map((c) => c.name)).toEqual(['真实角色'])
        await flush()
    })
})
