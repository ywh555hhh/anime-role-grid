// @vitest-environment node
/**
 * `/api/search` 字段白名单、缓存键规范化与限流（token 耗尽回归测试）
 *
 * 背景：这个接口匿名可用、背后是我们的 Bangumi token。旧实现把请求体
 * `{ ...body }` 原样转发给上游，又把剩余字段和请求自身的 query string 一起放进缓存键，
 * 于是攻击者随便加字段/加 query，就能制造无限个 cache miss，每个都打一次上游、烧一次 token。
 *
 * 这个文件守住：
 *   1. 未定义字段既不进上游请求体，也不进缓存键；同义请求命中同一缓存条目
 *   2. 请求 URL 上的垃圾 query 不影响缓存键
 *   3. 超过每 IP 每分钟配额 → 429，且不再回源
 *   4. 超过 isolate 全局每分钟配额 → 429（换 IP 也挡得住）
 *   5. keyword 超长 / offset / limit 越界 → 400，一次上游请求都不发
 *
 * 每次用例用 `vi.resetModules()` 重新加载模块，拿到全新的限流计数（模块级 Map）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { onRequestPost as SearchHandler } from '../functions/api/search'

// ---------------------------------------------------------------- 桩

interface FetchCall {
    url: string
    method: string
    body: string
    authorization: string | null
}

let fetchCalls: FetchCall[]
let originalFetch: typeof globalThis.fetch

function okUpstream(): Response {
    return new Response(JSON.stringify({ data: [], total: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
    })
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

let cache: FakeCache

function installGlobals(): void {
    cache = new FakeCache()
    ;(globalThis as unknown as { caches: unknown }).caches = { default: cache }

    fetchCalls = []
    originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        fetchCalls.push({
            url: String(input),
            method: init?.method ?? 'GET',
            body: typeof init?.body === 'string' ? init.body : '',
            authorization:
                init?.headers instanceof Headers
                    ? init.headers.get('Authorization')
                    : ((init?.headers as Record<string, string> | undefined)?.Authorization ?? null),
        })
        return okUpstream()
    }) as typeof globalThis.fetch
}

/**
 * 加载一个全新的模块实例（限流计数清零）。
 * 不用静态 import —— 那样模块级的 Map 会在用例之间共享。
 */
async function loadHandler(): Promise<typeof SearchHandler> {
    vi.resetModules()
    const mod = await import('../functions/api/search')
    return mod.onRequestPost
}

function makeRequest(
    body: unknown,
    options: { ip?: string; path?: string; origin?: string } = {},
): Request {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (options.ip) headers['CF-Connecting-IP'] = options.ip
    if (options.origin) headers['Origin'] = options.origin
    return new Request(`https://oshigrid.me/api/search${options.path ?? ''}`, {
        method: 'POST',
        headers,
        body: typeof body === 'string' ? body : JSON.stringify(body),
    })
}

function makeContext(request: Request): unknown {
    return {
        request,
        env: { BANGUMI_TOKEN: 'test-token' },
    }
}

/** 从缓存键里解出 `cache_key` 字段 */
function cachedKeyObject(): Record<string, unknown> {
    const key = [...cache.store.keys()][0]
    if (!key) throw new Error('cache is empty')
    const raw = new URL(key).searchParams.get('cache_key')
    if (!raw) throw new Error(`cache key has no cache_key param: ${key}`)
    return JSON.parse(raw) as Record<string, unknown>
}

beforeEach(() => {
    installGlobals()
})

// ---------------------------------------------------------------- 用例

describe('/api/search 字段白名单与缓存键', () => {
    it('未定义字段不进缓存键，也不转发给上游', async () => {
        const handler = await loadHandler()

        const res = await handler(
            makeContext(
                makeRequest({
                    keyword: 'saber',
                    searchMode: 'character',
                    // 攻击者塞的垃圾字段
                    junk: 'A',
                    nested: { a: 1 },
                    filter: { type: [1], junk: 'B' },
                }),
            ) as never,
        )
        expect(res.status).toBe(200)
        expect(fetchCalls).toHaveLength(1)

        // 上游请求体只含白名单字段
        const upstream = JSON.parse(fetchCalls[0].body) as Record<string, unknown>
        expect(Object.keys(upstream).sort()).toEqual(['filter', 'keyword'])
        expect(upstream.keyword).toBe('saber')
        expect(upstream.filter).toEqual({ type: [1] })

        // 缓存键里同样没有垃圾字段
        const keyObject = cachedKeyObject()
        expect(keyObject).not.toHaveProperty('junk')
        expect(keyObject).not.toHaveProperty('nested')
    })

    it('垃圾 query 参数不产生新缓存条目：第二次请求 HIT，不再回源', async () => {
        const handler = await loadHandler()
        const body = { keyword: 'saber', searchMode: 'character' }

        let res = await handler(makeContext(makeRequest(body, { path: '?x=1' })) as never)
        expect(res.status).toBe(200)
        res = await handler(makeContext(makeRequest(body, { path: '?x=2' })) as never)

        expect(res.status).toBe(200)
        expect(cache.store.size).toBe(1)
        expect(fetchCalls).toHaveLength(1)
    })

    it('非法排序值与非法 filter 值被丢弃，而不是进缓存键', async () => {
        const handler = await loadHandler()

        const res = await handler(
            makeContext(
                makeRequest({
                    keyword: '  saber  ',
                    searchMode: 'subject',
                    sort: 'bogus',
                    filter: { type: [999, 2, 'x', 2], air_date: ['>=2020-01-01'] },
                }),
            ) as never,
        )
        expect(res.status).toBe(200)

        const keyObject = cachedKeyObject()
        expect(keyObject.keyword).toBe('saber')
        expect(keyObject.sort).toBeNull()
        expect(keyObject.filter).toEqual({ type: [2], air_date: ['>=2020-01-01'] })

        const upstream = JSON.parse(fetchCalls[0].body) as Record<string, unknown>
        expect(upstream.sort).toBeUndefined()
    })
})

describe('/api/search 限流', () => {
    it('同一 IP 超过每分钟配额 → 429，且不再回源', async () => {
        const handler = await loadHandler()
        const { SEARCH_RATE_LIMIT } = await import('../functions/api/search')

        for (let i = 0; i < SEARCH_RATE_LIMIT.perIpPerMinute; i++) {
            const res = await handler(
                makeContext(makeRequest({ keyword: `k${i}` }, { ip: '203.0.113.7' })) as never,
            )
            expect(res.status).toBe(200)
        }
        expect(fetchCalls).toHaveLength(SEARCH_RATE_LIMIT.perIpPerMinute)

        const res = await handler(
            makeContext(makeRequest({ keyword: 'over' }, { ip: '203.0.113.7' })) as never,
        )
        expect(res.status).toBe(429)
        expect(res.headers.get('Retry-After')).toBeTruthy()
        expect(fetchCalls).toHaveLength(SEARCH_RATE_LIMIT.perIpPerMinute)
    })

    it('缓存命中不消耗配额：同一关键词反复请求仍是 200', async () => {
        const handler = await loadHandler()
        const { SEARCH_RATE_LIMIT } = await import('../functions/api/search')

        const total = SEARCH_RATE_LIMIT.perIpPerMinute + 10
        for (let i = 0; i < total; i++) {
            const res = await handler(
                makeContext(makeRequest({ keyword: 'same' }, { ip: '203.0.113.8' })) as never,
            )
            expect(res.status).toBe(200)
        }
        // 只回源一次
        expect(fetchCalls).toHaveLength(1)
    })

    it('全局每分钟配额：换 IP 也挡得住', async () => {
        const handler = await loadHandler()
        const { SEARCH_RATE_LIMIT } = await import('../functions/api/search')

        for (let i = 0; i < SEARCH_RATE_LIMIT.perIsolatePerMinute; i++) {
            const res = await handler(
                makeContext(makeRequest({ keyword: `g${i}` }, { ip: `198.51.100.${i % 200}` })) as never,
            )
            expect(res.status).toBe(200)
        }

        const res = await handler(
            makeContext(makeRequest({ keyword: 'over-global' }, { ip: '192.0.2.250' })) as never,
        )
        expect(res.status).toBe(429)
        expect(fetchCalls).toHaveLength(SEARCH_RATE_LIMIT.perIsolatePerMinute)
    })
})

describe('/api/search 输入边界', () => {
    const badBodies: Array<[string, unknown]> = [
        ['keyword 缺失', { searchMode: 'character' }],
        ['keyword 为空', { keyword: '   ', searchMode: 'character' }],
        ['keyword 超长', { keyword: 'x'.repeat(101), searchMode: 'character' }],
        ['offset 超上限', { keyword: 'ok', offset: 1001 }],
        ['limit 超上限', { keyword: 'ok', limit: 21 }],
        ['limit 为 0', { keyword: 'ok', limit: 0 }],
        ['searchMode 非法', { keyword: 'ok', searchMode: 'everything' }],
    ]

    it.each(badBodies)('%s → 400 且不回源', async (_name, body) => {
        const handler = await loadHandler()
        const res = await handler(makeContext(makeRequest(body)) as never)
        expect(res.status).toBe(400)
        expect(fetchCalls).toHaveLength(0)
    })

    it('非 JSON 请求体 → 400', async () => {
        const handler = await loadHandler()
        const res = await handler(makeContext(makeRequest('not json')) as never)
        expect(res.status).toBe(400)
        expect(fetchCalls).toHaveLength(0)
    })
})
