// @vitest-environment node
/**
 * `/api/img` 回源白名单与重定向处理（SSRF 回归测试）
 *
 * 背景：旧实现用 `fetch(url, { redirect: 'follow' })` 回源。白名单只校验了**首个** URL，
 * 于是 `lain.bgm.tv` 只要能返回一个 302，就能把边缘节点带去任意主机（任意出网 / SSRF）。
 * 现在改成 `redirect: 'manual'` + 每一跳重新过白名单 + 限跳数。
 *
 * 这个文件守住五件事：
 *   1. 白名单站点 302 到站外主机 → 只发生一次 fetch，且不产生任何站外请求
 *   2. 带凭据（`user:pass@`）或非默认端口的 URL 在请求前就被拒
 *   3. 白名单内部的跳转仍然可用（302 相对路径 + 绝对路径），且每一跳都是白名单 URL
 *   4. 跳转次数超限时停下，不会无限回源
 *   5. 只有图片类型能穿过代理（`text/html` / `image/svg+xml` 415），且响应体有体积上限
 *
 * 为什么用 node 环境：这是服务端模块，要真实用到 `fetch` / `AbortSignal.timeout`。
 * 为什么放 tests/：functions/ 依赖 @cloudflare/workers-types 的全局类型，
 * 放进 src/ 会让 `vue-tsc -b` 构建失败（详见 tests/stale-if-error.test.ts 的说明）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { onRequestGet as imgHandler } from '../functions/api/img'

// ---------------------------------------------------------------- 桩

/** 记录每一次回源，测试只关心「打到了谁」 */
interface FetchCall {
    url: string
    redirect: RequestRedirect | undefined
}

let calls: FetchCall[] = []
let originalFetch: typeof globalThis.fetch

/** 用一张 1x1 PNG 冒充上游图片 */
function imageResponse(extraHeaders: Record<string, string> = {}): Response {
    return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { 'Content-Type': 'image/png', ...extraHeaders },
    })
}

/** 模拟「上游被投毒 / 走错路径」时返回的文档 */
function documentResponse(contentType: string, body = '<!doctype html><script>alert(1)</script>'): Response {
    return new Response(body, { status: 200, headers: { 'Content-Type': contentType } })
}

/**
 * 分块响应体：用来验证「不靠 Content-Length 也能挡住超大响应」。
 */
function chunkedStream(chunks: number[]): ReadableStream<Uint8Array> {
    let index = 0
    return new ReadableStream<Uint8Array>({
        pull(controller) {
            if (index >= chunks.length) {
                controller.close()
                return
            }
            controller.enqueue(new Uint8Array(chunks[index++]))
        },
    })
}

function redirectResponse(location: string, status = 302): Response {
    return new Response(null, { status, headers: { Location: location } })
}

/** 按顺序返回预设响应的 fetch 桩（记录 redirect 选项，用来断言没退回 follow） */
function stubFetch(handlers: Array<(url: string) => Response>) {
    let index = 0
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        calls.push({ url, redirect: init?.redirect })
        const handler = handlers[index++]
        if (!handler) throw new Error(`意料之外的第 ${index} 次回源：${url}`)
        return handler(url)
    }) as typeof globalThis.fetch
}

/** 最小的 Cache API 桩：内存 Map，支持 match / put / delete */
class FakeCache {
    store = new Map<string, Response>()
    deleted: string[] = []
    async match(req: Request): Promise<Response | undefined> {
        const hit = this.store.get(req.url)
        return hit?.clone()
    }
    async put(req: Request, res: Response): Promise<void> {
        this.store.set(req.url, res.clone())
    }
    async delete(req: Request): Promise<boolean> {
        this.deleted.push(req.url)
        return this.store.delete(req.url)
    }
}

/** 构造一个缓存键（与原实现/新采用的格式一致，便于预置条目） */
const cacheKeyFor = (upstreamUrl: string, version?: string) =>
    version
        ? `https://img-cache.internal/${version}/${encodeURIComponent(upstreamUrl)}`
        : `https://img-cache.internal/${encodeURIComponent(upstreamUrl)}`

/** 每个用例独享的缓存桩；断言「错误响应不会被写进边缘缓存」时要用 */
let cacheStore: FakeCache

const pending: Promise<unknown>[] = []
const ctx = (target: string) => ({
    request: new Request(`https://oshigrid.me/api/img?url=${encodeURIComponent(target)}`),
    env: {},
    params: {},
    waitUntil: (p: Promise<unknown>) => pending.push(p),
    passThroughOnException: () => undefined,
    next: async () => new Response(null),
    data: {},
})

const proxy = (target: string) => imgHandler(ctx(target) as never)

async function expectRejected(target: string, status: number) {
    const res = await proxy(target)
    const body = await res.text()
    expect(res.status).toBe(status)
    // 被拒的地址不能出现在响应体里（否则错误信息就成了探测工具）
    expect(body).not.toContain(target)
    return res
}

beforeEach(() => {
    calls = []
    originalFetch = globalThis.fetch
    cacheStore = new FakeCache()
    ;(globalThis as unknown as { caches: unknown }).caches = { default: cacheStore }
})

afterEach(() => {
    globalThis.fetch = originalFetch
})

// ---------------------------------------------------------------- 用例

describe('/api/img 回源重定向', () => {
    it('白名单站点 302 到站外主机时：不产生第二次 fetch，返回 502', async () => {
        stubFetch([() => redirectResponse('https://evil.example.com/secret.png')])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/00/71/10452_crt_UusO7.jpg')

        expect(res.status).toBe(502)
        // ★ 核心断言：只打了一次，而且打在白名单主机上
        expect(calls).toHaveLength(1)
        expect(calls.every((c) => new URL(c.url).hostname === 'lain.bgm.tv')).toBe(true)
        // 没有退回自动跟随（那正是漏洞本身）
        expect(calls[0].redirect).toBe('manual')
    })

    it('protocol-relative 与 IP 字面量重定向同样被拒', async () => {
        for (const location of ['//evil.example.com/x.png', 'https://127.0.0.1:8080/x.png', 'http://[::1]/x.png']) {
            calls = []
            stubFetch([() => redirectResponse(location)])
            const res = await proxy(`https://lain.bgm.tv/pic/cover/l/aa/bb/${encodeURIComponent(location)}.jpg`)
            expect(res.status, location).toBe(502)
            expect(calls, location).toHaveLength(1)
        }
    })

    it('3xx 但没有 Location 时按失败处理，不会当成图片返回', async () => {
        stubFetch([() => new Response(null, { status: 302 })])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/fc/67/14671_crt_8Mw8b.jpg')

        expect(res.status).toBe(502)
        expect(calls).toHaveLength(1)
    })
})

describe('/api/img 目标地址校验', () => {
    it('带凭据的 URL 在发起请求前就被拒（不产生任何回源）', async () => {
        stubFetch([() => imageResponse()])

        await expectRejected('https://user:pass@lain.bgm.tv/pic/crt/l/00/71/10452_crt_UusO7.jpg', 400)

        expect(calls).toHaveLength(0)
    })

    it('非默认端口被拒（不产生任何回源）', async () => {
        stubFetch([() => imageResponse()])

        await expectRejected('https://lain.bgm.tv:8443/pic/crt/l/00/71/10452_crt_UusO7.jpg', 400)

        expect(calls).toHaveLength(0)
    })

    it('白名单之外的主机被拒，包括仅是后缀相似的域名', async () => {
        stubFetch([() => imageResponse()])

        for (const target of [
            'https://evil.example.com/a.png',
            // 后缀匹配的经典绕过：`notbgm.tv` / `lain.bgm.tv.evil.com`
            'https://notbgm.tv/a.png',
            'https://lain.bgm.tv.evil.com/a.png',
            // 只收紧到图片主机：整站域名不再是合法回源目标
            'https://api.bgm.tv/v0/characters',
            'https://bgm.tv/a.png',
        ]) {
            await expectRejected(target, 400)
        }

        expect(calls).toHaveLength(0)
    })
})

describe('/api/img 响应类型与体积', () => {
    it('上游返回 text/html 时 415，不把同源 HTML 透传出去', async () => {
        stubFetch([() => documentResponse('text/html; charset=utf-8')])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/trap.html')

        expect(res.status).toBe(415)
        expect(res.headers.get('Content-Type')).toContain('application/json')
        // ★ 核心断言：响应体里没有上游文档，导航到代理 URL 也拿不到可执行的 HTML
        expect(await res.text()).not.toContain('doctype')
        // 错误响应不能被缓存成「这张图就是 HTML」
        expect(cacheStore.store.size).toBe(0)
    })

    it('image/svg+xml 被拒（SVG 可以内嵌脚本）', async () => {
        stubFetch([() => documentResponse('image/svg+xml')])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/trap.svg')

        expect(res.status).toBe(415)
        expect(cacheStore.store.size).toBe(0)
    })

    it('缺失 Content-Type 时按非图片处理（不再默认成 image/jpeg）', async () => {
        stubFetch([() => new Response(new Uint8Array([0x89, 0x50]))])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/no-type')

        expect(res.status).toBe(415)
    })

    it('image/png 正常通过：参数被剥离、保留 nosniff', async () => {
        stubFetch([() => imageResponse({ 'Content-Type': 'image/png; charset=binary' })])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/69/75/184752_crt_5f85k.jpg')

        expect(res.status).toBe(200)
        expect(res.headers.get('Content-Type')).toBe('image/png')
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    })

    it('非标准写法 image/jpg 归一成 image/jpeg 后仍可用（不误伤图片）', async () => {
        stubFetch([() => imageResponse({ 'Content-Type': 'image/jpg' })])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/00/71/10452_crt_UusO7.jpg')

        expect(res.status).toBe(200)
        expect(res.headers.get('Content-Type')).toBe('image/jpeg')
    })

    it('Content-Length 超限时直接 413，不缓存', async () => {
        stubFetch([
            () =>
                new Response(new Uint8Array([0x89, 0x50]), {
                    status: 200,
                    headers: {
                        'Content-Type': 'image/png',
                        'Content-Length': String(9 * 1024 * 1024),
                    },
                }),
        ])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/huge.jpg')

        expect(res.status).toBe(413)
        expect(cacheStore.store.size).toBe(0)
    })

    it('Content-Length 缺失时，流式体积超限会中断响应体', async () => {
        stubFetch([
            () =>
                new Response(chunkedStream([3 * 1024 * 1024, 3 * 1024 * 1024, 3 * 1024 * 1024]), {
                    status: 200,
                    headers: { 'Content-Type': 'image/png' },
                }),
        ])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/chunked.jpg')

        expect(res.status).toBe(200)
        // 超过 8 MiB 后流被中断：读取完整响应体会失败，而不是把 9 MiB 全都搬进来
        await expect(res.arrayBuffer()).rejects.toThrow()
    })
})

describe('/api/img 白名单内跳转', () => {
    it('站内 302/307 仍会被跟随，每一跳都是白名单 URL', async () => {
        stubFetch([
            () => redirectResponse('/pic/crt/l/00/71/10452_crt_UusO7.jpg?v=2', 302),
            () => redirectResponse('https://lain.chii.in/pic/crt/l/00/71/10452_crt_UusO7.jpg', 307),
            () => imageResponse(),
        ])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/00/71/10452_crt_UusO7.jpg')

        expect(res.status).toBe(200)
        expect(res.headers.get('Content-Type')).toBe('image/png')
        expect(calls).toHaveLength(3)
        expect(calls.map((c) => new URL(c.url).hostname)).toEqual([
            'lain.bgm.tv',
            'lain.bgm.tv',
            'lain.chii.in',
        ])
        // 相对 Location 必须相对上一跳解析，而不是相对本站
        expect(calls[1].url).toBe('https://lain.bgm.tv/pic/crt/l/00/71/10452_crt_UusO7.jpg?v=2')
        expect(calls.every((c) => c.redirect === 'manual')).toBe(true)
    })

    it('跳转次数超限时停下，返回 502（最多 MAX_REDIRECTS+1 次回源）', async () => {
        // 一直 302 到自己：无限循环
        stubFetch(
            Array.from({ length: 10 }, () => () => redirectResponse('/pic/crt/l/loop.jpg')),
        )

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/loop.jpg')

        expect(res.status).toBe(502)
        // 错误响应只给机器码，不回显任何内部细节
        expect(await res.text()).toContain('too_many_redirects')
        // MAX_REDIRECTS = 3 → 首跳 + 3 次跟随 = 4 次回源，绝不打满 10 次
        expect(calls).toHaveLength(4)
    })

    it('正常图片（无跳转）照旧 200，且不会被缓存成错误', async () => {
        stubFetch([() => imageResponse()])

        const res = await proxy('https://lain.bgm.tv/pic/crt/l/69/75/184752_crt_5f85k.jpg')

        expect(res.status).toBe(200)
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
        expect(res.headers.get('Cache-Control')).toContain('immutable')
        expect(calls).toHaveLength(1)
    })
})

// ---------------------------------------------------------------- 边缘缓存

describe('/api/img 边缘缓存的旧条目', () => {
    const IMG_URL = 'https://lain.bgm.tv/pic/crt/l/00/71/10452_crt_UusO7.jpg'

    it('缓存键带版本号：写进缓存的不是旧格式的键', async () => {
        stubFetch([() => imageResponse()])

        await proxy(IMG_URL)

        expect(cacheStore.store.has(cacheKeyFor(IMG_URL))).toBe(false)
        expect(cacheStore.store.has(cacheKeyFor(IMG_URL, 'v2'))).toBe(true)
    })

    it('旧键里预置的 text/html 条目 → 新代码不返回它，正常回源', async () => {
        // 旧实现的原样透传 + 一年缓存：这条记录会以同源文档身份被返回
        cacheStore.store.set(
            cacheKeyFor(IMG_URL),
            new Response('<!doctype html><script>alert(1)</script>', {
                status: 200,
                headers: { 'Content-Type': 'text/html' },
            }),
        )
        stubFetch([() => imageResponse()])

        const res = await proxy(IMG_URL)

        expect(res.status).toBe(200)
        expect(res.headers.get('Content-Type')).toBe('image/png')
        expect(await res.text()).not.toContain('<script>')
        expect(calls).toHaveLength(1)
        // 旧键根本没被读取，自然也不会被删除
        expect(cacheStore.store.has(cacheKeyFor(IMG_URL))).toBe(true)
    })

    it('新键命中 text/html → 415，不把缓存里的页面当图片返回', async () => {
        cacheStore.store.set(
            cacheKeyFor(IMG_URL, 'v2'),
            new Response('<!doctype html><script>alert(1)</script>', {
                status: 200,
                headers: { 'Content-Type': 'text/html' },
            }),
        )

        const res = await proxy(IMG_URL)

        expect(res.status).toBe(415)
        expect(await res.text()).toContain('unsupported_content_type')
        // 零回源；坏条目被删掉，不会反复命中
        expect(calls).toHaveLength(0)
        expect(cacheStore.store.has(cacheKeyFor(IMG_URL, 'v2'))).toBe(false)
        expect(cacheStore.deleted).toContain(cacheKeyFor(IMG_URL, 'v2'))
    })

    it('新键命中 image/svg+xml → 415', async () => {
        cacheStore.store.set(
            cacheKeyFor(IMG_URL, 'v2'),
            new Response('<svg onload="alert(1)"></svg>', {
                status: 200,
                headers: { 'Content-Type': 'image/svg+xml' },
            }),
        )

        const res = await proxy(IMG_URL)

        expect(res.status).toBe(415)
        expect(calls).toHaveLength(0)
    })

    it('新键命中声明超限的 Content-Length → 413，不泄露缓存体', async () => {
        cacheStore.store.set(
            cacheKeyFor(IMG_URL, 'v2'),
            new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
                status: 200,
                headers: { 'Content-Type': 'image/png', 'Content-Length': String(9 * 1024 * 1024) },
            }),
        )

        const res = await proxy(IMG_URL)

        expect(res.status).toBe(413)
        expect(await res.text()).toContain('upstream_too_large')
        expect(calls).toHaveLength(0)
    })

    it('新键命中合法图片 → 直接返回，零回源，并补上 nosniff', async () => {
        cacheStore.store.set(
            cacheKeyFor(IMG_URL, 'v2'),
            new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
                status: 200,
                headers: { 'Content-Type': 'image/png; charset=binary' },
            }),
        )

        const res = await proxy(IMG_URL)

        expect(res.status).toBe(200)
        expect(res.headers.get('Content-Type')).toBe('image/png')
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
        expect((await res.arrayBuffer()).byteLength).toBe(4)
        expect(calls).toHaveLength(0)
    })
})
