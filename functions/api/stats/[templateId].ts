import {
    STATS_CONTRIBUTOR_PREDICATE,
    STATS_HASH_VERSION_PREDICATE,
    STATS_SNAPSHOT_VERSION,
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
 * 前端（TemplateStats / gridStore）实际只请求 `all`。
 *
 * 旧实现把 query 里的 `period` 原样拼进边缘缓存键和 statistics_cache 的主键，于是
 * `?period=x1`、`?period=x2`…… 每个新值都会：边缘缓存 miss → 快照表 miss →
 * 跑一次全量聚合 → 写入一行新快照。参数取值不受限，就能持续刷 D1 读写。
 * 现在只认 `all`，其余值一律归一，缓存键与快照键因此只有一种。
 */
const STATS_PERIOD = 'all'

/**
 * templateId 允许的字符：内置模板（`classic`、`char_1x1`）与自定义模板（5 位字母数字）
 * 都在这个范围内。校验格式同时保证它不会污染内部缓存键（例如含 `/`、`?` 的 id）。
 */
const TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_]{1,64}$/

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

interface StatsRow {
    slot_label: string
    character_name: string
    bangumi_id: number | null
    img_url: string | null
    vote_count: number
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
 * 只统计当前哈希版本（`hash_version = SAVE_HASH_VERSION`）：8389b8b 换过
 * 摘要前缀，同一 IP 升级前/后是两个不同的 user_hash；混在一起数会把一个人
 * 算成两个贡献者，把只有 2 个真实参与者的模板凑到 k=3 发布。
 * 无法重算的历史行（hash_version = 1）显式排除，代价是老模板要等新版本
 * 贡献者攒够门槛，见 README「隐私保护」。
 *
 * 走 idx_saves_template，读取量只与该模板的 saves 数有关。
 * 读快照的请求不会走到这里：只有 ROW miss / 旧格式 / 重算时才查。
 */
async function countContributors(env: Env, templateId: string): Promise<number> {
    const row = await env.DB.prepare(
        `SELECT COUNT(DISTINCT s.user_hash) AS contributors
         FROM saves s
         WHERE s.template_id = ?
           AND ${STATS_HASH_VERSION_PREDICATE}
           AND ${STATS_CONTRIBUTOR_PREDICATE}`,
    )
        .bind(templateId)
        .first<{ contributors: number }>()

    return Number(row?.contributors ?? 0)
}

/** 写回 v2 快照：读端（本文件 + 快照 Worker）只认带版本号的格式 */
async function writeStatsSnapshot(
    env: Env,
    templateId: string,
    data: StatsPublication,
): Promise<void> {
    await env.DB.prepare(
        `INSERT OR REPLACE INTO statistics_cache (template_id, period, data, updated_at) VALUES (?, ?, ?, ?)`
    )
        .bind(
            templateId,
            STATS_PERIOD,
            JSON.stringify(encodeStatsSnapshot(data)),
            Math.floor(Date.now() / 1000),
        )
        .run()
}

// The Heavy Lifter
async function updateStats(env: Env, templateId: string): Promise<StatsPublication> {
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

    const sql = `
    SELECT 
        i.slot_label, 
        i.character_name, 
        i.bangumi_id, 
        i.img_url,
        COUNT(DISTINCT s.user_hash) as vote_count
    FROM save_items i
    JOIN saves s ON i.save_id = s.id
    WHERE s.template_id = ?
      -- 只算当前哈希版本：旧版本行可能是同一个人（见 countContributors）。
      AND ${STATS_HASH_VERSION_PREDICATE}
      -- 只有能对应到 Bangumi 实体的条目才进公开榜单：
      -- 匿名写入时 character_name 来自客户端，没有 id 的纯文本条目
      -- 在旧逻辑里会直接成为一个候选，可以凭空刷榜。
      AND i.bangumi_id IS NOT NULL AND i.bangumi_id > 0
    GROUP BY i.slot_label, i.character_name
    HAVING vote_count > 0
    ORDER BY i.slot_label, vote_count DESC
  `

    const { results } = await env.DB.prepare(sql).bind(templateId).all<StatsRow>()

    // Process results in JS to group by slot
    const statsBySlot: StatsBySlot = {}

    for (const row of results) {
        const label = row.slot_label
        if (!statsBySlot[label]) statsBySlot[label] = []

        // Limit to Top 50 per slot
        if (statsBySlot[label].length < 50) {
            statsBySlot[label].push({
                name: row.character_name,
                id: row.bangumi_id,
                image: row.img_url,
                count: row.vote_count
            })
        }
    }

    // Write back to cache (v2 快照；读端只认带版本号的格式)
    await writeStatsSnapshot(env, templateId, statsBySlot)

    return statsBySlot
}

interface Env {
    DB: D1Database
}
