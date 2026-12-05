import { isOtherBucket, type StatsCandidate } from '~/types'

/**
 * 候选排序：票数降序，`其他` 合并桶固定最后。
 *
 * 为什么要前端再排一次：服务端已经按这个顺序返回（`other` 行排在所在格子最后），
 * 但 `TemplateStats.vue` 会把候选重新排一遍。如果只按 `count` 降序，`其他` 的
 * `count` 是「被合并候选的票数合计」，完全可能比某个真实候选高 —— 于是合并桶
 * 会被排到人名前面，看起来像「有个人叫其他」，也会把真实候选挤到第二行。
 * 所以排序必须把 `其他` 钉死在最后，口径与服务端一致。
 *
 * 返回新数组，不改入参（候选列表来自响应对象，其他地方可能还在用）。
 */
export function sortStatsCandidates(candidates: StatsCandidate[]): StatsCandidate[] {
    return [...candidates].sort((a, b) => {
        const aOther = isOtherBucket(a) ? 1 : 0
        const bOther = isOtherBucket(b) ? 1 : 0
        if (aOther !== bOther) return aOther - bOther
        return (b.count || 0) - (a.count || 0)
    })
}
