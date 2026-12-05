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
    count: number;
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
