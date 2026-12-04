// @vitest-environment node
/**
 * 服务端错误不再回显原文
 *
 * 背景：`save.ts` 与 `template/[id].ts` 的 catch 直接 `{ error: e.message }`，
 * `img.ts` 的 502 还带 `detail: String(error)`。D1/SQLite 的 message 里带表名与
 * SQL 片段，fetch 的错误里带内部主机名 —— 匿名可写的接口把原文回给客户端，
 * 等于把 schema 与基础设施细节送出去，错误响应还会变成探测工具。
 *
 * 现在 5xx 统一成 `{ error: { code, requestId } }`：
 *   1. 响应体不含 SQL / 表名 / 堆栈 / 内部主机名
 *   2. 带稳定机器码与可用于对账的 requestId
 *   3. 日志同样只记 requestId + 错误类型（断言不把原始 message 打进日志）
 */
import { describe, expect, it, vi } from 'vitest'
import { onRequestPost as saveHandler } from '../functions/api/save'
import { onRequestGet as getTemplateHandler } from '../functions/api/template/[id]'
import { onRequestPost as createHandler } from '../functions/api/template/create'
import { onRequestGet as imgHandler } from '../functions/api/img'

const SECRETS = ['SQLITE_ERROR', 'save_items', 'custom_templates', 'ENOTFOUND', 'internal.example', 'SELECT * FROM']

function assertSanitized(body: string) {
    for (const secret of SECRETS) expect(body, secret).not.toContain(secret)
    expect(body).not.toContain('at ') // 堆栈
}

function assertShape(body: unknown, code: string) {
    const parsed = body as { error?: { code?: string; requestId?: string } }
    expect(parsed.error?.code).toBe(code)
    expect(parsed.error?.requestId).toMatch(/^[0-9a-f-]{36}$/i)
}

/** 任何 D1 访问都抛一个带表名/SQL 的错误，模拟线上故障 */
const brokenDb = {
    prepare() {
        throw new Error('D1_ERROR: SELECT * FROM save_items WHERE id = ? — SQLITE_ERROR')
    },
}

const request = (url: string, body?: unknown) =>
    new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.20.0.1' },
        body: JSON.stringify(body ?? {}),
    })

describe('/api/save 500', () => {
    it('不回显 D1 原文，只给 code + requestId', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const res = await saveHandler({
            request: request('https://oshigrid.me/api/save', {
                templateId: 'classic',
                items: [{ label: 'a' }],
            }),
            env: { DB: brokenDb, PRIVACY_SALT: 'test-salt' },
            params: {},
            data: {},
            next: async () => new Response(null),
        } as never)

        expect(res.status).toBe(500)
        const text = await res.text()
        assertSanitized(text)
        assertShape(JSON.parse(text), 'internal_error')

        // 日志也不含原始 message / 堆栈
        const logged = errorSpy.mock.calls.flat().map(String).join(' ')
        assertSanitized(logged)
        expect(logged).toContain('requestId=')
        errorSpy.mockRestore()
    })
})

describe('/api/template/:id 500', () => {
    it('不回显 D1 原文', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const res = await getTemplateHandler({
            request: new Request('https://oshigrid.me/api/template/abc12'),
            env: { DB: brokenDb },
            params: { id: 'abc12' },
            data: {},
            next: async () => new Response(null),
        } as never)

        expect(res.status).toBe(500)
        const text = await res.text()
        assertSanitized(text)
        assertShape(JSON.parse(text), 'internal_error')
        errorSpy.mockRestore()
    })
})

describe('/api/template/create 500', () => {
    it('不回显 D1 原文（与其它端点同一形状）', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const res = await createHandler({
            request: request('https://oshigrid.me/api/template/create', {
                title: 't',
                config: { cols: 3, items: ['a'] },
            }),
            env: { DB: brokenDb, PRIVACY_SALT: 'test-salt' },
            params: {},
            data: {},
            next: async () => new Response(null),
        } as never)

        expect(res.status).toBe(500)
        const text = await res.text()
        assertSanitized(text)
        assertShape(JSON.parse(text), 'internal_error')
        errorSpy.mockRestore()
    })
})

describe('/api/img 502', () => {
    it('不回显回源的网络错误原文', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const originalFetch = globalThis.fetch
        const originalCaches = (globalThis as { caches?: unknown }).caches
        ;(globalThis as unknown as { caches: unknown }).caches = {
            default: {
                async match() {
                    return undefined
                },
                async put() {
                    return undefined
                },
            },
        }
        globalThis.fetch = (async () => {
            throw new Error('getaddrinfo ENOTFOUND internal.example (10.0.0.7)')
        }) as typeof globalThis.fetch

        try {
            const res = await imgHandler({
                request: new Request(
                    'https://oshigrid.me/api/img?url=' +
                        encodeURIComponent('https://lain.bgm.tv/pic/crt/l/00/71/10452_crt_UusO7.jpg'),
                ),
                env: {},
                params: {},
                waitUntil: () => undefined,
                passThroughOnException: () => undefined,
                next: async () => new Response(null),
                data: {},
            } as never)

            expect(res.status).toBe(502)
            const text = await res.text()
            assertSanitized(text)
            assertShape(JSON.parse(text), 'upstream_fetch_failed')
            expect(text).not.toContain('"detail"')
        } finally {
            globalThis.fetch = originalFetch
            ;(globalThis as unknown as { caches?: unknown }).caches = originalCaches
            errorSpy.mockRestore()
        }
    })
})
