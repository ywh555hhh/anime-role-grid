// @vitest-environment node
/**
 * `其他` 合并桶在前端的两个约束
 *
 * 背景（PR #12 的 O2 自审）：候选级抑制把「票数不足 k 的候选」按格子合并成一个
 * `其他` 桶，它的 `count` 是**被合并候选的票数合计**，完全可能高于某个真实候选。
 *
 * 1. 服务端保证 `其他` 排在所在格子最后；但 `TemplateStats.vue` 会重新排序，
 *    只按 `count` 降序就会把合并桶排到人名前面（看起来像「有个人叫其他」，
 *    也会把真实候选挤下去）。所以前端排序必须复用 `sortStatsCandidates`。
 * 2. 前端认这个桶靠名字 `其他`，而 `shared/` 不能直接 import 进 `src/`
 *    （tsconfig.app 只覆盖 src/，vite 只有 `~` 一个别名），于是标签被写了两份。
 *    这里断言两边一致，防止只改一边导致前端再也认不出合并桶。
 */
import { describe, expect, it } from 'vitest'
import { sortStatsCandidates } from '../src/logic/statsOrder'
import { STATS_OTHER_BUCKET_LABEL as CLIENT_LABEL, isOtherBucket } from '../src/types'
import { STATS_OTHER_BUCKET_LABEL as SERVER_LABEL } from '../shared/stats-publish'

const cand = (name: string, count: number) => ({
    name,
    id: null,
    image: null,
    count,
})

describe('其他 合并桶的前端口径', () => {
    it('前端与服务端的桶标签一致（不能只改一边）', () => {
        expect(CLIENT_LABEL).toBe(SERVER_LABEL)
        expect(isOtherBucket({ name: SERVER_LABEL })).toBe(true)
        expect(isOtherBucket({ name: '角色 A' })).toBe(false)
    })

    it('合并桶的 count 再高也排在真实候选之后', () => {
        const sorted = sortStatsCandidates([
            cand(CLIENT_LABEL, 9),
            cand('角色 A', 3),
            cand('角色 B', 5),
        ])

        expect(sorted.map((c) => c.name)).toEqual(['角色 B', '角色 A', CLIENT_LABEL])
    })

    it('真实候选之间仍按票数降序，且不改入参数组', () => {
        const input = [cand('角色 A', 3), cand('角色 B', 7)]
        const snapshot = [...input]

        expect(sortStatsCandidates(input).map((c) => c.name)).toEqual(['角色 B', '角色 A'])
        expect(input).toEqual(snapshot)
    })
})
