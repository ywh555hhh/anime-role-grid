import { describe, it, expect } from 'vitest'
import { TEMPLATES } from '../logic/templates'

// 「2026 主推」模板 —— 15 格年度评奖表
// 用户给的清单是逐字固定的，'最童' 是刻意的梗，不允许改名

const EXPECTED_ITEMS = [
    '神作', '最佳原创', '最佳续作', '最搞笑', '最催泪',
    '最佳轻改', '最佳漫改', '最佳剧场版', '最佳音乐', '最佳画风',
    '最失望', '最意外', '最小众宝藏', '最烧心', '最童',
]

// 自定义模板是循环生成的（1x1 .. 5x6 共 30 个），静态数组里没有它们的字面量
const CUSTOM_COUNT = 5 * 6
const STATIC_TEMPLATE_COUNT = 118

const isCustom = (id: string) => id.startsWith('custom_')

describe('2026 主推模板', () => {
    const tpl = TEMPLATES.find(t => t.id === 'oshi-2026')

    it('存在，且 id 唯一', () => {
        expect(tpl).toBeDefined()
        expect(TEMPLATES.filter(t => t.id === 'oshi-2026')).toHaveLength(1)
    })

    it('基本字段正确', () => {
        expect(tpl!.name).toBe('2026 主推 (15 格)')
        expect(tpl!.category).toBe('fun')
        expect(tpl!.label).toBe('主推')
        expect(tpl!.badge).toBe('recommend')
        expect(tpl!.cols).toBe(5)
        expect(tpl!.defaultTitle).toBe('我的 2026 年度主推')
    })

    it('格子数 15，且能被 cols 整除（5 列 x 3 行）', () => {
        expect(tpl!.items).toHaveLength(15)
        expect(tpl!.items.length % tpl!.cols).toBe(0)
        expect(tpl!.items.length / tpl!.cols).toBe(3)
    })

    it('15 个奖项名与清单逐个相等、顺序不变', () => {
        expect(tpl!.items).toEqual(EXPECTED_ITEMS)
    })

    it('「最童」必须原样保留（是梗，不是笔误）', () => {
        expect(tpl!.items).toContain('最童')
        expect(tpl!.items).not.toContain('最童真')
        expect(tpl!.items).not.toContain('最治愈')
    })

    it('所有模板 id 唯一', () => {
        const ids = TEMPLATES.map(t => t.id)
        expect(new Set(ids).size).toBe(ids.length)
    })

    it('模板数量没被误删：静态 118 + 1，加 30 个自定义', () => {
        const staticCount = TEMPLATES.filter(t => !isCustom(t.id)).length
        expect(staticCount).toBe(STATIC_TEMPLATE_COUNT + 1)
        expect(TEMPLATES.filter(t => isCustom(t.id))).toHaveLength(CUSTOM_COUNT)
        expect(TEMPLATES).toHaveLength(STATIC_TEMPLATE_COUNT + 1 + CUSTOM_COUNT)
    })

    it('筛选器数据源：fun 分类 + 主推 label + recommend badge 都能命中', () => {
        // TemplateGalleryModal.vue:62-92 是数据驱动的筛法：
        //   categoryTemplates -> TEMPLATES.filter(t => t.category === activeCategory)
        //   subLabels        -> Set(t.label) 后渲染成筛选按钮
        const funTemplates = TEMPLATES.filter(t => t.category === 'fun')
        expect(funTemplates.some(t => t.id === 'oshi-2026')).toBe(true)

        const labels = ['全部', ...new Set(TEMPLATES.filter(t => t.category === 'fun').map(t => t.label))]
        expect(labels).toContain('主推')

        const byLabel = funTemplates.filter(t => t.label === '主推')
        expect(byLabel.map(t => t.id)).toEqual(['oshi-2026'])

        expect(TEMPLATES.filter(t => t.badge === 'recommend').map(t => t.id)).toContain('oshi-2026')
    })
})
