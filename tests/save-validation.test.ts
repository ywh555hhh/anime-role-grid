// @vitest-environment node
/**
 * `/api/save` 请求体上限与字段校验
 *
 * 背景：这个接口匿名可写，旧实现 `await request.json()` 之后只检查
 * `Array.isArray(items)`，于是体积、条数、字段类型/长度全由客户端决定。
 * 现在在解析前限制 64 KiB、最多 60 个槽位（与建模板上限对齐），并用 zod 校验字段类型；
 * 槽位数超过目标模板的格数仍按错位槽位拒掉。
 * 用户可见文本（label/customTitle/角色名）超长时截断而不是整单失败。
 *
 * 这个文件守住：
 *   1. 声明超限（Content-Length）时 413，且**不读请求体**
 *   2. 没声明长度、分块传输超限时同样 413（流式计数兜底）
 *   3. `items` 超过 30 条 / 字段类型不对 → 400，且不产生任何 D1 写入
 *   4. 模板必须真实存在、槽位不能越界，`slot_label` 取模板定义而不是客户端值
 *   5. 单 IP 超过每小时配额 → 429，且不再写 D1
 *   6. 正常存档：文本按上限截断、超长图片地址与 data:image 不落库
 *
 * 用 node 环境：服务端模块依赖 `crypto.subtle` 与 Web Streams。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SAVE_RATE_LIMIT, onRequestPost as saveHandler } from '../functions/api/save'

// ---------------------------------------------------------------- 桩

interface DbCall {
    sql: string
    binds: unknown[]
}

interface FakeDb {
    env: {
        DB: {
            prepare: (sql: string) => {
                bind: (...binds: unknown[]) => DbCall & { first: () => Promise<unknown> }
            }
            batch: (statements: DbCall[]) => Promise<void>
        }
        PRIVACY_SALT: string
    }
    prepared: DbCall[]
    batches: DbCall[][]
}

/**
 * 模拟 D1。
 *
 * 内置模板不需要读库；自定义模板会走 `SELECT config FROM custom_templates`，
 * 所以这里要能回应 `first()`。`custom` 里没有的 id 就返回 null（= 模板不存在）。
 */
function makeEnv(custom: Record<string, unknown> = {}): FakeDb {
    const prepared: DbCall[] = []
    const batches: DbCall[][] = []
    const customConfigs = new Map(
        Object.entries(custom).map(([id, config]) => [id, JSON.stringify(config)]),
    )

    const env = {
        PRIVACY_SALT: 'test-salt',
        DB: {
            prepare(sql: string) {
                return {
                    bind(...binds: unknown[]): DbCall & { first: () => Promise<unknown> } {
                        const call = { sql, binds }
                        prepared.push(call)
                        return {
                            ...call,
                            async first() {
                                if (/FROM custom_templates/i.test(sql)) {
                                    const id = String(binds[0])
                                    return customConfigs.has(id)
                                        ? { config: customConfigs.get(id) }
                                        : null
                                }
                                throw new Error(`unexpected first(): ${sql}`)
                            },
                        }
                    },
                }
            },
            async batch(statements: DbCall[]) {
                batches.push(statements)
            },
        },
    }

    return { env, prepared, batches }
}

/** 只看写入语句（模板校验会多出一条 SELECT，不算写） */
const writesOf = (db: FakeDb): DbCall[] =>
    db.prepared.filter((call) => /^\s*(INSERT|UPDATE|DELETE)/i.test(call.sql))

/**
 * 构造请求对象。
 * `guardRead` 下任何读取请求体的动作都会抛错——用来证明「预检 413 时没读 body」。
 */
function makeRequest(options: {
    body?: string
    headers?: Record<string, string>
    guardRead?: boolean
}): Request {
    const bytes = new TextEncoder().encode(options.body ?? '')
    let sent = false

    const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
            if (options.guardRead) throw new Error('request body must not be read')
            if (sent) {
                controller.close()
                return
            }
            sent = true
            controller.enqueue(bytes)
        },
    })

    return {
        url: 'https://oshigrid.me/api/save',
        headers: new Headers(options.headers ?? {}),
        body: stream,
    } as unknown as Request
}

const ctxFor = (request: Request, env: unknown) =>
    ({
        request,
        env,
        params: {},
        waitUntil: () => undefined,
        passThroughOnException: () => undefined,
        next: async () => new Response(null),
        data: {},
    }) as never

const post = (request: Request, env: unknown) => saveHandler(ctxFor(request, env))

const jsonBody = (payload: unknown) =>
    JSON.stringify(payload)

const validPayload = {
    templateId: 'classic',
    customTitle: '我的网格',
    items: [
        {
            // 客户端标签会被服务端换成模板定义里的标签（「本命」）
            label: '客户端随便写的标签',
            character: {
                name: '角色 A',
                image: 'https://lain.bgm.tv/pic/crt/l/a.jpg',
                bangumiId: 42,
                category: 'character',
                subjectType: 'anime',
            },
        },
    ],
}

let db: FakeDb

beforeEach(() => {
    db = makeEnv()
})

// ---------------------------------------------------------------- 用例

describe('/api/save 体积上限', () => {
    it('Content-Length 超限时 413，且完全不读请求体', async () => {
        const request = makeRequest({
            headers: { 'Content-Length': String(70 * 1024) },
            guardRead: true,
        })

        const res = await post(request, db.env)

        expect(res.status).toBe(413)
        expect(db.prepared).toHaveLength(0)
        expect(db.batches).toHaveLength(0)
    })

    it('没有 Content-Length 时，按实际读取字节数拒绝超限请求', async () => {
        const request = makeRequest({
            body: jsonBody({ templateId: 'classic', items: [], pad: 'x'.repeat(70 * 1024) }),
        })

        const res = await post(request, db.env)

        expect(res.status).toBe(413)
        expect(db.prepared).toHaveLength(0)
    })
})

describe('/api/save 字段校验', () => {
    it('items 超过 60 条 → 400，不写 D1', async () => {
        const items = Array.from({ length: 61 }, (_, i) => ({ label: `slot-${i}` }))
        const res = await post(
            makeRequest({ body: jsonBody({ templateId: 'classic', items }) }),
            db.env,
        )

        expect(res.status).toBe(400)
        expect(db.prepared).toHaveLength(0)
    })

    it('items 不是数组 → 400', async () => {
        const res = await post(
            makeRequest({ body: jsonBody({ templateId: 'classic', items: 'nope' }) }),
            db.env,
        )

        expect(res.status).toBe(400)
        expect(db.prepared).toHaveLength(0)
    })

    it('label 类型不对 → 400', async () => {
        const res = await post(
            makeRequest({
                body: jsonBody({
                    templateId: 'classic',
                    items: [{ label: 123, character: { name: '角色 A' } }],
                }),
            }),
            db.env,
        )

        expect(res.status).toBe(400)
        expect(db.prepared).toHaveLength(0)
    })

    it('character.name 类型不对 → 400', async () => {
        const res = await post(
            makeRequest({
                body: jsonBody({
                    templateId: 'classic',
                    items: [{ label: '第一格', character: { name: ['not', 'a', 'string'] } }],
                }),
            }),
            db.env,
        )

        expect(res.status).toBe(400)
        expect(db.prepared).toHaveLength(0)
    })

    it('JSON 破损 → 400（不是 500）', async () => {
        const res = await post(makeRequest({ body: '{"templateId":' }), db.env)

        expect(res.status).toBe(400)
        expect(db.prepared).toHaveLength(0)
    })
})

describe('/api/save 正常存档', () => {
    it('写入 saves + save_items，文本按上限截断，超长地址与 data:image 不落库', async () => {
        const longLabel = 'L'.repeat(200)
        const longTitle = 'T'.repeat(300)
        const longName = 'N'.repeat(200)

        const res = await post(
            makeRequest({
                body: jsonBody({
                    templateId: 'classic',
                    customTitle: longTitle,
                    items: [
                        {
                            label: longLabel,
                            character: {
                                name: longName,
                                image: 'https://lain.bgm.tv/pic/crt/l/a.jpg',
                                bangumiId: 42,
                                category: 'c'.repeat(50),
                                subjectType: 'anime',
                            },
                        },
                        // 没有角色：跳过，不产生 save_items
                        { label: '空槽位' },
                        // data:image 会被丢弃
                        { label: 'base64', character: { name: '角色 B', image: 'data:image/png;base64,AAAA' } },
                        // 超长地址会被丢弃
                        {
                            label: '超长地址',
                            character: { name: '角色 C', image: `https://lain.bgm.tv/${'a'.repeat(3000)}` },
                        },
                    ],
                }),
                headers: { 'User-Agent': 'Mozilla/5.0 (iPhone) Mobile' },
            }),
            db.env,
        )

        expect(res.status).toBe(200)
        expect(db.batches).toHaveLength(1)

        const [save, first, second, third] = db.prepared
        expect(db.prepared).toHaveLength(4)
        expect(db.batches[0]).toHaveLength(4)

        // saves：标题截断到 100，设备类型来自 UA
        expect(save.sql).toContain('INSERT INTO saves')
        expect(save.binds[1]).toBe('classic')
        expect(save.binds[2]).toBe('T'.repeat(100))
        expect(save.binds[3]).toMatch(/^[0-9a-f]{64}$/)
        expect(save.binds[4]).toBe('Mobile')

        // 三行 save_items 共用同一个 save id
        const saveId = save.binds[0]
        for (const item of [first, second, third]) {
            expect(item.sql).toContain('INSERT INTO save_items')
            expect(item.binds[0]).toBe(saveId)
        }

        // 第一行：槽位标签用模板定义（「本命」）而不是客户端提交的 longLabel；
        // name/category 仍按上限截断
        expect(first.binds[2]).toBe('本命')
        expect(first.binds[2]).not.toBe(longLabel.slice(0, 60))
        expect(first.binds[3]).toBe('N'.repeat(80))
        expect(first.binds[5]).toBe(42)
        expect(first.binds[6]).toBe('c'.repeat(20))
        expect(first.binds[7]).toBe('anime')

        // data:image 与超长地址都不落库
        expect(second.binds[4]).toBeNull()
        expect(third.binds[4]).toBeNull()
    })

    it('空 items 仍写 saves（统计口径不变）', async () => {
        const res = await post(
            makeRequest({ body: jsonBody({ templateId: 'classic', items: [] }) }),
            db.env,
        )

        expect(res.status).toBe(200)
        expect(db.prepared).toHaveLength(1)
        expect(db.prepared[0].sql).toContain('INSERT INTO saves')
    })
})

describe('/api/save 模板与槽位校验', () => {
    it('不存在的模板 → 400，写库前拒掉（只有一次存在性查询，没有 INSERT）', async () => {
        const res = await post(
            makeRequest({ body: jsonBody({ templateId: 'zzzzz', items: [] }) }),
            db.env,
        )

        expect(res.status).toBe(400)
        expect(await res.json()).toMatchObject({ error: 'Unknown template' })
        expect(writesOf(db)).toHaveLength(0)
        expect(db.batches).toHaveLength(0)
    })

    it('内置模板槽位越界 → 400，不写 D1', async () => {
        // classic 只有 15 格；16 格没超过全局上限（60），属于「错位槽位」
        const items = Array.from({ length: 16 }, (_, i) => ({ label: `slot-${i}` }))
        const res = await post(
            makeRequest({ body: jsonBody({ templateId: 'classic', items }) }),
            db.env,
        )

        expect(res.status).toBe(400)
        expect(await res.json()).toMatchObject({ error: 'Slot index out of range' })
        expect(writesOf(db)).toHaveLength(0)
        expect(db.batches).toHaveLength(0)
    })

    it('自定义模板按 config.items 校验槽位，合法保存用模板标签落库', async () => {
        const custom = makeEnv({ abcde: { cols: 2, items: ['甲', '乙'] } })

        // 3 格 > 模板的 2 格 → 400，且不写 D1
        let res = await post(
            makeRequest({
                body: jsonBody({
                    templateId: 'abcde',
                    items: [{ label: 'x' }, { label: 'y' }, { label: 'z' }],
                }),
            }),
            custom.env,
        )
        expect(res.status).toBe(400)
        expect(writesOf(custom)).toHaveLength(0)

        // 2 格 → 200：标签来自模板 config，客户端标签被忽略
        res = await post(
            makeRequest({
                body: jsonBody({
                    templateId: 'abcde',
                    items: [
                        { label: '伪造标签', character: { name: '角色 A', bangumiId: 1 } },
                        { label: '第二格', character: { name: '角色 B', bangumiId: 2 } },
                    ],
                }),
            }),
            custom.env,
        )
        expect(res.status).toBe(200)

        const itemRows = writesOf(custom).filter((call) =>
            call.sql.includes('INSERT INTO save_items'),
        )
        expect(itemRows.map((call) => call.binds[2])).toEqual(['甲', '乙'])
    })
})

describe('/api/save 限流', () => {
    it('单 IP 超过每小时配额 → 429，且不再写 D1', async () => {
        const ip = '203.0.113.7'
        const request = () =>
            makeRequest({
                body: jsonBody({ templateId: 'classic', items: [] }),
                headers: { 'CF-Connecting-IP': ip },
            })

        for (let i = 0; i < SAVE_RATE_LIMIT.perIpPerHour; i++) {
            const res = await post(request(), db.env)
            expect(res.status).toBe(200)
        }
        const writesBefore = writesOf(db).length
        expect(writesBefore).toBe(SAVE_RATE_LIMIT.perIpPerHour)

        const res = await post(request(), db.env)
        expect(res.status).toBe(429)
        expect(res.headers.get('Retry-After')).toBe('3600')
        expect(writesOf(db)).toHaveLength(writesBefore)
    })

    it('429 日志只留限流事件与 requestId，不写请求 IP 明文（v4 / v6）', async () => {
        // 明文 IP + 同一时间窗的 D1 行（user_hash/device_type）足以把「谁」重新关联出来。
        const ips = ['203.0.113.9', '2001:db8::9']
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            for (const ip of ips) {
                const request = () =>
                    makeRequest({
                        body: jsonBody({ templateId: 'classic', items: [] }),
                        headers: { 'CF-Connecting-IP': ip },
                    })
                for (let i = 0; i < SAVE_RATE_LIMIT.perIpPerHour; i++) {
                    expect((await post(request(), db.env)).status).toBe(200)
                }
                expect((await post(request(), db.env)).status).toBe(429)
            }
        } catch (err) {
            warn.mockRestore()
            throw err
        }

        // 先读取再 restore：mockRestore 会清掉 mock.calls
        const lines = warn.mock.calls
            .map((call) => call.map(String).join(' '))
            .filter((line) => line.includes('rate limited'))
        warn.mockRestore()
        expect(lines).toHaveLength(ips.length)
        for (const line of lines) {
            expect(line).toContain('requestId=')
            expect(line).not.toContain('ip=')
            for (const ip of ips) expect(line).not.toContain(ip)
            // 防止换成别的形式回写：IPv4 字面量与 v6 前缀都不能出现
            expect(line).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)
            expect(line.toLowerCase()).not.toContain('2001:db8')
        }
    })
})
