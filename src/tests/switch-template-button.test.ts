import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 「切换模板」按钮的视觉等级与行为契约（2026-12-09 人工验收后重做）。
 *
 * 两条都是真实发生过的 bug：
 *   1. 它曾经只是页面顶部一个 14px 小按钮 —— 手机用户从下往上滚到操作栏时
 *      那里根本没有「切模板」，于是"怎么换模板"成了找不到的功能
 *   2. 点它会先走热门推荐 —— 用户点「切换模板」，大概率先看到「热门推荐」
 *      而不是画廊，还得再点「更多」才到
 */
const read = (p: string) => readFileSync(resolve(__dirname, p), 'utf8').replace(/\r\n/g, '\n')

/** 去掉整行注释：注释里会提到历史实现（比如"以前包着热门推荐"），那不是现役代码 */
const stripComments = (src: string) =>
    src
        .split('\n')
        .filter((l) => !l.trim().startsWith('//'))
        .join('\n')

describe('「切换模板」按钮', () => {
    const actionButtons = read('../components/GridActionButtons.vue')

    it('在操作栏最上方，且在「保存高清图片」之前', () => {
        const switchIdx = actionButtons.indexOf('切换模板')
        const saveIdx = actionButtons.indexOf('保存高清图片')
        expect(switchIdx).toBeGreaterThan(-1)
        expect(saveIdx).toBeGreaterThan(-1)
        expect(switchIdx).toBeLessThan(saveIdx)
    })

    it('与主按钮同视觉级别：满宽 + text-lg + 大号描边按钮类', () => {
        expect(actionButtons).toContain('w-full btn-outline-primary-lg')
        // 主按钮仍是实心，两者靠「实心 vs 描边」区分意图
        expect(actionButtons).toContain('w-full btn-primary text-lg')
    })

    it('右侧显示当前模板名（既是入口也是状态指示器）', () => {
        expect(actionButtons).toContain('templateName')
        expect(actionButtons).toContain('truncate')
        expect(actionButtons).toContain('i-carbon-chevron-right')
    })

    it('点击触发 open-gallery 事件', () => {
        expect(actionButtons).toContain("emit('open-gallery')")
    })
})

describe('「切换模板」必须直奔画廊，不被热门推荐劫持', () => {
    for (const page of ['../pages/Home.vue', '../pages/ViewTemplate.vue'] as const) {
        it(`${page} 的 handleOpenGallery 里不再包热门推荐`, () => {
            const src = read(page)
            const start = src.indexOf('function handleOpenGallery')
            expect(start).toBeGreaterThan(-1)
            const body = stripComments(src.slice(start, src.indexOf('\n}', start)))
            expect(body).toContain('TemplateGalleryModal')
            expect(body).not.toContain('tryShowTrending')
        })
    }

    it('热门推荐仍然会自动弹（入场策略没被这次改动破坏）', () => {
        expect(read('../pages/Home.vue')).toContain('tryShowTrending()')
    })
})
