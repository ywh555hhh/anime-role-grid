// @vitest-environment node
/**
 * `其他` 汇总桶在前端的三个约束（O5）
 *
 * 背景：候选级抑制把「不足 k 的候选」按格子合并成一个 `其他`，它的 `count` 是
 * **被合并候选的票数合计**，完全可能高于某个真实候选。它不是一个名次：不能参与
 * `slice(0, 3)`、不能当进度条分母、也不能因为「只有它」而让整块消失。
 *
 * 1. **只认服务端写的 `other: true` 标记**：名字来自客户端，一个正 ID 的真实候选
 *    完全可以叫「其他」，靠字符串判断会把它当成汇总行（去掉名次、不计分母）。
 * 2. **拆分**：`buildStatsSlotView` 返回 `ranked`（参与排名）与 `other`（汇总桶），
 *    分母 `topCount` 只取 `ranked[0]`。
 * 3. **只剩桶时也要显示**：`ranked` 为空、`other` 存在 → 组件据此渲染汇总行，
 *    而不是整块消失。
 *
 * 反向守卫：把 `isOtherBucket` 改回 `name === '其他'`，则「真实候选叫其他」与
 * 「只有桶」两条用例变红。
 */
import { describe, expect, it } from 'vitest'
import { buildStatsSlotView } from '../src/logic/statsOrder'
import {
    STATS_OTHER_BUCKET_LABEL as CLIENT_LABEL,
    isOtherBucket,
    type StatsCandidate,
} from '../src/types'
import { STATS_OTHER_BUCKET_LABEL as SERVER_LABEL } from '../shared/stats-publish'

const cand = (name: string, count: number, extra: Partial<StatsCandidate> = {}): StatsCandidate => ({
    name,
    id: 1,
    image: null,
    count,
    ...extra,
})

const bucket = (count: number): StatsCandidate => ({
    name: CLIENT_LABEL,
    id: null,
    image: null,
    count,
    other: true,
})

describe('其他 汇总桶的前端口径', () => {
    it('前端与服务端的桶标签一致，且桶只认 `other` 标记', () => {
        expect(CLIENT_LABEL).toBe(SERVER_LABEL)

        expect(isOtherBucket({ other: true })).toBe(true)
        expect(isOtherBucket({ other: undefined })).toBe(false)
    })

    it('主用例：51 个达标候选 + 1 个高票桶 → 前 3 名不含桶，分母不含桶', () => {
        // 服务端每格最多下发 50 个达标候选 + 1 个桶；这里直接给 51 个达标候选
        // 覆盖「上限边界也能正确处理」。
        const ranked = Array.from({ length: 51 }, (_, index) =>
            cand(`角色 ${String(index + 1).padStart(2, '0')}`, 100 - index),
        )
        // 桶的 count 故意设成远高于所有真实候选
        const view = buildStatsSlotView([...ranked, bucket(9999)])

        expect(view.ranked).toHaveLength(51)
        expect(view.ranked.slice(0, 3).map((c) => c.name)).toEqual(['角色 01', '角色 02', '角色 03'])
        expect(view.ranked.slice(0, 3).some((c) => isOtherBucket(c))).toBe(false)
        // 分母取真实候选的最高票，桶的 9999 不参与
        expect(view.topCount).toBe(100)
        expect(view.other?.count).toBe(9999)
        // 桶固定排在名次列表的最后（不在 ranked 里）
        expect(view.ranked[view.ranked.length - 1].name).toBe('角色 51')
    })

    it('桶是唯一内容时 → ranked 为空、other 存在（组件据此渲染汇总行，不是空白）', () => {
        const view = buildStatsSlotView([bucket(3)])

        expect(view.ranked).toEqual([])
        expect(view.other).toEqual(bucket(3))
        expect(view.topCount).toBe(0)
        expect(view.totalVotes).toBe(3)
    })

    it('真实候选名叫「其他」但没有标记 → 仍参与排名（不能靠名字识别）', () => {
        const view = buildStatsSlotView([cand(CLIENT_LABEL, 5, { id: 424242 }), cand('角色 B', 9)])

        expect(view.ranked.map((c) => c.name)).toEqual(['角色 B', CLIENT_LABEL])
        expect(view.other).toBeNull()
        expect(view.topCount).toBe(9)
    })

    it('总票数把桶的合计算进去（展示用），但分母不算', () => {
        const view = buildStatsSlotView([cand('角色 A', 3), bucket(7)])

        expect(view.totalVotes).toBe(10)
        expect(view.topCount).toBe(3)
    })
})
