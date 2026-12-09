import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import GridPageShell from '~/components/GridPageShell.vue'
import { resolveDisplayTitle, usePageShellTitle, UNTITLED_TEMPLATE } from '~/logic/displayTitle'
import { useGridStore } from '~/stores/gridStore'

/**
 * 页面壳守卫（refactor/page-shell）
 *
 * 目标不是"看起来一致"，是**只有一套机制**：
 *  1. 渲染页的弹窗走 modalStore 队列，不再有本地 showXxx ref；
 *  2. 两页都通过 modalStore.openModal 开弹窗；
 *  3. 两页的差异（统计区 / 应援小贴士）只由 props 决定；
 *  4. 首页独有的按钮只能从 #extra-actions 插槽进来，不许写进壳里。
 *
 * 说明：这里用源码守卫 + 挂载守卫双保险。GridEditor 依赖 cropperjs / mp4-muxer 等
 * 浏览器 API，挂载时用一个"只透出 #extra-actions 具名插槽"的假组件替身，
 * 这样断言的是**壳自己的分支逻辑**，不牵扯编辑器内部。
 */

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')
const homeSrc = () => read('pages/Home.vue')
const viewSrc = () => read('pages/ViewTemplate.vue')
const shellSrc = () => read('components/GridPageShell.vue')

/** 只渲染 #extra-actions 具名插槽的 GridEditor 替身 */
const GridEditorStub = defineComponent({
    name: 'GridEditor',
    setup(_, { slots }) {
        return () => h('div', { 'data-test': 'grid-editor' }, slots['extra-actions']?.())
    },
})

const stubs = {
    GridEditor: GridEditorStub,
    Header: { template: '<header data-test="header" />' },
    Footer: { template: '<footer data-test="footer" />' },
    TemplateStats: { template: '<div data-test="stats" />' },
}

type ShellProps = InstanceType<typeof GridPageShell>['$props']

const mountShell = (props: ShellProps) => {
    setActivePinia(createPinia())
    return mount(GridPageShell, { props, global: { stubs } })
}

describe('渲染页的弹窗收进 modalStore', () => {
    it('ViewTemplate.vue 里不再有本地弹窗 ref', () => {
        const src = viewSrc()
        expect(src).not.toMatch(/showGuideModal|showFirstTimeGuide/)
        // 反向确认：守卫本身不是空转（源码确实读到了）
        expect(src).toContain('GridPageShell')
    })

    it('ViewTemplate.vue 至少两处 modalStore.openModal（食用指南 / 加入组织）', () => {
        expect(viewSrc().match(/modalStore\.openModal/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    })

    it('Home.vue 也走 modalStore.openModal', () => {
        expect(homeSrc().match(/modalStore\.openModal/g)?.length ?? 0).toBeGreaterThanOrEqual(1)
    })

    it('两页都不再本地渲染 GuideModal / FirstTimeGuide 组件', () => {
        for (const src of [homeSrc(), viewSrc()]) {
            expect(src).not.toMatch(/<GuideModal\s/)
            expect(src).not.toMatch(/<FirstTimeGuide\s/)
        }
    })
})

describe('GridPageShell 按 props 渲染差异', () => {
    it('variant="view" 渲染统计 + 应援小贴士', () => {
        const wrapper = mountShell({ variant: 'view', titleText: '我的动漫喜好果然有问题' })
        expect(wrapper.find('[data-test="stats"]').exists()).toBe(true)
        expect(wrapper.text()).toContain('应援小贴士')
        expect(wrapper.text()).toContain('我的动漫喜好果然有问题')
    })

    it('variant="home" 两者都不渲染', () => {
        const wrapper = mountShell({ variant: 'home', titleText: '2026 年度总结' })
        expect(wrapper.find('[data-test="stats"]').exists()).toBe(false)
        expect(wrapper.text()).not.toContain('应援小贴士')
        expect(wrapper.text()).toContain('2026 年度总结')
    })

    it('显式 props 覆盖 variant 默认值', () => {
        const onHome = mountShell({ variant: 'home', showStats: true, showTip: true })
        expect(onHome.find('[data-test="stats"]').exists()).toBe(true)
        expect(onHome.text()).toContain('应援小贴士')

        const onView = mountShell({ variant: 'view', showStats: false, showTip: false })
        expect(onView.find('[data-test="stats"]').exists()).toBe(false)
        expect(onView.text()).not.toContain('应援小贴士')
    })

    it('背景色差异由 variant 决定（本轮允许保留不同）', () => {
        expect(mountShell({ variant: 'home' }).find('div').classes()).toContain('bg-white')
        expect(mountShell({ variant: 'view' }).find('div').classes()).toContain('bg-gray-50')
    })
})

describe('首页独有按钮只从插槽进来', () => {
    it('壳源码里没有「大家都在填」「加群交流」', () => {
        const src = shellSrc()
        expect(src).not.toContain('大家都在填')
        expect(src).not.toContain('加群交流')
    })

    it('首页把这两个按钮放在 #extra-actions 插槽里', () => {
        const src = homeSrc()
        expect(src).toMatch(/#extra-actions/)
        expect(src).toContain('大家都在填')
        expect(src).toContain('加群交流')
    })

    it('壳渲染出插槽内容（插槽是真通道，不是装饰）', () => {
        const wrapper = mount(GridPageShell, {
            props: { variant: 'home' },
            slots: { 'extra-actions': '<button data-test="slot-btn">插槽按钮</button>' },
            global: { stubs },
        })
        expect(wrapper.find('[data-test="slot-btn"]').exists()).toBe(true)
    })

    it('点标题按钮 / 重置按钮会 emit（两页共用这两个动作）', async () => {
        const wrapper = mountShell({ variant: 'home', titleText: 'X' })
        const buttons = wrapper.findAll('button')
        const title = buttons.find(b => b.text().includes('X'))!
        const reset = buttons.find(b => b.text().includes('重置当前模板所有标签'))!
        await title.trigger('click')
        await reset.trigger('click')
        expect(wrapper.emitted('open-gallery')).toHaveLength(1)
        expect(wrapper.emitted('reset-tags')).toHaveLength(1)
    })
})

describe('标题兜底链：分享页不会出现空按钮', () => {
    const titleTextOf = (wrapper: ReturnType<typeof mountShell>) =>
        wrapper.find('[data-test="page-title"]').text().trim()

    it('userTitle / defaultTitle / templateName 全空 → 未命名模板', () => {
        expect(resolveDisplayTitle({ userTitle: '', defaultTitle: '', templateName: '' })).toBe(UNTITLED_TEMPLATE)
        expect(resolveDisplayTitle({})).toBe(UNTITLED_TEMPLATE)
        expect(resolveDisplayTitle({ userTitle: '   ', defaultTitle: null, templateName: undefined })).toBe(UNTITLED_TEMPLATE)
    })

    it('链顺序：userTitle → defaultTitle → templateName', () => {
        expect(resolveDisplayTitle({ userTitle: '我的', defaultTitle: '默认', templateName: '模板' })).toBe('我的')
        expect(resolveDisplayTitle({ userTitle: '  ', defaultTitle: '默认', templateName: '模板' })).toBe('默认')
        expect(resolveDisplayTitle({ defaultTitle: '', templateName: '模板' })).toBe('模板')
        // trim 后的值才算非空
        expect(resolveDisplayTitle({ userTitle: '  我的  ', templateName: '模板' })).toBe('我的')
    })

    it('空 store（currentTitle 为空、无 currentConfig）→ 页面标题仍非空', () => {
        setActivePinia(createPinia())
        localStorage.clear()
        sessionStorage.clear()
        const store = useGridStore()
        // 前提确认：用户标题确实是空字符串（渲染页原来就在这个状态下显示空白）
        expect(store.currentTitle.value).toBe('')
        expect(store.currentConfig.value?.defaultTitle).toBeUndefined()

        const pageTitle = usePageShellTitle(store)
        expect(pageTitle.value.trim().length).toBeGreaterThan(0)

        const wrapper = mountShell({ variant: 'view', titleText: pageTitle.value })
        expect(titleTextOf(wrapper).length).toBeGreaterThan(0)
    })

    it('就算调用方传空串，壳也不渲染空按钮（最后一道兜底）', () => {
        const wrapper = mountShell({ variant: 'view', titleText: '   ' })
        expect(wrapper.text()).toContain(UNTITLED_TEMPLATE)
        expect(titleTextOf(wrapper).length).toBeGreaterThan(0)
    })

    it('两页都走同一个 usePageShellTitle，不再各自算标题', () => {
        for (const src of [homeSrc(), viewSrc()]) {
            expect(src).toContain('usePageShellTitle')
        }
        // 渲染页不再把裸的 currentTitle 当按钮文案
        expect(viewSrc()).not.toContain(':title-text="currentTitle"')
        expect(viewSrc()).not.toMatch(/TEMPLATES\.find/)
    })
})
