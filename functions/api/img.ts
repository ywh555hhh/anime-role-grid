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
 * - **只回图片**：Content-Type 必须命中图片白名单，否则 415（避免同源 HTML 文档注入）
 * - **体积上限**：声明或实际超过 8 MiB 的响应被拒/截断
 * - **边缘缓存**：图片内容不可变，缓存一年，回源次数接近 0；
 *   缓存键带版本号，命中后重做 content-type / 体积检查（旧条目不得绕过检查）
 * - **不发送 Referer**：Bangumi 图片无防盗链，也避免向第三方泄露本站地址
 * - **强制 https**：避免上游返回 http 造成混合内容
 * - **不返回 CORS 头**：本接口只服务同源页面，同源请求不需要也不应该开放跨域读取
 */
import { apiError, serverError } from '../_lib/api-error';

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
 * 允许透传给浏览器的图片类型（精确匹配，参数已在 normalizeImageType 里剥掉）。
 *
 * 为什么要有这份白名单：本接口与站点**同源**。若把上游的 `Content-Type`
 * 原样透传，`text/html` 就会让「导航到 /api/img?url=...」变成一次同源文档渲染，
 * 上游（或上游被投毒的响应）因此获得在本站执行脚本的入口。
 * `nosniff` 只是浏览器侧的兜底，服务端必须先把非图片拒掉。
 */
const ALLOWED_IMAGE_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'image/avif',
])

/** 常见但非标准的图片类型写法，归一后再过白名单 */
const CONTENT_TYPE_ALIASES: Record<string, string> = {
    'image/jpg': 'image/jpeg',
    'image/pjpeg': 'image/jpeg',
    'image/x-png': 'image/png',
}

/**
 * 单张图片体积上限（8 MiB）。
 * Bangumi 的封面/角色图通常只有几百 KB，8 MiB 足够宽松，
 * 同时挡住「用超大响应拖垮边缘节点 / 打爆缓存」的玩法。
 */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024

/**
 * 边缘缓存键的版本号。
 *
 * 为什么必须带版本：升级前的缓存键就是 `img-cache.internal/<encodeURIComponent(url)>`，
 * 而旧实现把上游 `Content-Type` 原样透传、还缓存一年 —— 里面可能躺着
 * `text/html` / `image/svg+xml` 条目。键不变的话，这轮加的 content-type 检查
 * 对老条目完全无效（命中就 `return cached`，等于给同源文档开了一条绕过路）。
 * 换版本 = 新代码根本不会读到旧条目，旧条目自然过期淘汰。
 * 与 `shared/stats-publish.ts` 的 `STATS_SNAPSHOT_VERSION` 同一思路：
 * 「缓存里存的东西的语义变了」就升版本。
 */
const IMG_CACHE_VERSION = 'v2'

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
    | { kind: 'network-error'; error: unknown }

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
                : { kind: 'network-error', error }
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

/**
 * 把上游 `Content-Type` 归一成白名单内的图片类型；不是图片则返回 null。
 *
 * `image/png; charset=binary` → `image/png`；`image/jpg` → `image/jpeg`。
 * 缺失、空值、非图片类型一律返回 null（调用方回 415）。
 */
function normalizeImageType(raw: string | null): string | null {
    if (!raw) return null

    const [essence] = raw.split(';', 1)
    const type = (essence ?? '').trim().toLowerCase()
    const normalized = CONTENT_TYPE_ALIASES[type] ?? type

    return ALLOWED_IMAGE_TYPES.has(normalized) ? normalized : null
}

/**
 * 解析 `Content-Length`：缺失或非法返回 null（无法预检，交给流式上限兜底）。
 */
function parseContentLength(raw: string | null): number | null {
    if (!raw) return null

    const value = Number(raw)
    return Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * 给响应体套一个字节上限。
 *
 * 只看 `Content-Length` 不够：它可以缺失，也可以撒谎（分块传输）。
 * 真正可靠的防线是边转发边计数，超限就中断流——宁可让用户看到裂图，
 * 也不要把任意大小的响应搬进边缘节点和缓存。
 */
function capBody(
    body: ReadableStream<Uint8Array>,
    limit: number,
): ReadableStream<Uint8Array> {
    let received = 0

    return body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                received += chunk.byteLength
                if (received > limit) {
                    controller.error(new Error('Upstream image exceeds size limit'))
                    return
                }
                controller.enqueue(chunk)
            },
        }),
    )
}



/**
 * 命中缓存后的复检结果：要么返回可用的响应，要么是拒绝响应。
 */
type CacheVerdict =
    | { ok: true; response: Response }
    | { ok: false; rejection: Response }

/**
 * 命中边缘缓存后重新做一遍内容检查。
 *
 * 为什么不直接 `return cached`：缓存是持久的，头部可以来自旧版本或被投毒的写入。
 * 缓存命中也必须与回源路径同一套规则 —— 非图片类型 415（绝不以同源文档身份返回），
 * 声明超限 413。合法条目也用固定头部重建，确保 `nosniff` 一定在、
 * `Content-Type` 一定是归一后的图片类型。
 */
function inspectCachedImage(cached: Response): CacheVerdict {
    const contentType = normalizeImageType(cached.headers.get('Content-Type'))
    if (!contentType) {
        return { ok: false, rejection: apiError(415, 'unsupported_content_type') }
    }

    const declaredLength = parseContentLength(cached.headers.get('Content-Length'))
    if (declaredLength !== null && declaredLength > MAX_IMAGE_BYTES) {
        return { ok: false, rejection: apiError(413, 'upstream_too_large') }
    }

    if (!cached.body) {
        return { ok: false, rejection: apiError(502, 'upstream_empty_body') }
    }

    const headers = new Headers()
    headers.set('Content-Type', contentType)
    if (declaredLength !== null) headers.set('Content-Length', String(declaredLength))
    headers.set('Cache-Control', `public, max-age=${CACHE_SECONDS}, immutable`)
    headers.set('X-Content-Type-Options', 'nosniff')
    headers.set('X-Image-Proxy', 'anime-role-grid')

    return { ok: true, response: new Response(cached.body, { status: 200, headers }) }
}

export const onRequestGet: PagesFunction = async (context) => {
    let requestUrl: URL
    try {
        requestUrl = new URL(context.request.url)
    } catch {
        return apiError(400, 'bad_request_url')
    }

    const target = parseTarget(requestUrl.searchParams.get('url'))
    if (!target) {
        return apiError(400, 'invalid_url')
    }

    // SSRF 防护：目标地址只能来自上面的白名单校验结果。
    // 协议已被强制为 https，主机名必须精确命中 ALLOWED_HOSTS。
    // 这里在发起请求前再确认一次，保证 fetch 的目标永远是已校验的值。
    if (target.protocol !== 'https:' || !isAllowedHost(target.hostname)) {
        return apiError(400, 'disallowed_target')
    }
    const upstreamUrl = target.toString()

    const cache = caches.default
    // 用独立的内部域名做缓存键，与本站其它缓存隔离。
    // 键里带版本：旧版本写入的 `text/html` 条目不会被新代码读到。
    const cacheKey = new Request(
        `https://img-cache.internal/${IMG_CACHE_VERSION}/${encodeURIComponent(upstreamUrl)}`,
        { method: 'GET' },
    )

    const cached = await cache.match(cacheKey)
    if (cached) {
        const verdict = inspectCachedImage(cached)
        if (verdict.ok) return verdict.response
        // 坏条目不再以本站文档身份返回；顺手删掉，避免反复命中。
        context.waitUntil(cache.delete(cacheKey).catch(() => undefined))
        return verdict.rejection
    }

    // 整条重定向链共用同一个超时预算：跳数再多也不会把总耗时拖到 N 倍
    const outcome = await fetchUpstream(target, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS))
    switch (outcome.kind) {
        case 'timeout':
            return apiError(504, 'upstream_timeout')
        case 'network-error':
            return serverError('api/img', outcome.error, 502, 'upstream_fetch_failed')
        case 'redirect-blocked':
            // 不回显被拒的目标地址：它是请求方自己给的，回显只会让错误响应变成探测工具
            return apiError(502, 'upstream_redirect_blocked')
        case 'too-many-redirects':
            return apiError(502, 'too_many_redirects')
    }

    const upstream = outcome.response
    if (!upstream.ok) {
        return apiError(502, 'upstream_error')
    }

    // 只放行真正的图片：同源代理不能把上游 HTML/SVG 变成「本站文档」。
    const contentType = normalizeImageType(upstream.headers.get('Content-Type'))
    if (!contentType) {
        // 丢掉响应体，别把文档留在连接里
        await upstream.body?.cancel().catch(() => undefined)
        return apiError(415, 'unsupported_content_type')
    }

    // 体积预检：声明就超限的直接拒，连读都不读
    const declaredLength = parseContentLength(upstream.headers.get('Content-Length'))
    if (declaredLength !== null && declaredLength > MAX_IMAGE_BYTES) {
        await upstream.body?.cancel().catch(() => undefined)
        return apiError(413, 'upstream_too_large')
    }

    if (!upstream.body) {
        return apiError(502, 'upstream_empty_body')
    }

    const headers = new Headers()
    headers.set('Content-Type', contentType)
    if (declaredLength !== null) headers.set('Content-Length', String(declaredLength))

    headers.set('Cache-Control', `public, max-age=${CACHE_SECONDS}, immutable`)
    headers.set('X-Content-Type-Options', 'nosniff')
    headers.set('X-Image-Proxy', 'anime-role-grid')

    const response = new Response(capBody(upstream.body, MAX_IMAGE_BYTES), {
        status: 200,
        headers,
    })

    // 写入边缘缓存；失败也不影响本次响应
    const forCache = response.clone()
    context.waitUntil(cache.put(cacheKey, forCache).catch(() => undefined))

    return response
}
