// @vitest-environment node
/**
 * `/api/template/create` 的输入上限
 *
 * 背景：这个接口匿名可建模板，旧实现只检查 `title` 与 `config.items` 存在，
 * 就把整个 `config` 原样落库 —— 标题/条目长度、条目数、列数、type 全由客户端决定，
 * 建多少个也没有任何约束。
 *
 * 这个文件守住：
 *   1. 体积：声明超限（Content-Length）与分块超限都在解析前 413
 *   2. 结构：title 缺失、cols 越界、items 超 60、type 不在枚举 → 400，且不写 D1
 *   3. 长度：title/条目/creator/templateName 超长时落库值被截断到上限
 *   4. 配置白名单：未知字段不落库（config 不再是任意 JSON 垃圾桶）
 *   5. 限流：同一 IP 超过每小时配额 → 429，且不再写 D1
 *
 * 用 node 环境：服务端模块依赖 `crypto.subtle` 与 Web Streams。
 */
import { describe, expect, it } from 'vitest'
import { CREATE_RATE_LIMIT, onRequestPost as createHandler } from '../functions/api/template/create'

// ---------------------------------------------------------------- 桩

interface Insert {
    sql: string
    binds: unknown[]
}

interface FakeEnv {
    env: { DB: { prepare: (sql: string) => { bind: (...binds: unknown[]) => { run: () => Promise<unknown> } } }; PRIVACY_SALT: string }
    inserts: Insert[]
}

function makeEnv(): FakeEnv {
    const inserts: Insert[] = []
    return {
        inserts,
        env: {
            PRIVACY_SALT: 'test-salt',
            DB: {
                prepare(sql: string) {
                    return {
                        bind(...binds: unknown[]) {
                            return {
                                async run() {
                                    inserts.push({ sql, binds })
                                    return { success: true }
                                },
                            }
                        },
                    }
                },
            },
        },
    }
}

const URL_ = 'https://example.com/api/template/create'

function jsonRequest(
    body: unknown,
    opts: { ip?: string; headers?: Record<string, string> } = {},
): Request {
    return new Request(URL_, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': opts.ip ?? '10.0.0.1',
            ...opts.headers,
        },
        body: JSON.stringify(body),
    })
}

function callCreate(request: Request, fake: FakeEnv): Promise<Response> {
    return createHandler({ request, env: fake.env, params: {}, data: {}, next: async () => new Response(null) } as never)
}

/** 一个能通过校验的最小请求体 */
function validBody() {
    return {
        title: '我的二次元成分表',
        type: 'grid' as const,
        config: { cols: 4, items: ['a', 'b', 'c', 'd'] },
    }
}

function storedConfig(fake: FakeEnv): Record<string, unknown> {
    const insert = fake.inserts.at(-1)
    if (!insert) throw new Error('没有写入')
    return JSON.parse(String(insert.binds[4])) as Record<string, unknown>
}

// ---------------------------------------------------------------- 用例

describe('体积上限', () => {
    it('声明的 Content-Length 超限时直接 413，不读请求体、不写 D1', async () => {
        const fake = makeEnv()
        const request = jsonRequest(validBody(), {
            headers: { 'Content-Length': String(64 * 1024 + 1) },
        })
        const res = await callCreate(request, fake)
        expect(res.status).toBe(413)
        expect(fake.inserts).toHaveLength(0)
    })

    it('分块传输（无 Content-Length）超限时 413', async () => {
        const fake = makeEnv()
        const payload = new TextEncoder().encode('a'.repeat(70 * 1024))
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(payload)
                controller.close()
            },
        })
        const request = new Request(URL_, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.2' },
            body: stream,
            duplex: 'half',
        } as RequestInit)
        const res = await callCreate(request, fake)
        expect(res.status).toBe(413)
        expect(fake.inserts).toHaveLength(0)
    })

    it('非法 JSON → 400', async () => {
        const fake = makeEnv()
        const request = new Request(URL_, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.3' },
            body: '{"title":',
        })
        const res = await callCreate(request, fake)
        expect(res.status).toBe(400)
        expect(fake.inserts).toHaveLength(0)
    })
})

describe('字段上限与枚举', () => {
    it('title 缺失或为空 → 400，不写 D1', async () => {
        const fake = makeEnv()
        for (const body of [
            { config: { cols: 4, items: ['a'] } },
            { title: '', config: { cols: 4, items: ['a'] } },
        ]) {
            const res = await callCreate(jsonRequest(body, { ip: '10.1.0.1' }), fake)
            expect(res.status).toBe(400)
        }
        expect(fake.inserts).toHaveLength(0)
    })

    it('cols 越界或非整数 → 400', async () => {
        const fake = makeEnv()
        for (const cols of [0, 7, 2.5, '4']) {
            const body = { title: 't', config: { cols, items: ['a'] } }
            const res = await callCreate(jsonRequest(body, { ip: '10.1.0.2' }), fake)
            expect(res.status).toBe(400)
        }
        expect(fake.inserts).toHaveLength(0)
    })

    it('items 超过 60 条 → 400；正好 60 条 → 200 且全部落库', async () => {
        const fake = makeEnv()
        const tooMany = { title: 't', config: { cols: 6, items: Array.from({ length: 61 }, (_, i) => `i${i}`) } }
        expect((await callCreate(jsonRequest(tooMany, { ip: '10.1.0.3' }), fake)).status).toBe(400)
        expect(fake.inserts).toHaveLength(0)

        const exactly = { title: 't', config: { cols: 6, items: Array.from({ length: 60 }, (_, i) => `i${i}`) } }
        expect((await callCreate(jsonRequest(exactly, { ip: '10.1.0.3' }), fake)).status).toBe(200)
        expect(storedConfig(fake).items).toHaveLength(60)
    })

    it('空 items → 400', async () => {
        const fake = makeEnv()
        const res = await callCreate(
            jsonRequest({ title: 't', config: { cols: 4, items: [] } }, { ip: '10.1.0.4' }),
            fake,
        )
        expect(res.status).toBe(400)
        expect(fake.inserts).toHaveLength(0)
    })

    it('type 不在枚举内 → 400；合法 type 原样落库', async () => {
        const fake = makeEnv()
        const bad = { ...validBody(), type: 'weird' }
        expect((await callCreate(jsonRequest(bad, { ip: '10.1.0.5' }), fake)).status).toBe(400)
        expect(fake.inserts).toHaveLength(0)

        const good = { ...validBody(), type: 'bingo' }
        expect((await callCreate(jsonRequest(good, { ip: '10.1.0.5' }), fake)).status).toBe(200)
        expect(fake.inserts.at(-1)?.binds[1]).toBe('bingo')
    })

    it('超长文本按上限截断而不是整单失败', async () => {
        const fake = makeEnv()
        const body = {
            title: 'T'.repeat(80),
            config: {
                cols: 3,
                items: ['I'.repeat(100)],
                creator: 'C'.repeat(80),
                templateName: 'N'.repeat(80),
            },
        }
        const res = await callCreate(jsonRequest(body, { ip: '10.1.0.6' }), fake)
        expect(res.status).toBe(200)

        expect(String(fake.inserts.at(-1)?.binds[2])).toHaveLength(40)
        const config = storedConfig(fake)
        expect(config.items).toEqual(['I'.repeat(40)])
        expect(config.creator).toBe('C'.repeat(40))
        expect(config.templateName).toBe('N'.repeat(40))
    })

    it('配置只保留白名单字段，未知字段不落库', async () => {
        const fake = makeEnv()
        const body = {
            title: 't',
            config: {
                cols: 3,
                items: ['a'],
                evil: 'x'.repeat(1000),
                nested: { deep: true },
                voting: { enabled: true, injected: 'nope' },
            },
        }
        const res = await callCreate(jsonRequest(body, { ip: '10.1.0.7' }), fake)
        expect(res.status).toBe(200)

        const config = storedConfig(fake)
        expect(Object.keys(config).sort()).toEqual(['cols', 'items', 'voting'])
        expect(config.voting).toEqual({ enabled: true })
    })
})

describe('限流', () => {
    it('同一 IP 超过每小时配额 → 429，且 429 之后不再写 D1', async () => {
        const fake = makeEnv()
        const ip = '10.9.9.9'

        for (let i = 0; i < CREATE_RATE_LIMIT.perIpPerHour; i++) {
            expect((await callCreate(jsonRequest(validBody(), { ip }), fake)).status).toBe(200)
        }
        expect(fake.inserts).toHaveLength(CREATE_RATE_LIMIT.perIpPerHour)

        const res = await callCreate(jsonRequest(validBody(), { ip }), fake)
        expect(res.status).toBe(429)
        expect(res.headers.get('Retry-After')).toBe(String(CREATE_RATE_LIMIT.windowMs / 1000))
        expect(fake.inserts).toHaveLength(CREATE_RATE_LIMIT.perIpPerHour)
    })
})

describe('配置缺失', () => {
    it('没有 PRIVACY_SALT → 500 且不写 D1', async () => {
        const fake = makeEnv()
        const env = { ...fake.env, PRIVACY_SALT: '' }
        const res = await createHandler({
            request: jsonRequest(validBody(), { ip: '10.2.0.1' }),
            env,
            params: {},
            data: {},
            next: async () => new Response(null),
        } as never)
        expect(res.status).toBe(500)
        expect(fake.inserts).toHaveLength(0)
    })
})
