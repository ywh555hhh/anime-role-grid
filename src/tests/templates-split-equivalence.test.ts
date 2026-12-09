/**
 * 模板拆分等价性测试（E1）
 * ========================
 *
 * `src/logic/templates.ts`（1549 行单文件）被拆成 `src/logic/templates/*.ts` 之后，
 * 对外的 `TEMPLATES` 必须**逐字段、逐顺序**与拆分前一致。基线是拆分前用
 * `JSON.stringify(TEMPLATES)` 直接导出的快照：`fixtures/templates-baseline.json`。
 *
 * 为什么用整份快照而不是「挑几个断言」：
 * 拆分只是搬家，任何 id/name/label/cols/items/defaultTitle/hot/badge 的丢失、
 * 任何次序变化都是回归。全量深比较是唯一能保证「看不到的回归」不漏的办法。
 *
 * 数字：静态 119 + 生成式自定义 30 = 149。
 * `oshi-2026` 已在 12-9-feature 灰版分支上合入（落在 `templates/fun.ts`），
 * 所以基线从 118 显式升到 119 —— 这次数量变化是**有意的一次**，快照同步重录。修改。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TEMPLATES } from '../logic/templates'
import { PURE_TEMPLATES } from '../logic/templates/pure'
import { CHARACTER_TEMPLATES } from '../logic/templates/character'
import { WORK_TEMPLATES } from '../logic/templates/work'
import { RELATION_TEMPLATES } from '../logic/templates/relation'
import { FUN_TEMPLATES } from '../logic/templates/fun'
import { NSFW_TEMPLATES } from '../logic/templates/nsfw'
import { LIFE_TEMPLATES } from '../logic/templates/life'
import { NEW_2025_TEMPLATES } from '../logic/templates/new2025'
import { TROPES_TEMPLATES } from '../logic/templates/tropes'
import { buildCustomTemplates } from '../logic/templates/custom'

const baseline: unknown = JSON.parse(
    readFileSync(resolve(process.cwd(), 'src/tests/fixtures/templates-baseline.json'), 'utf8')
)

describe('templates 拆分后与拆分前完全等价', () => {
    it('整体深比较：149 个模板，字段与顺序全等', () => {
        expect(TEMPLATES).toHaveLength(149)
        expect(TEMPLATES).toEqual(baseline)
    })

    it('id 序列逐个一致（顺序就是用户在画廊里看到的次序）', () => {
        const expected = (baseline as { id: string }[]).map((t) => t.id)
        expect(TEMPLATES.map((t) => t.id)).toEqual(expected)
    })

    it('没有重复 id', () => {
        const ids = TEMPLATES.map((t) => t.id)
        expect(new Set(ids).size).toBe(ids.length)
    })

    it('分片拼起来正好等于 TEMPLATES：静态 119 + 自定义 30', () => {
        const slices = [
            PURE_TEMPLATES,
            CHARACTER_TEMPLATES,
            WORK_TEMPLATES,
            RELATION_TEMPLATES,
            FUN_TEMPLATES,
            NSFW_TEMPLATES,
            LIFE_TEMPLATES,
            NEW_2025_TEMPLATES,
            TROPES_TEMPLATES,
        ]
        const staticCount = slices.reduce((n, s) => n + s.length, 0)
        expect(staticCount).toBe(119) // 118 + oshi-2026（12-9-feature 合入）数；oshi-2026 合入后为 119
        expect(buildCustomTemplates()).toHaveLength(30)
        expect(TEMPLATES).toEqual([...slices.flat(), ...buildCustomTemplates()])
    })
})
