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
 * 抑制的粒度：整个模板。贡献者少于 `STATS_MIN_CONTRIBUTORS` 时不发布任何格子
 * 的票数，只返回 `{ suppressed: true, minContributors }`。单个格子的小分母
 * （例如某格只有 1 票）在模板整体达到阈值时不会单独暴露「谁投的」，
 * 因为响应里没有参与者身份，只有聚合票数。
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
 * 快照 payload 版本；读端只认这个值，旧格式触发重算。
 *
 * 3：贡献者/票数只算 `hash_version = SAVE_HASH_VERSION`。旧快照可能把跨版本的
 * 同一人算了两次，必须让它们全部失效重算，而不是按 26 小时 TTL 继续服务。
 */
export const STATS_SNAPSHOT_VERSION = 3;

/** 单个候选的公开字段（与前端 StatsCandidate 对齐，但服务端不依赖前端类型） */
export interface PublishedCandidate {
    name: string;
    id: number | null;
    image: string | null;
    count: number;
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

/** 带版本号的快照：`{v, slots}` 或 `{v, suppressed:true}` */
export interface StatsSnapshot {
    v: typeof STATS_SNAPSHOT_VERSION;
    slots?: StatsSlots;
    suppressed?: true;
    minContributors?: number;
}

/** 把发布结果编码成可落库的快照 */
export function encodeStatsSnapshot(payload: StatsPublication): StatsSnapshot {
    if (isSuppressedStats(payload)) {
        return {
            v: STATS_SNAPSHOT_VERSION,
            suppressed: true,
            minContributors: STATS_MIN_CONTRIBUTORS,
        };
    }
    return { v: STATS_SNAPSHOT_VERSION, slots: payload };
}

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
