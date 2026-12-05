// bangumi-anime-grid character version

// 从 POST /v0/search/characters 返回的数据类型
export interface BgmCharacterSearchResultItem {
    id: number;
    name: string;
    relation: string;
    actors: {
        name: string;
    }[];
    images: {
        small: string;
        grid: string;
        large: string;
        medium: string;
    };
}

export interface BgmSubjectSearchResultItem {
    id: number;
    name: string;
    name_cn: string;
    date?: string; // e.g. "2023-09-29"
    platform?: string; // e.g. "TV", "漫画", "小说", "游戏"
    type?: number; // 2=Anime, 1=Book, 4=Game
    rank?: number;
    score?: number;
    images: {
        small: string;
        grid: string;
        large: string;
        medium: string;
        common: string;
    };
}

export interface BgmPersonSearchResultItem {
    id: number;
    name: string;
    type: number; // 1 = Individual, 2 = Corp, etc.
    images: {
        small: string;
        grid: string;
        large: string;
        medium: string;
    };
    career?: string[];
}

export type BgmSearchResultItem = BgmCharacterSearchResultItem | BgmSubjectSearchResultItem | BgmPersonSearchResultItem;

export interface ExportTemplateConfig {
    cols: number;
    creator?: string;
    filler?: string;
}

// 角色详情数据类型
export interface GridItemCharacter {
    id: number | string;
    name: string;
    image?: string; // Legacy Base64 or URL (Deprecated for Base64, use imageId)
    imageId?: string; // Pointer to ImagePool (UUID)
    // V3 Analytics Data
    bangumiId?: number;
    category?: 'character' | 'subject' | 'person' | 'custom';
    subjectType?: string; // e.g. 'anime', 'game'
}

// 格子数据类型
export interface GridItem {
    label: string;
    character?: GridItemCharacter;
}
// 统计数据类型
export interface StatsCandidate {
    /** Bangumi 实体 id；候选级抑制的 `其他` 合并桶没有 id（null） */
    id: string | number | null;
    name: string;
    /** 封面图；`其他` 合并桶没有图片（null） */
    image: string | null;
    /**
     * 票数。真实候选 = 投它的独立贡献者数；`其他` 合并桶 = 被合并候选的票数**合计**
     * （不是人数），口径见 shared/stats-publish.ts。
     */
    count: number;
    /**
     * 显式「这是合并桶」标记（服务端只给 `其他` 行写）。
     *
     * 判断桶**只能用这个字段**：名字来自客户端，一个正 ID 的真实候选完全可以叫
     * 「其他」，靠字符串判断会把它当成汇总行（不给名次、不计分母）。
     */
    other?: true;
}

/**
 * 统计接口的**对外缓存版本**（拼进请求 URL 的 `v` 参数）。
 *
 * 为什么需要：边缘缓存键已经带 `STATS_SNAPSHOT_VERSION`，但浏览器缓存的是**请求
 * URL**。发布口径变化时 URL 不变，用户浏览器里那份 300 秒的旧响应（可能带着 1~2 票
 * 候选的精确票数）在有效期内仍会被直接用掉。把版本号拼进 URL 就等于换了一个缓存键。
 *
 * 必须与 `shared/stats-publish.ts` 的 `STATS_SNAPSHOT_VERSION` 一致 —— `src/` 不能
 * import `shared/`（tsconfig.app 只覆盖 src、vite 只有 `~` 别名），
 * 由 `tests/stats-other-bucket-order.test.ts` 守着两边相等。
 */
export const STATS_API_VERSION = 4;

/**
 * 候选级抑制的合并桶标签。
 *
 * 必须与 `shared/stats-publish.ts` 的 `STATS_OTHER_BUCKET_LABEL` 一致（前端无法
 * 直接 import shared/：tsconfig.app 只覆盖 src/，vite 也只有 `~` 一个别名）。
 * 两边用 `tests/stats-other-bucket-order.test.ts` 守住，不能只改一边。
 */
export const STATS_OTHER_BUCKET_LABEL = '其他';

/** 这个候选是不是 `其他` 合并桶（只认服务端写的显式标记，不认名字） */
export function isOtherBucket(candidate: Pick<StatsCandidate, 'other'>): boolean {
    return candidate.other === true;
}

/**
 * 参与人数不足时的抑制标记：整个模板都不返回票数。
 * 与 shared/stats-publish.ts 的阈值一致，字段也相同。
 */
export interface SuppressedStats {
    suppressed: true;
    minContributors: number;
}

/**
 * 统计接口响应：正常时是「格子标签 → 候选列表」；
 * 模板贡献者少于门槛时只有抑制标记（防止精确票数反推出个人选择）。
 */
export type StatsResponse = Record<string, StatsCandidate[]> | SuppressedStats;

/** 类型守卫：区分抑制标记与正常的格子映射 */
export function isSuppressedStats(value: unknown): value is SuppressedStats {
    return (
        typeof value === 'object' &&
        value !== null &&
        (value as { suppressed?: unknown }).suppressed === true
    );
}
