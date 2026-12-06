/**
 * 投票统计的发布规则（`functions/api/stats` 与 `workers/snapshot-refresh` 共用）。
 *
 * 为什么需要一条共同规则：
 *   统计响应里的 `count` 是「有多少个不同的人投了这个候选」（COUNT(DISTINCT
 *   user_hash)）。当模板只有一两个参与者时，精确票数等于把某个人的具体选择
 *   直接读出来（README 的验收项就是「单参与者模板返回 suppressed: true」）。
 *   读取端（Pages Function）和写入端（快照 Worker）必须用同一个阈值与同一种
 *   标记，否则快照里照样存着可反推的精确票数、再从 ROW 路径端出去。
 *
 * 抑制分两层：
 *
 *   1. **模板级**：独立贡献者少于 `STATS_MIN_CONTRIBUTORS` 时不发布任何格子
 *      的票数，只返回 `{ suppressed: true, minContributors }`。
 *   2. **候选级**（B 方案，见 backlog P1「伪造 bangumi_id 填满抑制门槛」）：
 *      模板通过门槛后，逐个候选数它的独立贡献者；不足 k 的候选不出现名字、
 *      不出现自己的票数，全部并入该格子的一个 `其他` 桶。
 *
 * 为什么模板级不够：`bangumi_id` / `character_name` 全部来自客户端，不做真实性
 * 校验。知道目标投了哪个模板的人用 2 个 IP 各提交一份带假 id 的存档就能把
 * 3 人门槛填满 → 模板被发布 → 用「总数 − 自己的假票」反推出目标的真实选择。
 * 按候选抑制后，假票指向的候选同样只有 1~2 个独立贡献者，一样进不了榜。
 *
 * `其他` 桶的口径（刻意保守）：
 *   - 只报「并入的票数合计」，不报有几个候选（否则等于把「这张卡只有 1 个人投」
 *     换个说法讲出来）；
 *   - 合计 < k 时不出现，该格子只剩合规候选；
 *   - 排序仍按票数降序，`其他` 固定排在最后。
 *
 * 两层判断共用同一个 k（`STATS_MIN_CONTRIBUTORS`），读取端与快照 Worker 共用
 * 同一条聚合 SQL（`buildTemplateStatsSql`），不给自己留「一边按候选抑制、
 * 一边按模板发布」的机会。
 *
 * 快照格式带版本号：升级前写进 `statistics_cache.data` 的是裸的
 * `{ slot: candidates }`，里面可能已经有单参与者模板的精确票数。
 * 读取端只认 v2，遇到旧格式一律重算（见 decodeStatsSnapshot），
 * 避免「改完代码但旧快照还在服务」的窗口。
 */

/**
 * 「有效贡献者」的 SQL 谓词（表别名固定为 `s` = saves）。
 *
 * 为什么需要它：`/api/save` 明确接受 `items: []` 的空存档（用户可能只是打开
 * 模板点了一下保存），而贡献者数原本是 `COUNT(DISTINCT user_hash) FROM saves`——
 * 空存档也算一个人。于是 1 个真实投票者 + 2 个空存档就能凑满 k=3，
 * 把那个人的精确选择公开发布。这里要求该存档至少有一条能上榜的
 * （`bangumi_id > 0`）条目：空存档、纯文本条目（没有 Bangumi id）都不算贡献者。
 *
 * 换用途前缀（`oshigrid:ip:save`）之前写入的旧 user_hash 仍然按普通哈希计入：
 * 这里只需要它的去重性，新旧前缀都能做到，也没必要在 SQL 里区分。
 *
 * 读取端（`functions/api/stats`）与写入端（`workers/snapshot-refresh`）必须用
 * 同一条谓词，否则快照里会存下读取端认为该抑制的精确票数。
 */
export const STATS_CONTRIBUTOR_PREDICATE = `EXISTS (
        SELECT 1 FROM save_items i
        WHERE i.save_id = s.id AND i.bangumi_id IS NOT NULL AND i.bangumi_id > 0
    )`;

/** 发布门槛：独立贡献者少于这个数就抑制整个模板的统计（k-匿名，k=3） */
export const STATS_MIN_CONTRIBUTORS = 3;

/**
 * 候选级抑制的合并桶标签。
 *
 * 取一个不会被候选名占用的词（角色名不会是「其他」）；桶里没有 `bangumi_id`、
 * 没有图片，只有票数合计，见文件头的口径说明。
 */
export const STATS_OTHER_BUCKET_LABEL = '其他';

/** 每个格子最多发布的候选数（`其他` 桶不计入这个上限） */
export const STATS_TOP_PER_SLOT = 50;

/**
 * IP 哈希的版本号，落库到 `saves.hash_version`。
 *
 * 为什么需要版本：8389b8b 把摘要输入从 `ip + salt` 改成
 * `oshigrid:ip:save\0ip\0salt`，同一个 IP 在升级前后落库的是两个不同的值。
 * 如果两种哈希进同一个 `COUNT(DISTINCT user_hash)`，同一个人会被算成两个
 * 贡献者 —— 「升级前投过、升级后又投」的老用户把 2 人模板凑满 k=3。
 *
 * 写入端（/api/save）只写这个版本；读取端与快照 Worker 只聚合这个版本。
 * 历史行无法判定用的是哪种摘要（都是 64 位十六进制），统一记为 1 并被显式
 * 排除（见 migrations/0008 与 README「隐私保护」）。将来换盐 / 换算法时 +1。
 */
export const SAVE_HASH_VERSION = 2;

/** 只取当前哈希版本的 SQL 谓词（表别名固定为 `s` = saves） */
export const STATS_HASH_VERSION_PREDICATE = `s.hash_version = ${SAVE_HASH_VERSION}`;

/**
 * 热榜快照的版本号（写入端 `workers/snapshot-refresh` 与读取端
 * `functions/api/trending.ts` 必须一致）。
 *
 * 2：热榜也从「票数 > 0 就发布」改成与 `/api/stats` 同一条 k 口径 —— 逐候选独立贡献者
 * 不足 3 的不进榜（不出现名字与自己的票数），按周期汇总成一条 `其他`（合计 ≥ 3
 * 才显示）。旧快照里存着 1~2 票候选的精确票数，必须整版失效：快照键与边缘缓存键
 * 都带这个版本号，旧条目不再被读到。
 *
 * 注意部署顺序与统计快照相反：热榜是「Worker 先写新键、读端才会读到内容」，
 * 所以先把 Worker 部署/跑一遍再上线读取端（否则会短暂返回空榜 —— 空数组，不是 500）。
 */
export const TRENDING_SNAPSHOT_VERSION = 2;

/**
 * 快照 payload 版本；读端只认这个值，旧格式触发重算。
 *
 * 3：贡献者/票数只算 `hash_version = SAVE_HASH_VERSION`。旧快照可能把跨版本的
 * 同一人算了两次，必须让它们全部失效重算，而不是按 26 小时 TTL 继续服务。
 *
 * 4：候选级抑制。v3 快照是「只按模板抑制」算出来的，里面可能存着 1~2 票的
 * 候选（正是本轮要堵的泄露路径），所以整版失效重算，而不是等 26 小时 TTL。
 * 快照里的 `其他` 桶是普通候选行（`name` = `STATS_OTHER_BUCKET_LABEL`，`id`/`image`
 * 为 null），v4 结构不需要扩容。
 */
export const STATS_SNAPSHOT_VERSION = 4;

/** 单个候选的公开字段（与前端 StatsCandidate 对齐，但服务端不依赖前端类型） */
export interface PublishedCandidate {
    name: string;
    id: number | null;
    image: string | null;
    count: number;
    /**
     * 显式「这是合并桶」标记（只有 `其他` 行为 true，真实候选不写这个字段）。
     *
     * 为什么不用 `name === '其他'` 判断：名字来自客户端，一个正 ID 的真实候选
     * 完全可以叫「其他」；靠字符串判断会把它误当成汇总行（不给名次、不计分母）。
     * 前端 `isOtherBucket()` 只认这个标记。
     */
    other?: true;
}

/** 形如 { [格子标签]: 候选列表 } */
export type StatsSlots = Record<string, PublishedCandidate[]>;

/** 抑制标记：整个模板都不发布票数 */
export interface SuppressedStats {
    suppressed: true;
    minContributors: number;
}

/** 统计接口的两种合法发布结果 */
export type StatsPublication = StatsSlots | SuppressedStats;

/**
 * 贡献者是否不足以发布。
 *
 * 用 `!(contributors >= N)` 而不是 `contributors < N`：NaN / undefined
 * （查询异常、字段缺失）也会落到「抑制」，宁可少给数据也不泄露。
 */
export function shouldSuppressStats(contributors: number): boolean {
    return !(contributors >= STATS_MIN_CONTRIBUTORS);
}

/**
 * 投票统计的聚合 SQL（读取端 `functions/api/stats` 与快照 Worker 共用）。
 *
 * 为什么放在 shared 里而不是各写一份：候选级抑制必须两边同口径，否则快照里
 * 会存下读取端认为该抑制的精确票数（再经 ROW 路径端出去），或者反过来把
 * 快照 Worker 已经抑制的候选在按需重算时又公开发布。共用同一条 SQL 是最省事
 * 的「不可能不同口径」。
 *
 * 口径（见文件头）：
 *   - 只算 `bangumi_id > 0` 的条目（与模板级门槛的谓词一致），且只算
 *     `hash_version` 属于「可发布队列」的行（见下面的分队列规则）；
 *   - **分队列计数、永不跨队列相加**：`hash_version = 1`（0008 之前的历史行）
 *     与 `hash_version = 2`（当前行）是两个独立的哈希命名空间。同一份摘要在两个
 *     版本里必然不同（8389b8b 换了前缀），把两列相加会把「同一个人」算成两个
 *     贡献者 —— 这正是 0008 要堵的漏洞。正确的合并方式是**取各队列的最大值**：
 *       contributors = MAX(u1, u2)
 *     v1 队列里 3 个不同哈希 = 3 个不同出网地址（与 0008 之前的口径一致），
 *     所以恢复 v1 不会把「1 人 + 1 假票」变成 3 人：两个队列各自独立过 k，
 *     跨队列永远不相加。
 *   - 候选的键是**Bangumi 实体**（`slot_label + item_category + bangumi_id`），
 *     不是客户端传来的名字：按名字分组时，两个不同 id 的同名实体（2 票 + 1 票）
 *     会被并成一组算作 3 票，于是那个只有 1 人的实体连它的 id/名字一起被发布，
 *     候选级抑制当场失效。反过来，同一个 id 换了写法（用户手改名字）会被拆成
 *     几组各自不足 k 而被过度抑制 —— 两个方向都不对，所以键必须是实体 id。
 *     名字/图片取组内 `MAX(...)`（服务端没有可信元数据可查，见 backlog 的 A 方案），
 *     因此同名不同 id 会各自成行、各自过门槛。
 *   - 每个候选的票数 = `MAX(各哈希队列的 COUNT(DISTINCT user_hash))`（**不是求和**）；
 *   - 票数 >= k 的候选按票数降序取前 `topPerSlot` 个；
 *   - 票数 < k 的候选不出现，按格子把票数合计成一个 `其他` 行；该行只在
 *     **合计 >= k 且桶内独立贡献者 >= k** 时出现（见下），且排在所在格子的最后
 *     （外层的 `ORDER BY is_other`）。两个数也都是「各队列先各自汇总、再取最大值」：
 *     `SUM` 只在单个哈希队列内做，跨队列只取 max，从不相加。
 *   - 桶为什么要两个条件：一个人可以在同一个格子里投多个候选（客户端能这么发，
 *     模板槽位也可能重名），`SUM(votes)` 会把同一个人按候选重复累加，于是
 *     「1 个人投了 3 个候选」能凑出 `其他: 3`，等于把「这一格只有 1 个人在投」
 *     换个说法讲出来。所以展示仍用合计（票数语义），准入额外要求
 *     `MAX(队列内独立贡献者) >= k`。两个数都从同一份「候选 × 用户」中间结果
 *     算出来，**不额外扫一遍表**。
 *
 * 为什么用「按 hash_version 分组后取 MAX」而不是硬编码 u1/u2：
 * 这样换到 `hash_version = 3` 时不需要再改一遍 SQL —— 每个版本天然是一个独立
 * 队列，新增队列只会参与 MAX，不可能被加进旧队列。
 *
 * 调用方只需 `.bind(templateId)`；`topPerSlot` 与 k 都在构造时以字面量写入
 * （两者都是本文件的常量，不是外部输入）。
 */
export function buildTemplateStatsSql(topPerSlot: number = STATS_TOP_PER_SLOT): string {
    return `
    WITH per_cand_user AS MATERIALIZED (
        -- 一次扫描就落到「候选 × 用户 × 哈希队列」粒度：同一队列里一个 user 一行，
        -- 因此后面的 COUNT(*) 就是该队列的 COUNT(DISTINCT user_hash)；同一个用户
        -- 投多个候选时会保留多行 —— 这正是下面 其他 桶要判「是不是同一个人凑出来
        -- 的」所需的原始信息。
        SELECT i.slot_label          AS slot,
               i.item_category       AS cat,
               i.bangumi_id          AS bid,
               s.user_hash           AS uh,
               s.hash_version        AS hv,
               MAX(i.character_name) AS cname,
               MAX(i.img_url)        AS img
        FROM saves s
        JOIN save_items i ON i.save_id = s.id
        WHERE s.template_id = ?
          AND i.bangumi_id IS NOT NULL AND i.bangumi_id > 0
          -- schema 允许 user_hash 为 NULL（早期行），GROUP BY 会为它留一组，
          -- 而 COUNT(*) 会把这一组算成一票 —— 那等于给候选凭空加一个贡献者。
          -- 旧的 COUNT(DISTINCT user_hash) 天然忽略 NULL，这里必须显式排除。
          AND s.user_hash IS NOT NULL
        GROUP BY i.slot_label, i.item_category, i.bangumi_id, s.user_hash, s.hash_version
    ),
    cand_cohort AS (
        -- 每个「候选 × 哈希队列」的独立贡献者数。**任何跨队列的相加都不允许**，
        -- 下一层只允许 MAX。
        SELECT slot, cat, bid, hv,
               MAX(cname) AS cname,
               MAX(img)   AS img,
               COUNT(*)   AS users
        FROM per_cand_user
        GROUP BY slot, cat, bid, hv
    ),
    agg AS (
        -- 按实体聚合（而不是按客户端给的名字）：同名不同 id 不能共用门槛。
        -- item_category 也在键里：character / subject 的 id 是两套命名空间。
        -- votes = 各哈希队列贡献者数的最大值，永不求和。
        SELECT slot, cat, bid,
               MAX(cname) AS cname,
               MAX(img)   AS img,
               MAX(users) AS votes
        FROM cand_cohort
        GROUP BY slot, cat, bid
    ),
    published AS (
        SELECT slot, cname, bid, img, votes
        FROM agg
        WHERE votes >= ${STATS_MIN_CONTRIBUTORS}
    ),
    ranked AS (
        SELECT slot, cname, bid, img, votes,
               ROW_NUMBER() OVER (PARTITION BY slot ORDER BY votes DESC, cname ASC) AS rn
        FROM published
    ),
    merged_cohort AS (
        -- 被抑制候选按「格子 × 队列」汇总：SUM 只在队列内部做。
        SELECT c.slot AS slot, c.hv AS hv, SUM(c.users) AS votes
        FROM cand_cohort c
        JOIN agg a ON a.slot = c.slot AND a.bid = c.bid AND a.cat IS c.cat
        WHERE a.votes < ${STATS_MIN_CONTRIBUTORS}
        GROUP BY c.slot, c.hv
    ),
    merged AS (
        SELECT slot, MAX(votes) AS votes
        FROM merged_cohort
        GROUP BY slot
    ),
    merged_users AS (
        -- 桶内独立贡献者：同一个 user 投多个被抑制候选只算一个人，且按队列分开数。
        SELECT p.slot AS slot, p.hv AS hv, COUNT(DISTINCT p.uh) AS contributors
        FROM per_cand_user p
        JOIN agg a ON a.slot = p.slot AND a.bid = p.bid AND a.cat IS p.cat
        WHERE a.votes < ${STATS_MIN_CONTRIBUTORS}
        GROUP BY p.slot, p.hv
    ),
    merged_users_pick AS (
        SELECT slot, MAX(contributors) AS contributors
        FROM merged_users
        GROUP BY slot
    )
    SELECT slot, cname, bid, img, votes, 0 AS is_other, rn AS ord
    FROM ranked
    WHERE rn <= ${topPerSlot}
    UNION ALL
    SELECT m.slot, '${STATS_OTHER_BUCKET_LABEL}' AS cname, NULL AS bid, NULL AS img, m.votes,
           1 AS is_other, 0 AS ord
    FROM merged m
    JOIN merged_users_pick u ON u.slot = m.slot
    WHERE m.votes >= ${STATS_MIN_CONTRIBUTORS}
      AND u.contributors >= ${STATS_MIN_CONTRIBUTORS}
    ORDER BY is_other ASC, slot ASC, ord ASC`;
}

/** 构造抑制响应（阈值来自常量，不信任调用方传值） */
export function suppressedStats(): SuppressedStats {
    return { suppressed: true, minContributors: STATS_MIN_CONTRIBUTORS };
}

/** 类型守卫：从快照/缓存里解析出来的对象是不是抑制标记 */
export function isSuppressedStats(value: unknown): value is SuppressedStats {
    return (
        typeof value === 'object' &&
        value !== null &&
        (value as { suppressed?: unknown }).suppressed === true
    );
}

/** 带版本号的快照：`{v, computedAt, slots}` 或 `{v, computedAt, suppressed:true}` */
export interface StatsSnapshot {
    v: typeof STATS_SNAPSHOT_VERSION;
    /**
     * 这段结果是用**什么时候的数据**算出来的（编码时刻，毫秒）。
     *
     * 用途只有一个：两个写入方（读端按需重算 / 快照 Worker 批量刷新）对同一行
     * `UPSERT` 时，用「谁算得更晚」决定谁赢，避免「更早开始、更晚落库」的结果把
     * 更新的结果盖掉（backlog P2）。读端不展示它、也不参与任何隐私判断。
     */
    computedAt?: number;
    slots?: StatsSlots;
    suppressed?: true;
    minContributors?: number;
}

/**
 * 把发布结果编码成可落库的快照。
 *
 * `computedAt` 默认取当前时刻（= 这段结果算出来的时间），由 `STATS_SNAPSHOT_UPSERT_SQL`
 * 用来拒绝「更旧的计算结果覆盖更新的结果」。测试里可以显式传时间戳。
 */
export function encodeStatsSnapshot(
    payload: StatsPublication,
    computedAt: number = Date.now(),
): StatsSnapshot {
    if (isSuppressedStats(payload)) {
        return {
            v: STATS_SNAPSHOT_VERSION,
            computedAt,
            suppressed: true,
            minContributors: STATS_MIN_CONTRIBUTORS,
        };
    }
    return { v: STATS_SNAPSHOT_VERSION, computedAt, slots: payload };
}

/**
 * 写统计快照的语句（读端与快照 Worker 共用）。
 *
 * 为什么要条件 UPSERT 而不是 `INSERT OR REPLACE`：两端都写同一个
 * `(template_id, period)` 行。Worker 是「先批量算、再批量落」——一个 8 个模板的
 * 批次算到一半时，读端可能已经用更新的数据算完并写入；随后这批**更早算出**的
 * 结果落库就把新结果盖掉了（下一次边缘缓存未命中就从 ROW 返回旧结果）。
 *
 * 判定依据是 payload 里的 `computedAt`（编码时刻）：只有当新写入不早于行里已有的
 * 计算时间时才覆盖。读端对未知版本本来就当 miss，所以「旧版本行没有 computedAt」
 * 被当作 0，任何一次新写入都能覆盖它。
 *
 * 残余风险：`Date.now()` 在 Pages 与 Worker 之间可能有毫秒级偏差；这只会让极小
 * 概率的「几乎同时」的两次计算顺序不分，不会退回「旧的一定能盖新的」。
 *
 * 坏行处理：自愈路径（读端发现坏行 → 重算 → 覆盖）必须永远能写进去，所以旧行的
 * 时间戳只有在这三个条件都成立时才参与比较，否则按 0：
 *   1. `json_valid` —— 否则 `json_extract` 会直接抛 `malformed JSON`（COALESCE 接不住）→ 503；
 *   2. `$.v` = 当前快照版本 —— 旧版本行读端本来就不认；
 *   3. 外层结构可解（`$.slots` 是对象，或 `suppressed = 1`）且 `$.computedAt` 是整数 ——
 *      `{v:4, slots: []}` 这类「合法 JSON 但结构坏」的行同样要被覆盖。
 */
export const STATS_SNAPSHOT_UPSERT_SQL = `
INSERT INTO statistics_cache (template_id, period, data, updated_at)
VALUES (?, ?, ?, ?)
ON CONFLICT(template_id, period) DO UPDATE SET
    data = excluded.data,
    updated_at = excluded.updated_at
WHERE CAST(
        -- 只信任「当前版本 + 外层结构可解 + computedAt 是整数」的旧行：
        -- 合法 JSON 但结构坏的行（例如 {v:4, slots: []}）或旧版本行，读端本来就会拒绝
        -- 它，若让它的时间戳参与比较，重算写回会更新 0 行、后续请求一直重算。
        CASE WHEN json_valid(statistics_cache.data)
                  AND CAST(json_extract(statistics_cache.data, '$.v') AS INTEGER) = ${STATS_SNAPSHOT_VERSION}
                  AND json_type(statistics_cache.data, '$.computedAt') = 'integer'
                  AND (json_type(statistics_cache.data, '$.slots') = 'object'
                       OR json_extract(statistics_cache.data, '$.suppressed') = 1)
             THEN json_extract(statistics_cache.data, '$.computedAt')
             ELSE 0 END AS INTEGER)
   <= CAST(
        CASE WHEN json_valid(excluded.data)
                  AND json_type(excluded.data, '$.computedAt') = 'integer'
             THEN json_extract(excluded.data, '$.computedAt')
             ELSE 0 END AS INTEGER)
`;

/**
 * 解析落库的快照。
 *
 * 返回 null 表示「不是当前版本的快照」（升级前的裸对象、JSON 损坏、结构不对），
 * 调用方必须当作 miss 重算，绝不能把旧内容当发布结果端出去。
 */
export function decodeStatsSnapshot(raw: unknown): StatsPublication | null {
    if (typeof raw !== 'object' || raw === null) return null;

    const snapshot = raw as Partial<StatsSnapshot>;
    if (snapshot.v !== STATS_SNAPSHOT_VERSION) return null;

    if (snapshot.suppressed === true) return suppressedStats();

    const slots = snapshot.slots;
    if (typeof slots !== 'object' || slots === null || Array.isArray(slots)) return null;

    return slots as StatsSlots;
}
