import { isOtherBucket, type StatsCandidate } from '~/types'

/** 一个格子的展示视图：名次列表（不含桶）+ 汇总桶 + 分母/总票数 */
export interface StatsSlotView {
    /** 参与排名的真实候选，票数降序 */
    ranked: StatsCandidate[]
    /** `其他` 合并桶（最多一个）；只在合计 >= k 时才由服务端下发 */
    other: StatsCandidate | null
    /** 进度条分母：**取不到桶**（桶不是名次，它的 count 是合计） */
    topCount: number
    /** 该格子总票数（含桶的合计，用于「总票数」展示） */
    totalVotes: number
}

/**
 * 按「名次候选 + 汇总桶」拆一个格子的候选。
 *
 * 为什么要拆：`其他` 的 `count` 是「被合并候选的票数合计」，完全可能比某个真实
 * 候选高。只要它参与排序/`slice(0, 3)`/分母，就会出现「合并桶被顶到第一名」
 * 「进度条超过 100%」「桶把第三个真实候选挤掉」这些错误展示。
 *
 * 桶的识别只认服务端写的 `other: true` 标记（`isOtherBucket`），不认名字 ——
 * 一个正 ID 的真实候选完全可以叫「其他」。
 */
export function buildStatsSlotView(candidates: StatsCandidate[]): StatsSlotView {
    const ranked: StatsCandidate[] = []
    let other: StatsCandidate | null = null

    for (const candidate of candidates) {
        if (isOtherBucket(candidate)) other = candidate
        else ranked.push(candidate)
    }

    ranked.sort((a, b) => (b.count || 0) - (a.count || 0))

    return {
        ranked,
        other,
        topCount: ranked[0]?.count ?? 0,
        totalVotes: candidates.reduce((sum, candidate) => sum + (candidate.count || 0), 0),
    }
}
