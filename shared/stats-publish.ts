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

/** 发布门槛：独立贡献者少于这个数就抑制整个模板的统计（k-匿名，k=3） */
export const STATS_MIN_CONTRIBUTORS = 3;

/** 快照 payload 版本；读端只认这个值，旧格式触发重算 */
export const STATS_SNAPSHOT_VERSION = 2;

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

/** v2 快照：`{v:2, slots}` 或 `{v:2, suppressed:true}` */
export interface StatsSnapshotV2 {
    v: typeof STATS_SNAPSHOT_VERSION;
    slots?: StatsSlots;
    suppressed?: true;
    minContributors?: number;
}

/** 把发布结果编码成可落库的 v2 快照 */
export function encodeStatsSnapshot(payload: StatsPublication): StatsSnapshotV2 {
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
 * 返回 null 表示「不是 v2 快照」（升级前的裸对象、JSON 损坏、结构不对），
 * 调用方必须当作 miss 重算，绝不能把旧内容当发布结果端出去。
 */
export function decodeStatsSnapshot(raw: unknown): StatsPublication | null {
    if (typeof raw !== 'object' || raw === null) return null;

    const snapshot = raw as Partial<StatsSnapshotV2>;
    if (snapshot.v !== STATS_SNAPSHOT_VERSION) return null;

    if (snapshot.suppressed === true) return suppressedStats();

    const slots = snapshot.slots;
    if (typeof slots !== 'object' || slots === null || Array.isArray(slots)) return null;

    return slots as StatsSlots;
}
