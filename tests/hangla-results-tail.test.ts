/**
 * /hangla 挑错器：结果区「列表末尾状态行」的占位与高度
 *
 * 缘起（headless chrome 实测，390×844）：
 *   改前末行是写死的 `h-8`（32px），三种状态都不成立时（= 还有下一页、正在自动加载）
 *   它是**一个 0 子节点的空盒子**，把结果区底部白留 32px；
 *   而状态真出现时，里面那颗「加载失败，重试」是按手指尺寸做成 40px 的 —— 塞进 32px 的行里
 *   只能上下各溢出 4px（实测 bottom 534.5 > 行 bottom 530.5），压到上一行卡片。
 *
 * 钉住三件事：
 *   1) 没有话说时这一行不渲染（不留空行）；
 *   2) 有话说时高度由内容兜住（`min-h-8`，40px 的键不再被裁）；
 *   3) 三种状态文案本身没被删（「没有更多了」/「结果很多 · 已加载 N 条」/「加载失败，重试」）。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ITEM = {
    id: 90001,
    name: '测试角色',
    images: { large: 'https://example.invalid/cover.jpg' },
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

const okPage = (total: number, items: unknown[] = [ITEM]) => ({
    ok: true,
    status: 200,
    json: async () => ({ data: items, total }),
})

/** 挂载 + 打开挑错器（用第一层的「虚线＋」） */
async function mountAndOpenPicker() {
    const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
    const wrapper = mount(HanglaProto, {
        global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
    })
    const addEntry = wrapper.findAll('button').find((b) => b.attributes('aria-label') === '添加')
    expect(addEntry, '第一层的虚线＋入口应该在').toBeTruthy()
    await addEntry!.trigger('click')
    await waitFor(() => wrapper.text().includes('加进榜里'))
    await waitFor(() => !wrapper.text().includes('搜索中…'))
    return wrapper
}

const tailOf = (wrapper: VueWrapper) => wrapper.find('[data-role="results-tail"]')

describe('/hangla 结果区末尾状态行', () => {
    let wrapper: VueWrapper | null = null

    beforeEach(() => {
        window.localStorage.clear()
        window.sessionStorage.clear()
    })

    afterEach(() => {
        wrapper?.unmount()
        wrapper = null
        vi.unstubAllGlobals()
    })

    it('还有下一页时不留空行（末行不渲染，结果区最后一个孩子是网格）', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => okPage(5)))
        wrapper = await mountAndOpenPicker()

        // 前提：确实是「还有下一页」的状态，否则这条断言等于空跑
        expect(
            wrapper.findAll('button').some((b) => b.text().trim() === '加载更多'),
            'total 大于本页时应出现「加载更多」（= hasMore 为真）',
        ).toBe(true)

        expect(tailOf(wrapper).exists(), '没话说时不许留 32px 的空行').toBe(false)

        const results = wrapper.find('[data-block="picker-results"]')
        const kids = results.element.children
        const last = kids[kids.length - 1] as HTMLElement
        expect(last.className).toContain('grid')
        expect(last.textContent?.trim(), '结果区末尾不许有空白占位元素').not.toBe('')
    })

    it('到底了：末行在，文本是「没有更多了」，高度靠 min-h 兜（不再写死 h-8）', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => okPage(1)))
        wrapper = await mountAndOpenPicker()

        const tail = tailOf(wrapper)
        expect(tail.exists()).toBe(true)
        expect(tail.text().trim()).toBe('没有更多了')
        expect(tail.classes(), '末行高度必须能被 40px 的键撑开').toContain('min-h-8')
        expect(tail.classes(), '末行不许再写死固定高度').not.toContain('h-8')
    })

    it('加载更多失败：重试键 40px，末行不再用固定 32px 裁它', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => okPage(5)))
        wrapper = await mountAndOpenPicker()

        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, json: async () => ({}) })))
        const more = wrapper.findAll('button').find((b) => b.text().trim() === '加载更多')
        await more!.trigger('click')
        await waitFor(() => wrapper!.text().includes('加载失败'))

        const tail = tailOf(wrapper)
        expect(tail.exists()).toBe(true)
        expect(tail.classes()).toContain('min-h-8')
        expect(tail.classes()).not.toContain('h-8')

        const retry = tail.findAll('button').find((b) => b.text().includes('加载失败'))
        expect(retry, '重试入口还在').toBeTruthy()
        expect(retry!.classes(), '可点面积 40px 不许降').toContain('min-h-10')
    })

    it('一条都没搜到：末行也不占位（空状态已经说了「没搜到」，不再叠一行空白）', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => okPage(0, [])))
        wrapper = await mountAndOpenPicker()

        expect(wrapper.find('[data-block="picker-empty"]').exists()).toBe(true)
        expect(wrapper.text()).toContain('没搜到')
        expect(tailOf(wrapper).exists()).toBe(false)
    })

    it('源码层：末行必须是条件渲染 + min-h，防止被人改回 h-8 常驻', () => {
        const source = readFileSync(path.resolve(process.cwd(), 'src/pages/HanglaProto.vue'), 'utf8')
        expect(source).toContain('data-role="results-tail"')
        expect(source, '末行不能写死 h-8').not.toMatch(/class="h-8 flex items-center justify-center/)
        expect(source, '末行必须带 v-if').toMatch(
            /v-if="loadMoreError \|\| \(!hasMore && \(reachedCap \|\| results\.length\)\)"[\s\S]{0,200}data-role="results-tail"/,
        )
    })
})
