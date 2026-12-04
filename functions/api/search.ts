/**
 * `/api/search` —— Bangumi 搜索代理（服务端持有 token）
 *
 * 这个接口是匿名可用的，背后是我们自己的 Bangumi token，因此有四件事必须做对：
 *   1. **限流**：按 IP + 本 isolate 全局每分钟配额惰性限流（429），
 *      防止有人拿它当免费搜索 API 耗尽 token 配额。
 *   2. **字段白名单**：请求体只保留已定义的字段（keyword/filter/sort/limit/offset/searchMode），
 *      其余一律丢弃。旧实现把 `{ ...body }` 原样放进上游请求和缓存键，
 *      攻击者随便加字段就能制造无限个不同的缓存键与上游请求。
 *   3. **规范化缓存键**：缓存键只用归一化后的字段白名单 +
 *      固定的 URL（丢掉请求自身的 query string），同样的搜索永远命中同一个条目。
 *   4. **请求体上限**：在解析之前按字节读（8 KiB，超限 413）。
 *      旧实现是裸 `await request.json()`，且限流在解析之后、缓存 miss 才触发，
 *      对已缓存的关键词反复发超大 body 既不耗 token 也不受限流，内存由客户端决定。
 *
 * 注意：限流计数在 isolate 内存里，跨 colo/跨 isolate 不共享，是**近似**限流。
 * 对「别把 token 打光」这个目标足够（真正的硬配额由 Bangumi 侧兜底），
 * 又不至于为每次搜索多读写一次 D1。
 */

import { readBodyWithLimit } from '../_lib/request-body'

// ---------------------------------------------------------------- 字段白名单

/**
 * 请求体上限。白名单字段全填满也只有 keyword(100) + filter 数组，几 KiB 绰绰有余。
 * 之前是裸 `await request.json()`：body 多大就解析多大，缓存命中的关键词还能反复发，
 * 既不耗 token 也不受限流，单请求就能把 isolate 内存打满。
 */
const MAX_BODY_BYTES = 8 * 1024

/** keyword 长度上限：Bangumi 搜索没有长关键词的用例，超过就是异常输入 */
const MAX_KEYWORD_LENGTH = 100

/** offset 上限：20 条/页 × 50 页，再往后翻也没有意义，只会白烧配额 */
const MAX_OFFSET = 1000

/** 每页条数上限：Bangumi v0 搜索实测最多返回 20 条 */
const MAX_LIMIT = 20

/** filter 里数组字段的长度上限（type/tag/air_date/rating/rank/career） */
const MAX_FILTER_VALUES = 8

/** filter 里单个字符串的长度上限 */
const MAX_FILTER_VALUE_LENGTH = 40

const VALID_SEARCH_MODES = new Set(['character', 'subject', 'person'])

/** Bangumi v0 search/subjects 支持的排序值（其余值按非法字段丢弃） */
const VALID_SORTS = new Set(['match', 'heat', 'rank', 'score'])

/** subject.type：1=书籍 2=动画 3=音乐 4=游戏 6=三次元 */
const VALID_SUBJECT_TYPES = new Set([1, 2, 3, 4, 6])

// ---------------------------------------------------------------- 限流

/**
 * 限流参数。导出是为了让回归测试直接引用同一组数字，
 * 避免测试里再抄一份、改了实现却测不出来。
 */
export const SEARCH_RATE_LIMIT = {
    /** 单个 IP 每分钟最多触发多少次**回源**（缓存命中不计数） */
    perIpPerMinute: 30,
    /** 本 isolate 每分钟最多回源多少次（保护 token 的最后一道闸） */
    perIsolatePerMinute: 300,
    /** 窗口长度 */
    windowMs: 60_000,
    /** 每 IP 计数表的软上限，超过就顺手清理过期条目 */
    maxTrackedIps: 5_000,
} as const

interface RateWindow {
    count: number
    resetAt: number
}

const perIpWindows = new Map<string, RateWindow>()
let globalWindow: RateWindow = { count: 0, resetAt: 0 }

/** 惰性清理：只在表变大时扫一遍，避免每个请求都做全表遍历 */
function pruneExpired(now: number): void {
    if (perIpWindows.size <= SEARCH_RATE_LIMIT.maxTrackedIps) return
    for (const [ip, window] of perIpWindows) {
        if (window.resetAt <= now) perIpWindows.delete(ip)
    }
}

/**
 * 取一个配额。先检查后自增，被拒的请求不消耗配额。
 * 缓存命中不会调用它 —— 命中不花 token，没必要为它限流。
 */
function takeRateLimit(ip: string, now: number): boolean {
    const { perIpPerMinute, perIsolatePerMinute, windowMs } = SEARCH_RATE_LIMIT

    const ipWindow = perIpWindows.get(ip)
    if (ipWindow && ipWindow.resetAt > now && ipWindow.count >= perIpPerMinute) return false
    if (globalWindow.resetAt > now && globalWindow.count >= perIsolatePerMinute) return false

    if (!ipWindow || ipWindow.resetAt <= now) {
        perIpWindows.set(ip, { count: 1, resetAt: now + windowMs })
    } else {
        ipWindow.count++
    }

    if (globalWindow.resetAt <= now) {
        globalWindow = { count: 1, resetAt: now + windowMs }
    } else {
        globalWindow.count++
    }

    pruneExpired(now)
    return true
}

// ---------------------------------------------------------------- 归一化

interface NormalizedSearch {
    searchMode: 'character' | 'subject' | 'person'
    keyword: string
    offset: number | null
    limit: number | null
    filter: Record<string, unknown> | null
    sort: string | null
}

type ParseResult = { ok: true; value: NormalizedSearch } | { ok: false; error: string }

/** 非负整数；接受 JSON 数字或数字字符串，其它一律视为非法 */
function toBoundedInt(value: unknown, min: number, max: number): number | null {
    const n = typeof value === 'number' ? value : Number(value)
    if (!Number.isInteger(n) || n < min || n > max) return null
    return n
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * filter 的已知字段。
 * `type` 是 subject 类型枚举；其余是 Bangumi 的区间/字符串数组语法
 * （如 air_date: ['>=2020-01-01']、rank: ['>0','<=500']）。
 */
function normalizeFilter(raw: unknown): Record<string, unknown> | null {
    if (!isPlainObject(raw)) return null
    const out: Record<string, unknown> = {}

    if (Array.isArray(raw.type)) {
        const types: number[] = []
        for (const value of raw.type.slice(0, MAX_FILTER_VALUES)) {
            const type = toBoundedInt(value, 1, 6)
            if (type !== null && VALID_SUBJECT_TYPES.has(type) && !types.includes(type)) {
                types.push(type)
            }
        }
        if (types.length > 0) out.type = types
    }

    for (const key of ['tag', 'air_date', 'rating', 'rank', 'career'] as const) {
        const value = raw[key]
        if (!Array.isArray(value)) continue
        const values = value
            .slice(0, MAX_FILTER_VALUES)
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim().slice(0, MAX_FILTER_VALUE_LENGTH))
            .filter((v) => v.length > 0)
        if (values.length > 0) out[key] = values
    }

    if (typeof raw.nsfw === 'boolean') out.nsfw = raw.nsfw

    return Object.keys(out).length > 0 ? out : null
}

function parseSearchRequest(body: unknown): ParseResult {
    if (!isPlainObject(body)) return { ok: false, error: 'Body must be a JSON object' }

    if (typeof body.keyword !== 'string') return { ok: false, error: 'keyword is required' }
    const keyword = body.keyword.trim()
    if (keyword.length === 0) return { ok: false, error: 'keyword is required' }
    if (keyword.length > MAX_KEYWORD_LENGTH) return { ok: false, error: 'keyword is too long' }

    // 没有 searchMode 的旧客户端默认走角色搜索（与旧实现的默认 endpoint 一致）
    let searchMode: NormalizedSearch['searchMode'] = 'character'
    if (body.searchMode !== undefined) {
        if (typeof body.searchMode !== 'string' || !VALID_SEARCH_MODES.has(body.searchMode)) {
            return { ok: false, error: 'Invalid searchMode' }
        }
        searchMode = body.searchMode as NormalizedSearch['searchMode']
    }

    let offset: number | null = null
    if (body.offset !== undefined) {
        offset = toBoundedInt(body.offset, 0, MAX_OFFSET)
        if (offset === null) return { ok: false, error: 'offset out of range' }
    }

    let limit: number | null = null
    if (body.limit !== undefined) {
        limit = toBoundedInt(body.limit, 1, MAX_LIMIT)
        if (limit === null) return { ok: false, error: 'limit out of range' }
    }

    let sort: string | null = null
    if (typeof body.sort === 'string' && VALID_SORTS.has(body.sort)) sort = body.sort

    return {
        ok: true,
        value: {
            searchMode,
            keyword,
            offset,
            limit,
            filter: normalizeFilter(body.filter),
            sort,
        },
    }
}

// ---------------------------------------------------------------- CORS

/**
 * 是否为本项目自家的来源。
 *
 * 所有第一方调用本来都是**同源**的（主站 / Pages 预览部署 / 本地开发），
 * 同源请求根本不需要 CORS 头；只有跨域的第三方才需要。
 */
function isOwnOrigin(origin: string): boolean {
    try {
        const { hostname, protocol } = new URL(origin)
        if (protocol !== 'https:' && protocol !== 'http:') return false
        return (
            hostname === 'oshigrid.me' ||
            hostname.endsWith('.oshigrid.me') ||
            hostname.endsWith('.anime-role-grid.pages.dev') ||
            // 本地开发：vite dev / wrangler pages dev
            hostname === 'localhost' ||
            hostname === '127.0.0.1'
        )
    } catch {
        return false
    }
}

/**
 * 按**当前请求**现算 CORS 头，不跟着缓存走。
 *
 * 为什么不用 `Access-Control-Allow-Origin: *`：
 *   本接口背后是我们自己的 Bangumi token，通配符等于让任何网站都能白用一个
 *   带鉴权的代理、消耗我们的配额。（常听到的理由「允许带凭据的跨域请求」
 *   在这里其实不成立 —— 按 CORS 规范 `*` 本来就不能与凭据共存；
 *   真正的风险是 token 被白用。）
 *   因此只对自家来源回显 Origin，其余一律不发 CORS 头。
 */
function withCors(response: Response, request: Request): Response {
    const origin = request.headers.get('Origin')
    if (!origin || !isOwnOrigin(origin)) return response

    const out = new Response(response.body, {
        status: response.status,
        headers: new Headers(response.headers),
    })
    out.headers.set('Access-Control-Allow-Origin', origin)
    // 同一 URL 对不同 Origin 的响应不同，必须声明 Vary
    out.headers.set('Vary', 'Origin')
    return out
}

function jsonError(status: number, error: string, extraHeaders: Record<string, string> = {}): Response {
    return new Response(JSON.stringify({ error }), {
        status,
        headers: { 'Content-Type': 'application/json', ...extraHeaders },
    })
}

// ---------------------------------------------------------------- 入口

export const onRequestPost = async (context: any) => {
    const { request, env } = context

    try {
        // 1. Parse & normalize（只保留白名单字段）
        //    先按字节上限读，超限在解析之前就拒掉 —— 否则 body 大小由客户端说了算。
        const bodyResult = await readBodyWithLimit(request, MAX_BODY_BYTES)
        if (!bodyResult.ok) {
            return bodyResult.reason === 'too-large'
                ? jsonError(413, 'Payload too large', { 'Cache-Control': 'no-store' })
                : jsonError(400, 'Unreadable request body')
        }

        let body: unknown
        try {
            body = JSON.parse(bodyResult.text)
        } catch {
            return jsonError(400, 'Invalid JSON payload')
        }

        const parsed = parseSearchRequest(body)
        if (!parsed.ok) return jsonError(400, parsed.error)

        const { searchMode, keyword, offset, limit, filter, sort } = parsed.value

        // 2. Determine Endpoint（主机来自字面量，客户端只能影响已校验的参数）
        let targetUrl = 'https://api.bgm.tv/v0/search/characters'
        if (searchMode === 'subject') targetUrl = 'https://api.bgm.tv/v0/search/subjects'
        else if (searchMode === 'person') targetUrl = 'https://api.bgm.tv/v0/search/persons'

        // Bangumi v0 的搜索**不读 body 里的 limit/offset**，只认 URL 查询参数。
        const upstream = new URL(targetUrl)
        if (limit !== null) upstream.searchParams.set('limit', String(limit))
        if (offset !== null) upstream.searchParams.set('offset', String(offset))

        // 3. 缓存键：只用归一化后的白名单字段，并丢掉请求自身的 query string。
        //    旧实现用 `new URL(request.url)` 当底 + `JSON.stringify(剩余字段)`，
        //    于是 `?x=1`、请求体里多加一个字段都能造出新的缓存键 → 无限 cache miss。
        const cacheUrl = new URL(request.url)
        cacheUrl.search = ''
        cacheUrl.searchParams.set('cache_key', JSON.stringify(parsed.value))

        // Critical Fix: Cache API only accepts GET requests. We synthesize a GET request as the key.
        const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' })
        const cache = caches.default

        let response = await cache.match(cacheKey)

        if (!response) {
            // 只有真正回源才消耗 token，所以限流也放在这里：缓存命中不限流。
            const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0'
            if (!takeRateLimit(ip, Date.now())) {
                // 与 /api/save 同一条隐私规则：日志不写明文 IP（会和 D1 里同一时间窗的
                // user_hash 重新关联），只留限流事件 + requestId。
                const requestId = crypto.randomUUID()
                console.warn(`[Search] rate limited requestId=${requestId}`)
                return jsonError(429, 'Too Many Requests', {
                    'Retry-After': String(Math.ceil(SEARCH_RATE_LIMIT.windowMs / 1000)),
                    'Cache-Control': 'no-store',
                })
            }

            console.log('[Search] Cache miss, fetching from Bangumi...')

            // Get Token
            const token = env.BANGUMI_TOKEN
            if (!token) throw new Error('Server Config Error: Missing Bangumi Token')

            // 上游请求体同样只由归一化字段拼出，客户端多塞的字段不会转发。
            const upstreamPayload: Record<string, unknown> = { keyword }
            if (filter) upstreamPayload.filter = filter
            if (sort) upstreamPayload.sort = sort

            const bgmRes = await fetch(upstream.toString(), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`,
                    'User-Agent': 'AnimeGrid/1.0 (https://github.com/ywh555hhh/anime-role-grid)',
                },
                body: JSON.stringify(upstreamPayload),
            })

            // 4. Handle External API Errors (Risk C)
            if (!bgmRes.ok) {
                // Return generic 502/500, do NOT leak upstream body
                console.error(`[Bangumi Error] ${bgmRes.status} ${bgmRes.statusText}`)
                return jsonError(502, 'Upstream Service Unavailable')
            }

            // 5. Wrap response and Cache it
            const data = await bgmRes.json()

            // 注意：缓存里存的是**不含 CORS 头**的版本。
            // 否则第一个调用方的 Origin 会被缓存下来、回给后来的其他人。
            response = new Response(JSON.stringify(data), {
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'public, max-age=3600', // Cache for 1 hour
                },
            })

            // Put into cache (must use await waitUntill in Workers, but here we just await)
            await cache.put(cacheKey, response.clone())
        } else {
            console.log('[Search] Cache hit!')
        }

        // CORS 头按当前请求现算（同源调用拿不到也不影响）
        return withCors(response, request)
    } catch (err: any) {
        // Global Error Masking (Risk C)
        console.error('[Internal Proxy Error]', err)
        return jsonError(500, 'Internal Server Error')
    }
}
