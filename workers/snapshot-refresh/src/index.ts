/**
 * 快照刷新 Worker
 * ==============
 *
 * 职责：定期把「热榜 / 热门模板 / 投票统计」三类聚合结果算好写进数据库，
 * 让读取端只查一行，而不是每次请求都全量扫描 save_items。
 *
 * ## 为什么需要它
 * 实测线上每天读 2~4 亿行，而 D1 免费额度只有 5,000,000 行/天。逐项拆开：
 *
 * | 端点                        | 单次读行数 | 每天调用 | 合计      |
 * | --------------------------- | ---------- | -------- | --------- |
 * | /api/trending               |    568,255 |      440 | ≈250M     |
 * | /api/stats/<id>             |    791,290 |       54 | ≈ 43M     |
 * | /api/trending-templates     |     63,039 |       70 | ≈4.4M     |
 * | /api/search（有 Cache API） |          0 |      336 | 0         |
 *
 * 而真正需要的数据量极小：最近 24h 只有 122 条 item，最近 7 天只有 1,616 条。
 *
 * ## 关键设计
 * 1. **一次扫描算出全部周期**：热榜的 4 个周期（12h/24h/week/all）用一条 SQL
 *    的 `COUNT(DISTINCT CASE WHEN ...)` 一起算出来，扫描只发生一次。
 * 2. **结果集必须小**：外层用「各周期各取前 63 的并集」把返回行数压到 ≤252，
 *    避免把几万行聚合中间结果传回 Worker（已验证：7 万行数据下返回 205 行）。
 * 3. **投票统计按模板分组**：每个模板一次查询，结果按格子取前 50。
 *    每个 item 只会被它所属的模板读到一次，所以「算全部模板」的总读取量
 *    约等于一次全表扫描 —— 因此不必只挑热门模板。
 *    贡献者少于 3 的模板不跑聚合，直接写抑制快照（见 shared/stats-publish.ts）。
 *    通过模板门槛之后还按候选再数一次独立贡献者：不足 3 票的候选并入该格子的
 *    `其他` 桶，聚合 SQL 与读取端共用同一条（`buildTemplateStatsSql`）。
 * 4. **非实时可接受**：站点每天只新增约 188 条 item，12 小时刷新一次无感知。
 *
 * ## 部署
 *   cd workers/snapshot-refresh && npx wrangler deploy
 *   npx wrangler secret put REFRESH_TOKEN      # 手动触发用的令牌
 * 手动触发（首次引导 / 排障）：
 *   curl -X POST https://<worker>.workers.dev/refresh -H "Authorization: Bearer <token>"
 */

import {
    STATS_CONTRIBUTOR_PREDICATE,
    STATS_HASH_VERSION_PREDICATE,
    STATS_MIN_CONTRIBUTORS,
    STATS_OTHER_BUCKET_LABEL,
    TRENDING_SNAPSHOT_VERSION,
    buildTemplateStatsSql,
    encodeStatsSnapshot,
    shouldSuppressStats,
    suppressedStats,
} from '../../../shared/stats-publish';

interface Env {
    DB: D1Database;
    /** 手动触发 /refresh 所需的令牌；未配置则手动触发被禁用 */
    REFRESH_TOKEN?: string;
}

// =============================================================================
// 配置
// =============================================================================

/**
 * 快照键名。**必须与 functions/ 侧读取端保持一致**，
 * 改动时请同时更新：
 *   - functions/api/trending.ts
 *   - functions/api/trending-templates.ts
 */
const SNAPSHOT_KEYS = {
    // 键里带发布口径版本：换口径时旧快照（可能存着 1~2 票候选的精确票数）不再被读到，
    // 而不是靠 `updated_at` 等它自己过期。
    trending: (period: string) => `trending:v${TRENDING_SNAPSHOT_VERSION}:${period}`,
    trendingTemplates: 'trending-templates',
} as const;

/**
 * 热榜周期。与前端 Search.vue 的三个 tab 一致（周榜/日榜/总榜）。
 *
 * 刻意不含 '12h'：前端从未使用它，但它会让聚合多一次 COUNT(DISTINCT)，
 * 使整个聚合从约 1.4M 行涨到 1.82M 行（+30%）。
 * 读取端的白名单也同样不含 12h，因此 ?period=12h 会被归一到 24h。
 */
const TRENDING_PERIODS = ['24h', 'week', 'all'] as const;

/** 热榜每个周期取前多少名（与旧实现一致） */
const TRENDING_LIMIT = 63;

/** 单次刷新最多处理多少个模板（按 saves 数降序） */
const STATS_MAX_TEMPLATES = 400;

/** 投票统计聚合的并发度 */
const STATS_CONCURRENCY = 8;

/** 写入 batch 每次最多多少条语句 */
const WRITE_BATCH_SIZE = 50;

/** 各周期对应的聚合列名。用 as const 保留字面量类型，避免下面的取值需要强制转换 */
const TRENDING_WINDOW_COLUMN = {
    '24h': 'c24h',
    week: 'cWeek',
    all: 'cAll',
} as const;

// =============================================================================
// 热榜快照
// =============================================================================

/**
 * 一次扫描算出 3 个周期的排名。
 *
 * 已验证的查询计划（本地 SQLite，72 万行数据）：
 *   MATERIALIZE agg
 *   SEARCH si USING INDEX idx_items_category (item_category=?)   ← 唯一一次扫描
 *   ...（后续 3 次 SCAN agg 都发生在内存临时表上）
 *
 * 外层 `id IN (各周期前 63 的并集)` 是为了把返回行数压到 ≤252。
 * 若不这么做，agg 的全部中间结果（线上约数万行）都要传回 Worker。
 *
 * 实测（生产真实数据，含 12h 的 4 周期版本）：返回 119 行，读取 1,820,445 行，2.9 秒。
 * 每多一个周期就多一次 COUNT(DISTINCT)（实测约 +30%），所以 12h 被移除了 ——
 * 移除后预期约 1.4M 行。
 */
const TRENDING_SQL = `
WITH agg AS MATERIALIZED (
    SELECT si.bangumi_id AS id,
           MAX(si.character_name) AS name,
           MAX(si.img_url)        AS image,
           COUNT(DISTINCT CASE WHEN s.created_at > strftime('%s','now') - 86400  THEN s.user_hash END) AS c24h,
           COUNT(DISTINCT CASE WHEN s.created_at > strftime('%s','now') - 604800 THEN s.user_hash END) AS cWeek,
           COUNT(DISTINCT s.user_hash) AS cAll
    FROM save_items si
    JOIN saves s ON si.save_id = s.id
    WHERE si.item_category = 'character'
    GROUP BY si.bangumi_id
),
-- 候选级抑制：与 /api/stats 同一条 k 口径，只是聚合维度不同（热榜没有模板维度）。
-- 每个周期都把「独立贡献者 < k」的候选的票数合计起来，但**不传回候选本身**的
-- 名字/id —— 只留按周期的三个合计值（is_other = 1 的那一行）。
hidden AS (
    SELECT SUM(CASE WHEN c24h >= 1 AND c24h < ${STATS_MIN_CONTRIBUTORS} THEN c24h ELSE 0 END) AS s24h,
           SUM(CASE WHEN cWeek >= 1 AND cWeek < ${STATS_MIN_CONTRIBUTORS} THEN cWeek ELSE 0 END) AS sWeek,
           SUM(CASE WHEN cAll  >= 1 AND cAll  < ${STATS_MIN_CONTRIBUTORS} THEN cAll  ELSE 0 END) AS sAll
    FROM agg
)
SELECT 0 AS is_other, id, name, image, c24h, cWeek, cAll
FROM agg
WHERE id IN (
    SELECT id FROM (SELECT id FROM agg WHERE c24h  >= ${STATS_MIN_CONTRIBUTORS} ORDER BY c24h  DESC LIMIT ${TRENDING_LIMIT})
    UNION
    SELECT id FROM (SELECT id FROM agg WHERE cWeek >= ${STATS_MIN_CONTRIBUTORS} ORDER BY cWeek DESC LIMIT ${TRENDING_LIMIT})
    UNION
    SELECT id FROM (SELECT id FROM agg WHERE cAll  >= ${STATS_MIN_CONTRIBUTORS} ORDER BY cAll  DESC LIMIT ${TRENDING_LIMIT})
)
UNION ALL
SELECT 1 AS is_other, NULL AS id, '${STATS_OTHER_BUCKET_LABEL}' AS name, NULL AS image, s24h, sWeek, sAll
FROM hidden
`;

interface TrendingRow {
    /** 1 = 被抑制候选的按周期合计（只有一行）；0 = 可发布的具名候选 */
    is_other: number;
    id: number | null;
    name: string;
    image: string | null;
    c24h: number;
    cWeek: number;
    cAll: number;
}

interface TrendingItem {
    name: string;
    id: number | null;
    image: string | null;
    count: number;
}

async function refreshTrending(db: D1Database): Promise<{ aggRows: number; written: number }> {
    const { results } = await db.prepare(TRENDING_SQL).all<TrendingRow>();

    // 具名候选与被抑制候选的合计分成两批：后者只有一行（hidden CTE），
    // 里面不含任何候选的名字/id，只按周期放着票数合计。
    const publishedRows = results.filter((row) => Number(row.is_other) === 0);
    const hiddenRow = results.find((row) => Number(row.is_other) === 1);

    const now = Math.floor(Date.now() / 1000);
    const statements = TRENDING_PERIODS.map((period) => {
        const column = TRENDING_WINDOW_COLUMN[period];
        const countOf = (row: TrendingRow) => Number(row[column]) || 0;

        // 逐候选门槛：不足 k 的候选不进榜（不出现名字、不出现自己的票数）
        const top: TrendingItem[] = publishedRows
            .filter((row) => countOf(row) >= STATS_MIN_CONTRIBUTORS)
            .sort((a, b) => countOf(b) - countOf(a))
            .slice(0, TRENDING_LIMIT)
            .map((row) => ({
                name: row.name,
                id: row.id,
                image: row.image,
                count: countOf(row),
            }));

        // `其他`：合计 >= k 才出现，只报合计、不报有几个候选，固定排最后。
        const hiddenVotes = hiddenRow ? countOf(hiddenRow) : 0;
        if (hiddenVotes >= STATS_MIN_CONTRIBUTORS) {
            top.push({
                name: STATS_OTHER_BUCKET_LABEL,
                id: null,
                image: null,
                count: hiddenVotes,
                other: true,
            });
        }

        return db
            .prepare(
                'INSERT OR REPLACE INTO snapshot_cache (key, data, updated_at) VALUES (?, ?, ?)',
            )
            .bind(SNAPSHOT_KEYS.trending(period), JSON.stringify(top), now);
    });

    await db.batch(statements);
    return { aggRows: results.length, written: statements.length };
}

// =============================================================================
// 热门模板快照
// =============================================================================

async function refreshTrendingTemplates(db: D1Database): Promise<{ written: number }> {
    const { results } = await db
        .prepare(
            `SELECT template_id AS id, COUNT(*) AS count
             FROM saves
             GROUP BY template_id
             ORDER BY count DESC
             LIMIT 100`,
        )
        .all<{ id: string; count: number }>();

    await db
        .prepare(
            'INSERT OR REPLACE INTO snapshot_cache (key, data, updated_at) VALUES (?, ?, ?)',
        )
        .bind(
            SNAPSHOT_KEYS.trendingTemplates,
            JSON.stringify(results),
            Math.floor(Date.now() / 1000),
        )
        .run();

    return { written: results.length };
}

// =============================================================================
// 投票统计快照
// =============================================================================

/** 单条聚合 SQL 返回的行（列名见 shared/stats-publish.ts 的 `buildTemplateStatsSql`） */
interface StatsRow {
    slot: string;
    cname: string;
    bid: number | null;
    img: string | null;
    votes: number;
    /** 1 = 该格子被抑制候选的合计（`其他` 行）；0 = 真实候选 */
    is_other: number;
}

type StatsBySlot = Record<
    string,
    Array<{ name: string; id: number | null; image: string | null; count: number; other?: true }>
>;

/**
 * 单个模板的投票统计。
 *
 * 聚合 SQL 在 shared/stats-publish.ts（`buildTemplateStatsSql`），与读取端
 * `functions/api/stats` 共**同一条**：模板级门槛之外的候选级抑制（票数不足 k
 * 的候选并入该格子的 `其他` 桶）也全在 SQL 里，两边不会出现「一边按候选抑制、
 * 一边因为 ROW 命中把精确票数端出去」。
 *
 * SQL 已在里面按格子截到前 STATS_TOP_PER_SLOT，不把该模板的全部
 * (slot, character) 组合传回来；`其他` 桶不计入这个上限。
 */
async function computeTemplateStats(db: D1Database, templateId: string): Promise<StatsBySlot> {
    const { results } = await db
        .prepare(buildTemplateStatsSql())
        .bind(templateId)
        .all<StatsRow>();

    const bySlot: StatsBySlot = {};
    for (const row of results) {
        if (!bySlot[row.slot]) bySlot[row.slot] = [];
        bySlot[row.slot].push({
            name: row.cname,
            id: row.bid,
            image: row.img,
            count: row.votes,
            // 与读取端一致：桶带显式标记，前端不靠名字识别
            ...(Number(row.is_other) === 1 ? { other: true as const } : {}),
        });
    }
    return bySlot;
}

async function refreshStats(
    db: D1Database,
    maxTemplates: number,
): Promise<{ templates: number }> {
    const { results: templates } = await db
        .prepare(
            // 贡献者只算「至少有一条 bangumi_id > 0 条目」且哈希版本为当前的存档：
            // 空存档（/api/save 接受 items: []）不能把抑制门槛凑满；旧哈希版本
            // 可能与新版本指向同一个人，混算会凭空多出一个贡献者。
            // 谓词与 functions/api/stats 共用 shared/stats-publish.ts 的同一条。
            `SELECT s.template_id,
                    COUNT(*) AS saves,
                    COUNT(DISTINCT CASE WHEN ${STATS_HASH_VERSION_PREDICATE} AND ${STATS_CONTRIBUTOR_PREDICATE} THEN s.user_hash END) AS contributors
             FROM saves s
             GROUP BY s.template_id
             ORDER BY saves DESC
             LIMIT ?`,
        )
        .bind(maxTemplates)
        .all<{ template_id: string; saves: number; contributors: number }>();

    const now = Math.floor(Date.now() / 1000);
    const cacheWrites: D1PreparedStatement[] = [];

    for (let i = 0; i < templates.length; i += STATS_CONCURRENCY) {
        const chunk = templates.slice(i, i + STATS_CONCURRENCY);
        const computed = await Promise.all(
            chunk.map((t) =>
                shouldSuppressStats(t.contributors)
                    // 贡献者不足的模板不跑重聚合（结果本来也要被抑制），
                    // 直接写抑制快照 —— 与 functions/api/stats 同一条发布规则。
                    ? Promise.resolve(null)
                    : computeTemplateStats(db, t.template_id),
            ),
        );

        for (let j = 0; j < chunk.length; j++) {
            const target = chunk[j];
            const payload = shouldSuppressStats(target.contributors)
                ? suppressedStats()
                : computed[j] ?? {};
            cacheWrites.push(
                db
                    .prepare(
                        'INSERT OR REPLACE INTO statistics_cache (template_id, period, data, updated_at) VALUES (?, ?, ?, ?)',
                    )
                    // period 固定为 'all'：/api/stats 只会请求这一档
                    .bind(
                        target.template_id,
                        'all',
                        JSON.stringify(encodeStatsSnapshot(payload)),
                        now,
                    ),
            );
        }
    }

    for (let i = 0; i < cacheWrites.length; i += WRITE_BATCH_SIZE) {
        await db.batch(cacheWrites.slice(i, i + WRITE_BATCH_SIZE));
    }

    return { templates: cacheWrites.length };
}

// =============================================================================
// 主流程
// =============================================================================

interface RefreshOutcome {
    trigger: string;
    at: string;
    ms: number;
    trending?: { aggRows: number; written: number };
    trendingTemplates?: { written: number };
    stats?: { templates: number };
    /** 本次刷新中失败的任务；非空表示这次刷新不完整 */
    failures: Array<{ task: string; error: string }>;
}

async function runRefresh(env: Env, trigger: string): Promise<RefreshOutcome> {
    const startedAt = Date.now();
    const outcome: RefreshOutcome = {
        trigger,
        at: new Date(startedAt).toISOString(),
        ms: 0,
        failures: [],
    };

    // 三个任务各自兜住异常：某一个失败不应该丢掉已经算好的其它快照。
    // 失败会记进 outcome.failures，由调用方决定是否上报为失败。
    try {
        outcome.trending = await refreshTrending(env.DB);
    } catch (error) {
        outcome.failures.push({ task: 'trending', error: String(error) });
        console.error('[snapshot-refresh] trending failed:', error);
    }

    try {
        outcome.trendingTemplates = await refreshTrendingTemplates(env.DB);
    } catch (error) {
        outcome.failures.push({ task: 'trending-templates', error: String(error) });
        console.error('[snapshot-refresh] trending-templates failed:', error);
    }

    try {
        outcome.stats = await refreshStats(env.DB, STATS_MAX_TEMPLATES);
    } catch (error) {
        outcome.failures.push({ task: 'stats', error: String(error) });
        console.error('[snapshot-refresh] stats failed:', error);
    }

    outcome.ms = Date.now() - startedAt;
    console.log('[snapshot-refresh]', JSON.stringify(outcome));
    return outcome;
}

function isAuthorized(request: Request, env: Env): boolean {
    const expected = env.REFRESH_TOKEN;
    // 未配置令牌时禁用手动触发，避免被随意调用（每次调用都要花掉额度）
    if (!expected) return false;
    return request.headers.get('authorization') === `Bearer ${expected}`;
}

export default {
    /** 定时触发：由 wrangler.toml 的 [triggers] crons 驱动 */
    async scheduled(_controller, env, ctx) {
        ctx.waitUntil(
            runRefresh(env, 'cron').then((outcome) => {
                // 只要有任务失败就把整次运行标记为失败，
                // 这样它在 Cloudflare dashboard / 告警里是可见的，
                // 而不是静默地「半成功」——快照陈旧是很难被发现的故障。
                if (outcome.failures.length > 0) {
                    throw new Error(
                        `snapshot refresh incomplete: ${JSON.stringify(outcome.failures)}`,
                    );
                }
            }),
        );
    },

    /** 手动触发：仅用于首次引导和排障，需要 Bearer REFRESH_TOKEN */
    async fetch(request, env) {
        let url: URL;
        try {
            url = new URL(request.url);
        } catch {
            return new Response('Malformed request URL', { status: 400 });
        }

        if (url.pathname !== '/refresh') {
            return new Response('Not found', { status: 404 });
        }
        if (!isAuthorized(request, env)) {
            return new Response('Unauthorized', { status: 401 });
        }
        if (request.method !== 'POST') {
            return new Response('Use POST', { status: 405 });
        }

        const result = await runRefresh(env, 'manual');
        return new Response(JSON.stringify(result, null, 2), {
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
    },
} satisfies ExportedHandler<Env>;

