import {
    STATS_CONTRIBUTOR_PREDICATE,
    STATS_HASH_VERSION_PREDICATE,
    STATS_SNAPSHOT_VERSION,
    STATS_SNAPSHOT_UPSERT_SQL,
    buildTemplateStatsSql,
    decodeStatsSnapshot,
    encodeStatsSnapshot,
    isSuppressedStats,
    shouldSuppressStats,
    suppressedStats,
    type StatsPublication,
} from '../../../shared/stats-publish'

/**
 * 统计结果的“新鲜”阈值（秒）。
 *
 * 为什么是 26 小时而不是 6 小时：
 *   统计快照由 workers/snapshot-refresh 每 **24 小时**（UTC 00:15）批量重算一次。
 *   如果这里的 TTL 小于 cron 周期（比如 6 小时），那么每天 cron 之间的那些小时里，
 *   快照会被判定为「过期」而触发按需重算 —— 明明数据下一秒就会被 cron 刷新，
 *   却先花掉一次查询。TTL 必须**大于** cron 周期，否则这套预计算设计就白做了。
 *   取 26 小时 = 24 小时 cron 周期 + 2 小时余量。
 *
 * 新鲜度代价：用户新投的一票最多可能 26 小时才出现在榜单上。可以接受：
 *   站点每天只新增约 188 条 item（共 79 万条），榜单排名变化极慢。
 *
 * 兜底：若某个模板不在快照里（新建的、或排名在预计算范围之外），
 *   这里会按需重算。这个查询在加上 idx_items_save_id 后已变为
 *   「SEARCH s USING INDEX idx_saves_template」+「SEARCH i USING INDEX idx_items_save_id」，
 *   读取量与该模板的 item 数成正比，不再是全表扫描。
 *
 * 抑制结果例外，见 getStats / updateStats：抑制只代表「写入那一刻不足 3 人」，
 * 之后随时可能凑够，不能按 26 小时 TTL 继续压制。抑制快照不落库、不进边缘缓存，
 * 每次请求重数一次 COUNT（走索引，代价是一条轻查询）。
 */
const CACHE_TTL_SECONDS = 93600

/** 边缘缓存条目的新鲜窗口：与上面的阈值对齐（数据库里的行新鲜，缓存就新鲜） */
const FRESH_TTL_SECONDS = CACHE_TTL_SECONDS

/**
 * 缓存条目存活时间（秒）：7 天。
 *
 * 刻意远长于 FRESH_TTL_SECONDS —— 回源失败时（D1 额度耗尽、故障）
 * 缓存里还留着上一次成功的快照可以顶上，也就是 stale-if-error 语义：
 * **宁可给用户旧数据，也不要给 500。**
 */
const CACHE_ENTRY_TTL_SECONDS = 604800

/** 返回给浏览器的缓存时长（秒）。取短值，让刷新能较快看到新数据 */
const CLIENT_MAX_AGE_SECONDS = 300

/**
 * 统计接口只支持一个周期：`all`。
 *
 * 写入端 `workers/snapshot-refresh` 也只生成 `all`（见 refreshStats 的注释），
 * 前端（gridStore.loadStats，经 StatsCollapse 展示）实际只请求 `all`。
 *
 * 旧实现把 query 里的 `period` 原样拼进边缘缓存键和 statistics_cache 的主键，于是
 * `?period=x1`、`?period=x2`…… 每个新值都会：边缘缓存 miss → 快照表 miss →
 * 跑一次全量聚合 → 写入一行新快照。参数取值不受限，就能持续刷 D1 读写。
 * 现在只认 `all`，其余值一律归一，缓存键与快照键因此只有一种。
 */
const STATS_PERIOD = 'all'

/**
 * templateId 允许的字符：内置模板（`classic`、`char_1x1`、**`oshi-2026`**）与自定义模板
 * （`custom_<行>x<列>`）都在这个范围内。校验格式同时保证它不会污染内部缓存键
 * （例如含 `/`、`?` 的 id）。
 *
 * **必须包含 `-`**：2026-12-09 上线后实测，`/api/stats/oshi-2026` 因这条正则返回
 * 400 `Invalid template ID`（与 `save.ts` 同一份字符集，两边要一起改）。
 */
const TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** 记录这份数据是什么时候取到的，用于判断缓存条目是否仍新鲜 */
const HEADER_FETCHED_AT = 'x-snapshot-fetched-at'

/** 标记这份响应是不是抑制结果（`1`）/ 正常结果（`0`），用于缓存与浏览器缓存判定 */
const HEADER_SUPPRESSED = 'x-stats-suppressed'

/** 观测标记 */
const HEADER_STATUS = 'X-Stats-Cache'
const HEADER_SOURCE = 'X-Stats-Source'

export const onRequestGet: PagesFunction<Env> = async (context) => {
    const { params, env } = context
    const templateId = params.templateId as string

    try {
        let url: URL
        try {
            url = new URL(context.request.url)
        } catch {
            return jsonError(400, 'Malformed request URL')
        }
        if (!templateId) {
            return jsonError(400, 'Missing template ID')
        }
        if (!TEMPLATE_ID_PATTERN.test(templateId)) {
            return jsonError(400, 'Invalid template ID')
        }

        // 请求里的 period 不参与任何键：见 STATS_PERIOD 的注释。
        // 键里带快照版本号：升级前写下的边缘缓存条目（可能含单参与者的精确票数）
        // 就此不再匹配，避免「代码改了但旧缓存还在端」的窗口。
        const cache = caches.default
        const cacheKey = new Request(
            `https://stats-cache.internal/${templateId}/${STATS_PERIOD}/v${STATS_SNAPSHOT_VERSION}`,
            { method: 'GET' },
        )
        const cached = await cache.match(cacheKey)

        // 1) 边缘缓存仍新鲜 → 直接返回，完全不碰 D1。
        //    抑制响应不再写缓存；但升级前（同版本键下）可能已经写进去过，
        //    旧条目没有标记，只能读一次 body 判断，命中也不能当作新鲜数据。
        if (cached && isFresh(cached) && !(await isSuppressedCached(cached))) {
            return forClient(cached, 'HIT')
        }

        // 2) 取数：优先读快照表，没有/过期才按需重算
        try {
            const { data, source } = await getStats(env, templateId)
            const response = buildResponse(data, source)
            // 空结果（模板还不存在）不写边缘缓存：模板第一次收到存档后应尽快显示统计，
            // 而不是被 26 小时的新鲜窗口挡住。
            // 抑制结果同样不写：贡献者再涨一人就应立刻发布，不能被缓存继续压制
            // （backlog `stats/[templateId].ts:202`）。
            if (source !== 'EMPTY' && !isSuppressedStats(data)) await putCache(cacheKey, response)
            return forClient(response, cached ? 'REFRESH' : 'MISS')
        } catch (error) {
            // 3) 取数失败 → 降级到旧快照，而不是报 500
            console.error(
                `[Stats] 取数失败，尝试降级到旧快照 template=${templateId}:`,
                error,
            )
            if (cached) return forClient(cached, 'STALE-DB-ERROR')
            return jsonError(503, 'Statistics are temporarily unavailable')
        }
    } catch (error) {
        console.error('[Stats] unexpected failure:', error)
        // 不再把 stack 返回给客户端
        return jsonError(500, 'Failed to load statistics')
    }
}

// =============================================================================
// 辅助
// =============================================================================

function jsonError(status: number, error: string): Response {
    return new Response(JSON.stringify({ error }), {
        status,
        headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
        },
    })
}

function isFresh(response: Response): boolean {
    const fetchedAt = Number(response.headers.get(HEADER_FETCHED_AT) || 0)
    if (!Number.isFinite(fetchedAt) || fetchedAt <= 0) return false
    const age = Math.floor(Date.now() / 1000) - fetchedAt
    return age >= 0 && age < FRESH_TTL_SECONDS
}

/**
 * 写边缘缓存：显式 await，且不静默吞错误。
 * 详见 functions/api/trending.ts 里同名函数的注释。
 */
async function putCache(key: Request, response: Response): Promise<void> {
    try {
        await caches.default.put(key, response.clone())
    } catch (error) {
        console.error('[Stats] 写边缘缓存失败:', error)
    }
}

function forClient(response: Response, status: string): Response {
    const out = new Response(response.body, {
        status: response.status,
        headers: new Headers(response.headers),
    })
    // 长 TTL 只用于内部缓存条目的存活，不应让浏览器缓存一周。
    // 抑制结果不缓存：凑够 3 人后应立即看到榜单，而不是等浏览器缓存过期。
    const suppressed = response.headers.get(HEADER_SUPPRESSED) === '1'
    out.headers.set(
        'Cache-Control',
        suppressed ? 'no-store' : `public, max-age=${CLIENT_MAX_AGE_SECONDS}`,
    )
    out.headers.set(HEADER_STATUS, status)
    return out
}

function buildResponse(data: unknown, source: string): Response {
    return new Response(JSON.stringify(data), {
        headers: {
            'Content-Type': 'application/json',
            'Cache-Control': `public, max-age=${CACHE_ENTRY_TTL_SECONDS}`,
            [HEADER_FETCHED_AT]: String(Math.floor(Date.now() / 1000)),
            [HEADER_SOURCE]: source,
            [HEADER_SUPPRESSED]: isSuppressedStats(data) ? '1' : '0',
        },
    })
}

/**
 * 边缘缓存条目是不是抑制结果。
 *
 * 新条目带 `x-stats-suppressed` 标记；升级前写入的旧条目没有标记，
 * 只能读一次 body 判断（该键最多再活 26 小时，之后自然消失）。
 */
async function isSuppressedCached(response: Response): Promise<boolean> {
    const marker = response.headers.get(HEADER_SUPPRESSED)
    if (marker === '1') return true
    if (marker === '0') return false

    try {
        return isSuppressedStats(JSON.parse(await response.clone().text()))
    } catch {
        return false
    }
}

/**
 * 取统计数据：优先用快照表，没有/过期才按需重算。
 *
 * @returns data 为给前端的结构；source 标记来源（ROW=快照表，COMPUTED=本次重算，EMPTY=模板不存在）
 */
async function getStats(
    env: Env,
    templateId: string,
): Promise<{ data: unknown; source: 'ROW' | 'COMPUTED' | 'EMPTY' }> {
    // 1) 读快照表。(template_id, period) 是主键，命中只读 1 行。
    const row = await env.DB.prepare(
        'SELECT data, updated_at FROM statistics_cache WHERE template_id = ? AND period = ?',
    )
        .bind(templateId, STATS_PERIOD)
        .first<{ data: string; updated_at: number }>()

    if (row && typeof row.data === 'string') {
        const age = Math.floor(Date.now() / 1000) - (row.updated_at || 0)
        if (age >= 0 && age < CACHE_TTL_SECONDS) {
            try {
                const decoded = decodeStatsSnapshot(JSON.parse(row.data) as unknown)
                // 抑制快照不能当读取依据：它只代表「写入那一刻不足 3 人」，
                // 之后随时可能凑够。继续按 26 小时 TTL 服务就会把刚发布的新榜单
                // 压到当天 cron 之后。这里当作 miss，重新数一次 COUNT。
                if (decoded && !isSuppressedStats(decoded)) {
                    return { data: decoded, source: 'ROW' }
                }
                if (!decoded) {
                    // 升级前的裸对象快照（可能含单参与者模板的精确票数）：
                    // 不能只因为「还没过期」就端出去，落到下面的重算。
                    console.warn(`[Stats] 忽略旧格式快照 template=${templateId}，改为重算`)
                }
            } catch (error) {
                // 快照内容坏了：不要返回坏数据，改为重算
                console.error(
                    `[Stats] 快照 JSON 解析失败 template=${templateId}，改为重算:`,
                    error,
                )
            }
        }
    }

    // 2) 没有 / 已过期 / 解析失败 → 先确认模板真实存在，再重算并写回快照表。
    //    不存在的 id（随便编的）只返回空统计，不跑聚合也不产生 D1 写入。
    if (!(await templateExists(env, templateId))) {
        return { data: {}, source: 'EMPTY' }
    }

    // 3) 重算（updateStats 内部会写回快照表）
    return { data: await updateStats(env, templateId), source: 'COMPUTED' }
}

/**
 * 模板是否存在。
 *
 * 内置模板的清单只存在于前端代码里，服务端查不到，所以这里用保守判据：
 * 自定义模板表里有这一行，**或**已经有针对该 template_id 的存档。
 * 两条查询都走主键/索引（idx_saves_template），读取量是常数级。
 *
 * 为什么必须做这个检查：statistics_cache 的主键是 (template_id, period)，
 * 攻击者循环请求 /api/stats/<随机 id> 就能为每个随机 id 写入一行快照、
 * 顺便把边缘缓存撑大。存在性检查把这类请求挡在重算与写入之前。
 */
async function templateExists(env: Env, templateId: string): Promise<boolean> {
    const row = await env.DB.prepare(
        `SELECT 1 AS found FROM custom_templates WHERE id = ?
         UNION ALL
         SELECT 1 AS found FROM saves WHERE template_id = ?
         LIMIT 1`,
    )
        .bind(templateId, templateId)
        .first()

    return row !== null && row !== undefined
}

/**
 * 聚合 SQL 的行（列名见 shared/stats-publish.ts 的 `buildTemplateStatsSql`）。
 *
 * 行已经是「可发布」的最终集合：票数不足 k 的候选已被 SQL 合并成 `其他` 行，
 * 这里只做分组，不再有任何抑制判断（避免读端和快照 Worker 各有一套口径）。
 */
interface StatsRow {
    slot: string
    cname: string
    bid: number | null
    img: string | null
    votes: number
    /** 1 = 该格子被抑制候选的合计（`其他` 行）；0 = 真实候选 */
    is_other: number
}

interface StatsCandidate {
    name: string
    id: number | null
    image: string | null
    count: number
}

/** 形如 { [格子标签]: 候选列表 } */
type StatsBySlot = Record<string, StatsCandidate[]>

/**
 * 数一数这个模板有多少个**有效**贡献者（按 user_hash 去重）。
 *
 * 只有「至少有一条 bangumi_id > 0 的条目」的存档才算贡献者：
 * `/api/save` 接受空存档，空存档也算人的话，k=3 的抑制门槛就能被
 * 1 个真实投票 + 2 个空存档凭空凑满（谓词见 shared/stats-publish.ts）。
 * 与快照 Worker 用同一条谓词，两条路径的发布口径一致。
 *
 * 只统计**两个哈希队列的较大者**，绝不相加：
 * 8389b8b 换过摘要前缀，同一 IP 升级前/后是两个不同的 user_hash；
 * `hist` = `hash_version = 1`（0008 之前无法重算的历史行），
 * `cur` = `hash_version = 2`（当前写入）。把「1 个 v1 + 2 个 v2」相加会得到
 * 3 —— 那正是 0008 要堵的「同一个人被算两次」。所以门槛判定是
 * `max(v1 贡献者, v2 贡献者) >= k`，不是 `v1 + v2 >= k`。
 * 分队列恢复历史数据不会破隐私：v1 的 3 个不同哈希 = 3 个不同出网地址，
 * 与 0008 之前的口径一致。
 *
 * 注意：这里只并了 v1 与当前版本。`SAVE_HASH_VERSION` 再 +1 时必须把 v2 也纳入
 * max（或者改成和候选级 SQL 一样按 hash_version 分组取 MAX），否则 v2 历史行
 * 会突然变成「被排除」—— 那是 0008 的老问题换一个版本号重演。
 *
 * 走 idx_saves_template，读取量只与该模板的 saves 数有关。
 * 读快照的请求不会走到这里：只有 ROW miss / 旧格式 / 重算时才查。
 *
 * 这是**模板级**门槛。通过之后逐个候选还要再数一次（候选级门槛）：票数不足
 * k 的候选不发布名字，只并入该格子的 `其他` 桶，见 buildTemplateStatsSql。
 */
async function countContributors(env: Env, templateId: string): Promise<number> {
    const row = await env.DB.prepare(
        `SELECT COUNT(DISTINCT CASE WHEN s.hash_version = 1 THEN s.user_hash END) AS hist,
                COUNT(DISTINCT CASE WHEN ${STATS_HASH_VERSION_PREDICATE} THEN s.user_hash END) AS cur
         FROM saves s
         WHERE s.template_id = ?
           AND ${STATS_CONTRIBUTOR_PREDICATE}`,
    )
        .bind(templateId)
        .first<{ hist: number; cur: number }>()

    // 分队列取 max：两个版本的哈希空间不同，相加会把同一个人算成两个贡献者。
    return Math.max(Number(row?.hist ?? 0), Number(row?.cur ?? 0))
}

/**
 * 写回快照：读端（本文件 + 快照 Worker）只认带版本号的格式。
 *
 * 走共用的条件 UPSERT（`STATS_SNAPSHOT_UPSERT_SQL`）：快照 Worker 可能「更早开始
 * 计算、更晚落库」，没有版本比较时它会把这里刚算好的新结果盖掉（backlog P2）。
 */
async function writeStatsSnapshot(
    env: Env,
    templateId: string,
    data: StatsPublication,
    /**
     * 本次重算**读完聚合数据的那一刻**（不是请求开始、也不是编码时刻）。
     * 见 `updateStats` 里的长注释：取样点必须在聚合返回之后。
     */
    readAt: number,
): Promise<void> {
    await env.DB.prepare(STATS_SNAPSHOT_UPSERT_SQL)
        .bind(
            templateId,
            STATS_PERIOD,
            JSON.stringify(encodeStatsSnapshot(data, readAt)),
            Math.floor(Date.now() / 1000),
        )
        .run()
}

// The Heavy Lifter
async function updateStats(env: Env, templateId: string): Promise<StatsPublication> {
    // `computedAt` 取的是**读完聚合数据的那一刻**（`readAt`），不是请求开始、也不是编码时刻：
    //   - 取「编码时刻」→ 「先开始、后算完」的慢批次会以更大时间戳覆盖更新的结果；
    //   - 取「请求开始时刻」→ 请求若在「开始 → 执行聚合」之间被拖慢（冷启动、D1 排队），
    //     它会读到**更新**的数据却带**更旧**的时间戳，结果被拒绝、库里留下更旧的计数。
    // 所以取样点必须紧贴聚合返回；名字也叫 `readAt`，别再叫 startedAt（会误导）。

    // 0) 发布门槛：独立贡献者不足的模板不聚合、只写抑制快照。
    //    放在最前面，既避免从精确票数反推出个人选择，也省掉一次重聚合。
    const contributors = await countContributors(env, templateId)
    if (shouldSuppressStats(contributors)) {
        // 不写抑制快照：写进去就会被下一次请求读到，又得靠 TTL 才能解除压制。
        // 抑制结果只值一条走索引的 COUNT，直接返回，让凑够 3 人后的下一次请求
        // 就能发布（backlog `stats/[templateId].ts:202`）。
        return suppressedStats()
    }

    // Only 'total' (all) is supported now per user request
    // No time filter needed for 'all'
    //
    // 聚合 + 候选级抑制都在这一条 SQL 里（与快照 Worker 共用，见
    // shared/stats-publish.ts 的 buildTemplateStatsSql）：
    //   票数不足 k 的候选已经被合并成该格子的一个 `其他` 行，且排在最后。
    const { results } = await env.DB.prepare(buildTemplateStatsSql())
        .bind(templateId)
        .all<StatsRow>()
    // 聚合已经读完（这一刻看到的才是「这份结果基于的数据」）
    const readAt = Date.now()

    // 只按格子分组，不再做任何抑制判断
    const statsBySlot: StatsBySlot = {}

    for (const row of results) {
        const label = row.slot
        if (!statsBySlot[label]) statsBySlot[label] = []
        statsBySlot[label].push({
            name: row.cname,
            id: row.bid,
            image: row.img,
            count: row.votes,
            // 显式标记，前端据此把桶当汇总行而不是第 N 名（见 shared/stats-publish.ts）
            ...(Number(row.is_other) === 1 ? { other: true as const } : {}),
        })
    }

    // Write back to cache (带版本号的快照；读端只认当前版本的格式)
    await writeStatsSnapshot(env, templateId, statsBySlot, readAt)

    return statsBySlot
}

interface Env {
    DB: D1Database
}
