/**
 * Bangumi 图片同源代理
 *
 * `GET /api/img?url=<encodeURIComponent(原始图片地址)>`
 *
 * 为什么需要它：
 * Bangumi 图床域名 `lain.bgm.tv` 在中国大陆会被 DNS 污染 + TLS SNI 阻断，
 * 浏览器直连必然失败。本接口由 Cloudflare 边缘出网回源，浏览器只需要能访问本站。
 *
 * 设计要点：
 * - **域名白名单**：只允许回源 Bangumi 的图片主机，避免本接口沦为任意 URL 的开放代理（SSRF）
 * - **手动跟随重定向**：每一跳都重新过白名单，白名单站点 302 到任意主机时不会出网
 * - **边缘缓存**：图片内容不可变，缓存一年，回源次数接近 0
 * - **不发送 Referer**：Bangumi 图片无防盗链，也避免向第三方泄露本站地址
 * - **强制 https**：避免上游返回 http 造成混合内容
 * - **不返回 CORS 头**：本接口只服务同源页面，同源请求不需要也不应该开放跨域读取
 */

/**
 * 允许回源的**图片主机**（精确匹配）。
 *
 * 早先这里是 `bgm.tv` / `chii.in` 的后缀匹配，等于把 Bangumi 的整站
 * （`api.bgm.tv`、`bgm.tv` 的任意子域）都放进了回源白名单，而本接口只需要图片。
 * Bangumi 的图片全部在 `lain.bgm.tv` 下（历史镜像为 `lain.chii.in`），
 * 因此收紧到这两个主机；新增图床时必须显式加进来。
 */
const ALLOWED_HOSTS = ['lain.bgm.tv', 'lain.chii.in'] as const

/** 单次请求最多跟随的重定向次数（超过即失败，避免长跳转链放大出网次数） */
const MAX_REDIRECTS = 3

/** 需要手动跟随的重定向状态码（GET 请求下 303/307/308 与 301/302 等价） */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** 缓存时长（秒）：图片内容不可变，缓存一年 */
const CACHE_SECONDS = 31_536_000

/** 回源 UA：带站点信息，方便 Bangumi 侧定位流量来源 */
const UPSTREAM_UA = 'AnimeRoleGrid/1.0 (+https://oshigrid.me)'

/**
 * 回源超时（毫秒）。
 * 若上游长时间无响应（网络异常、被黑洞等），必须主动放弃，
 * 否则用户的 <img> 会一直挂着转圈，而不是快速显示为裂图。
 */
const UPSTREAM_TIMEOUT_MS = 20_000

/**
 * 判断主机名是否在允许回源的白名单内。
 * 这是本项目唯一的 SSRF 判定入口：首个请求与每一跳重定向都会调用它。
 */
function isAllowedHost(hostname: string): boolean {
    const host = hostname.toLowerCase()
    return (ALLOWED_HOSTS as readonly string[]).includes(host)
}

/**
 * 校验一个上游地址，合法则返回强制 https 后的 URL，否则返回 null。
 *
 * 除主机白名单外还拒绝两类「看起来像白名单、实际不指向白名单」的地址：
 * - `https://user:pass@lain.bgm.tv/...` —— 凭据会被原样发给上游，也会让日志/缓存键失真
 * - `https://lain.bgm.tv:8443/...` —— 非默认端口可能指向同主机的其它服务
 */
function normalizeUpstreamUrl(candidate: URL): URL | null {
    if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') return null
    if (candidate.username !== '' || candidate.password !== '') return null
    // URL 解析会把 http:80 / https:443 归一成空端口，所以非空端口一定是非默认端口
    if (candidate.port !== '') return null
    if (!isAllowedHost(candidate.hostname)) return null

    // 统一升级到 https，避免上游返回 http 资源造成混合内容
    if (candidate.protocol !== 'https:') candidate.protocol = 'https:'
    return candidate
}

/**
 * 解析并校验目标地址。
 * @returns 合法则返回强制 https 后的 URL，否则返回 null
 */
function parseTarget(raw: string | null): URL | null {
    if (!raw) return null

    let target: URL
    try {
        target = new URL(raw)
    } catch {
        return null
    }

    return normalizeUpstreamUrl(target)
}

/** 回源请求头 */
const UPSTREAM_HEADERS = {
    // 刻意不发送 Referer
    'User-Agent': UPSTREAM_UA,
    Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
} as const

/**
 * 手动跟随重定向后的回源结果。
 *
 * 为什么不用 `redirect: 'follow'`：fetch 的自动跟随会把白名单站点的 3xx 当作许可，
 * 于是 `lain.bgm.tv → https://任意主机/` 就成了一次任意出网（SSRF）。
 * 这里每一跳都重新过 normalizeUpstreamUrl，并限制跳数。
 */
type UpstreamOutcome =
    | { kind: 'response'; response: Response }
    | { kind: 'redirect-blocked' }
    | { kind: 'too-many-redirects' }
    | { kind: 'timeout' }
    | { kind: 'network-error'; detail: string }

/** 回源：手动处理重定向，每一跳都必须在白名单内 */
async function fetchUpstream(
    start: URL,
    signal: AbortSignal,
): Promise<UpstreamOutcome> {
    let current = start

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        let upstream: Response
        try {
            upstream = await fetch(current.toString(), {
                headers: UPSTREAM_HEADERS,
                redirect: 'manual',
                signal,
            })
        } catch (error) {
            const timedOut = error instanceof Error && error.name === 'TimeoutError'
            return timedOut
                ? { kind: 'timeout' }
                : { kind: 'network-error', detail: String(error) }
        }

        if (!REDIRECT_STATUSES.has(upstream.status)) {
            return { kind: 'response', response: upstream }
        }

        const location = upstream.headers.get('Location')
        // 3xx 却没有 Location：没有可跟随的目标，交给上层按失败处理
        if (!location) return { kind: 'redirect-blocked' }

        // 丢弃重定向响应体，避免占用连接
        await upstream.body?.cancel().catch(() => undefined)

        let next: URL
        try {
            next = new URL(location, current)
        } catch {
            return { kind: 'redirect-blocked' }
        }

        const validated = normalizeUpstreamUrl(next)
        if (!validated) return { kind: 'redirect-blocked' }
        current = validated
    }

    return { kind: 'too-many-redirects' }
}

function jsonError(
    status: number,
    error: string,
    extra?: Record<string, unknown>,
): Response {
    return new Response(JSON.stringify({ error, ...extra }), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        },
    })
}

export const onRequestGet: PagesFunction = async (context) => {
    let requestUrl: URL
    try {
        requestUrl = new URL(context.request.url)
    } catch {
        return jsonError(400, 'Malformed request URL')
    }

    const target = parseTarget(requestUrl.searchParams.get('url'))
    if (!target) {
        return jsonError(400, 'Invalid or disallowed "url" parameter')
    }

    // SSRF 防护：目标地址只能来自上面的白名单校验结果。
    // 协议已被强制为 https，主机名必须精确命中 ALLOWED_HOSTS。
    // 这里在发起请求前再确认一次，保证 fetch 的目标永远是已校验的值。
    if (target.protocol !== 'https:' || !isAllowedHost(target.hostname)) {
        return jsonError(400, 'Disallowed upstream target')
    }
    const upstreamUrl = target.toString()

    const cache = caches.default
    // 用独立的内部域名做缓存键，与本站其它缓存隔离
    const cacheKey = new Request(
        `https://img-cache.internal/${encodeURIComponent(upstreamUrl)}`,
        { method: 'GET' },
    )

    const cached = await cache.match(cacheKey)
    if (cached) return cached

    // 整条重定向链共用同一个超时预算：跳数再多也不会把总耗时拖到 N 倍
    const outcome = await fetchUpstream(target, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS))
    switch (outcome.kind) {
        case 'timeout':
            return jsonError(504, 'Upstream timed out')
        case 'network-error':
            return jsonError(502, 'Upstream fetch failed', { detail: outcome.detail })
        case 'redirect-blocked':
            // 不回显被拒的目标地址：它是请求方自己给的，回显只会让错误响应变成探测工具
            return jsonError(502, 'Upstream redirect target is not allowed')
        case 'too-many-redirects':
            return jsonError(502, 'Too many upstream redirects')
    }

    const upstream = outcome.response
    if (!upstream.ok) {
        return jsonError(502, 'Upstream returned an error', {
            upstreamStatus: upstream.status,
        })
    }

    const headers = new Headers()
    headers.set('Content-Type', upstream.headers.get('Content-Type') || 'image/jpeg')

    const contentLength = upstream.headers.get('Content-Length')
    if (contentLength) headers.set('Content-Length', contentLength)

    headers.set('Cache-Control', `public, max-age=${CACHE_SECONDS}, immutable`)
    headers.set('X-Content-Type-Options', 'nosniff')
    headers.set('X-Image-Proxy', 'anime-role-grid')

    const response = new Response(upstream.body, { status: 200, headers })

    // 写入边缘缓存；失败也不影响本次响应
    const forCache = response.clone()
    context.waitUntil(cache.put(cacheKey, forCache).catch(() => undefined))

    return response
}
