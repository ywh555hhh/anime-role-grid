// @vitest-environment node
/**
 * `/api/save` 请求体上限与字段校验
 *
 * 背景：这个接口匿名可写，旧实现 `await request.json()` 之后只检查
 * `Array.isArray(items)`，于是体积、条数、字段类型/长度全由客户端决定。
 * 现在在解析前限制 64 KiB、最多 30 个槽位，并用 zod 校验字段类型；
 * 用户可见文本（label/customTitle/角色名）超长时截断而不是整单失败。
 *
 * 这个文件守住：
 *   1. 声明超限（Content-Length）时 413，且**不读请求体**
 *   2. 没声明长度、分块传输超限时同样 413（流式计数兜底）
 *   3. `items` 超过 30 条 / 字段类型不对 → 400，且不产生任何 D1 写入
 *   4. 正常存档：文本按上限截断、超长图片地址与 data:image 不落库
 *
 * 用 node 环境：服务端模块依赖 `crypto.subtle` 与 Web Streams。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestPost as saveHandler } from '../functions/api/save'

// ---------------------------------------------------------------- 桩

interface DbCall {
    sql: string
    binds: unknown[]
}

interface FakeDb {
    env: {
        DB: {
            prepare: (sql: string) => { bind: (...binds: unknown[]) => DbCall }
            batch: (statements: DbCall[]) => Promise<void>
        }
        PRIVACY_SALT: string
    }
    prepared: DbCall[]
    batches: DbCall[][]
}

function makeEnv(): FakeDb {
    const prepared: DbCall[] = []
    const batches: DbCall[][] = []

    const env = {
        PRIVACY_SALT: 'test-salt',
        DB: {
            prepare(sql: string) {
                return {
                    bind(...binds: unknown[]): DbCall {
                        const call = { sql, binds }
                        prepared.push(call)
                        return call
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
    templateId: 'tpl-abc',
    customTitle: '我的网格',
    items: [
        {
            label: '第一格',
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
            body: jsonBody({ templateId: 'tpl-abc', items: [], pad: 'x'.repeat(70 * 1024) }),
        })

        const res = await post(request, db.env)

        expect(res.status).toBe(413)
        expect(db.prepared).toHaveLength(0)
    })
})

describe('/api/save 字段校验', () => {
    it('items 超过 30 条 → 400，不写 D1', async () => {
        const items = Array.from({ length: 31 }, (_, i) => ({ label: `slot-${i}` }))
        const res = await post(
            makeRequest({ body: jsonBody({ templateId: 'tpl-abc', items }) }),
            db.env,
        )

        expect(res.status).toBe(400)
        expect(db.prepared).toHaveLength(0)
    })

    it('items 不是数组 → 400', async () => {
        const res = await post(
            makeRequest({ body: jsonBody({ templateId: 'tpl-abc', items: 'nope' }) }),
            db.env,
        )

        expect(res.status).toBe(400)
        expect(db.prepared).toHaveLength(0)
    })

    it('label 类型不对 → 400', async () => {
        const res = await post(
            makeRequest({
                body: jsonBody({
                    templateId: 'tpl-abc',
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
                    templateId: 'tpl-abc',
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
                    templateId: 'tpl-abc',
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
        expect(save.binds[1]).toBe('tpl-abc')
        expect(save.binds[2]).toBe('T'.repeat(100))
        expect(save.binds[3]).toMatch(/^[0-9a-f]{64}$/)
        expect(save.binds[4]).toBe('Mobile')

        // 三行 save_items 共用同一个 save id
        const saveId = save.binds[0]
        for (const item of [first, second, third]) {
            expect(item.sql).toContain('INSERT INTO save_items')
            expect(item.binds[0]).toBe(saveId)
        }

        // 第一行：label/name/category 都截断
        expect(first.binds[2]).toBe('L'.repeat(60))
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
            makeRequest({ body: jsonBody({ templateId: 'tpl-abc', items: [] }) }),
            db.env,
        )

        expect(res.status).toBe(200)
        expect(db.prepared).toHaveLength(1)
        expect(db.prepared[0].sql).toContain('INSERT INTO saves')
    })
})
