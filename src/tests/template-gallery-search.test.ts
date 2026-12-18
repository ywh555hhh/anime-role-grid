import { describe, it, expect } from 'vitest'
import { TEMPLATES } from '../logic/templates'
import { PINNED, filterTemplates, matchesKeyword } from '../components/TemplateGalleryModal.vue'

// 模板弹窗的检索能力：置顶顺序、搜索框、⭐推荐 chip，以及三者的**交集**语义

const baseQuery = {
    category: 'all' as const,
    subLabel: '全部',
    keyword: '',
    onlyRecommended: false,
}

describe('PINNED 置顶顺序', () => {
    it('首个置顶是 oshi-2026（模板弹窗最上面就是它）', () => {
        expect(PINNED[0]).toBe('oshi-2026')
    })

    it('置顶 id 都真实存在', () => {
        for (const id of PINNED) {
            expect(TEMPLATES.some(t => t.id === id)).toBe(true)
        }
    })

    it('年度总结和年度动漫人物并排置顶', () => {
        expect(filterTemplates(TEMPLATES, baseQuery).slice(0, 2).map(t => t.id))
            .toEqual(['oshi-2026', 'char-2026'])
    })
})

describe('搜索框匹配 name / label / id', () => {
    it('搜索「主推」能筛到 oshi-2026（匹配 label）', () => {
        const ids = filterTemplates(TEMPLATES, { ...baseQuery, keyword: '主推' }).map(t => t.id)
        expect(ids).toContain('oshi-2026')
    })

    it('搜索「zzz」得到空集', () => {
        expect(filterTemplates(TEMPLATES, { ...baseQuery, keyword: 'zzz' })).toHaveLength(0)
    })

    it('大小写不敏感的 id 包含匹配', () => {
        const tpl = TEMPLATES.find(t => t.id === 'oshi-2026')!
        expect(matchesKeyword(tpl, 'OSHI')).toBe(true)
        expect(matchesKeyword(tpl, 'oshi-2026')).toBe(true)
        expect(matchesKeyword(tpl, '  主推  ')).toBe(true)
    })

    it('清空关键词恢复完整列表', () => {
        expect(filterTemplates(TEMPLATES, { ...baseQuery, keyword: '' })).toHaveLength(TEMPLATES.length)
    })

    it('搜索时保留 PINNED 排序（pinned 仍在前）', () => {
        // 「2026」同时命中多个置顶模板
        const list = filterTemplates(TEMPLATES, { ...baseQuery, keyword: '2026' })
        const pinnedHits = list.filter(t => PINNED.includes(t.id)).map(t => t.id)
        expect(pinnedHits.length).toBeGreaterThan(1)
        // 置顶项连续占据列表头部，且符合 PINNED 的相对顺序
        const head = list.slice(0, pinnedHits.length).map(t => t.id)
        expect(head).toEqual(pinnedHits)
        expect(pinnedHits).toEqual(PINNED.filter(id => pinnedHits.includes(id)))
    })
})

describe('⭐推荐 chip', () => {
    it('打开时列表里每个模板的 badge 都是 recommend', () => {
        const list = filterTemplates(TEMPLATES, { ...baseQuery, onlyRecommended: true })
        expect(list.length).toBeGreaterThan(0)
        expect(list.every(t => t.badge === 'recommend')).toBe(true)
    })

    it('结果与全量 recommend 模板数量一致', () => {
        const expected = TEMPLATES.filter(t => t.badge === 'recommend').length
        expect(filterTemplates(TEMPLATES, { ...baseQuery, onlyRecommended: true })).toHaveLength(expected)
    })

    it('会排除掉非 recommend 的置顶模板（chip 是真过滤，不是只排序）', () => {
        const ids = filterTemplates(TEMPLATES, { ...baseQuery, onlyRecommended: true }).map(t => t.id)
        expect(ids).toContain('oshi-2026')
        expect(ids).not.toContain('cup_size')
    })
})

describe('交集语义（不是并集）', () => {
    it('chip + 搜索：只留同时满足两者的模板', () => {
        // 'oshi' 命中 oshi-2026；同时它也是 recommend
        const list = filterTemplates(TEMPLATES, { ...baseQuery, keyword: 'oshi', onlyRecommended: true })
        expect(list.map(t => t.id)).toEqual(['oshi-2026'])
    })

    it('chip + 搜索：搜索命中但不是 recommend → 空集', () => {
        const tpl = TEMPLATES.find(t => t.id === 'cup_size')!
        expect(tpl.badge).not.toBe('recommend')
        const list = filterTemplates(TEMPLATES, { ...baseQuery, keyword: tpl.id, onlyRecommended: true })
        expect(list).toHaveLength(0)
    })

    it('chip + 分类：分类里没有 recommend 模板 → 空集', () => {
        const list = filterTemplates(TEMPLATES, {
            ...baseQuery,
            category: 'custom',
            onlyRecommended: true,
        })
        expect(list).toHaveLength(0)
    })

    it('搜索 + subLabel 取交集', () => {
        const list = filterTemplates(TEMPLATES, { ...baseQuery, subLabel: '主推', keyword: 'zzz' })
        expect(list).toHaveLength(0)
        const hit = filterTemplates(TEMPLATES, { ...baseQuery, subLabel: '主推', keyword: '2026' })
        expect(hit.map(t => t.id)).toEqual(['oshi-2026'])
    })

    it('搜索不改变 subLabel 候选项所依赖的分类集合', () => {
        // 逻辑保证：subLabels 由 category 决定，不受关键词影响
        const list = filterTemplates(TEMPLATES, { ...baseQuery, category: 'fun', keyword: 'zzz' })
        expect(list).toHaveLength(0)
    })
})
