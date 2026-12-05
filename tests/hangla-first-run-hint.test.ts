/**
 * /hangla 首次进入的一次性引导（「整页只留 1 处引导」的拍板结论）
 *
 * 缘起：页面最后那条提示条上的引导句（「点任意层里的 虚线 ＋ → 弹框搜索/筛选/排序 → 多选 → 「添加」」）
 * 是常驻的 —— 它只在第一次有用，之后每次进页面都在讲同一件事，而它是整页**唯一**一处引导
 * （R5 配额用满）。拍板结论：改成一次性提示 —— 首次进入显示，关掉后永不再现，不常驻。
 *
 * 落地方式（不改这句话的任何一个字，只改它出现的次数）：
 *   - 标记写在 localStorage：`STORE_KEYS.firstRunHint`（值为 JSON `true`）；
 *   - 点提示条上的「×」→ `dismissHint()` 写标记并隐藏；
 *   - 标记存在时挂载直接不渲染这段引导（连节点都不生成，不留空容器）。
 *   - 提示条这条横条本身留着：右边的「头部:完整/紧凑」是原型开关，不是引导。
 *
 * 钉四件事：
 *   A. 源码层：引导句受 `!hintSeen` 控制、关闭键有可读名称、关闭函数真的写标记；
 *   B. 渲染层：首次挂载有引导 → 点「×」后消失、标记落盘、横条与头部开关仍在；
 *   C. 标记存在时：挂载即不渲染引导（文本不在 DOM 里），横条与头部开关照旧；
 *   D. 零信任输入：标记是脏值（`"yes"` / `1` / `{}`）时当作「没关过」，引导仍然出现。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { STORE_KEYS } from '~/logic/protoMemory'

const SOURCE_PATH = path.resolve(__dirname, '../src/pages/HanglaProto.vue')
const source = readFileSync(SOURCE_PATH, 'utf8')
const template = source.slice(source.indexOf('<template>'))
const script = source.slice(0, source.indexOf('<template>'))

/** 这条引导句的一个可判定片段（「虚线」在整页只出现这一次，见 hangla-copy-r5） */
const GUIDE_MARK = '虚线'
const HINT_KEY = STORE_KEYS.firstRunHint

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

describe('/hangla 首次进入的一次性引导', () => {
    let wrapper: VueWrapper | null = null

    beforeEach(() => {
        window.localStorage.clear()
        window.sessionStorage.clear()
    })

    afterEach(() => {
        wrapper?.unmount()
        wrapper = null
    })

    async function mountPage() {
        const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(HanglaProto, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        await waitFor(() => wrapper!.findAll('button').length > 0)
        await sleep(60)
        return wrapper
    }

    const tipbarOf = (w: VueWrapper) => (w.element as Element).querySelector('[data-block="tipbar"]')
    const hintCloseOf = (w: VueWrapper) =>
        Array.from(w.findAll('button')).find((b) => b.attributes('aria-label') === '关闭提示')

    it('A. 源码层：引导受 `!hintSeen` 控制，关闭键有可读名称，关掉就落盘', () => {
        // 引导句与关闭键在同一个 `v-if="!hintSeen"` 分支里
        const conditional = template.slice(template.indexOf('v-if="!hintSeen"'), template.indexOf('v-if="!hintSeen"') + 900)
        expect(conditional).toContain(GUIDE_MARK)
        expect(conditional).toContain('dismissHint')

        // 关闭键不能是只有符号、没有名字的按钮（R7）
        expect(conditional).toMatch(/aria-label="关闭提示"/)

        // 标记的初值来自存储，关闭函数把标记写回去
        expect(script).toContain('STORE_KEYS.firstRunHint')
        expect(script).toMatch(/hintSeen\s*=\s*ref\(loadStored<true>\(STORE_KEYS\.firstRunHint/)
        expect(script).toMatch(/function dismissHint\(\)\s*\{[\s\S]{0,200}?saveStored\(STORE_KEYS\.firstRunHint, true\)/)

        // 提示条容器本身不受这个标记控制（它是「头部:完整/紧凑」开关的容器）
        const tipbarOpenTag = template.slice(
            template.lastIndexOf('<div', template.indexOf('data-block="tipbar"')),
            template.indexOf('>', template.indexOf('data-block="tipbar"')) + 1,
        )
        expect(tipbarOpenTag).not.toContain('v-if')
    })

    it('B. 渲染层：首次进入有引导；点「×」后消失、标记落盘、横条与头部开关仍在', async () => {
        const w = await mountPage()

        // 首次进入：引导在，关闭键在
        expect(tipbarOf(w)!.textContent).toContain(GUIDE_MARK)
        const close = hintCloseOf(w)
        expect(close, '提示条上没有关闭键').toBeTruthy()
        expect(window.localStorage.getItem(HINT_KEY)).toBeNull()

        await close!.trigger('click')
        await sleep(30)

        // 关掉后：引导节点直接不渲染，横条与头部开关还在
        expect(tipbarOf(w)!.textContent).not.toContain(GUIDE_MARK)
        expect(tipbarOf(w)!.textContent).toContain('头部:')
        expect(hintCloseOf(w), '关掉后关闭键不该还留着').toBeFalsy()

        // 标记已落盘，且是 JSON true
        expect(JSON.parse(window.localStorage.getItem(HINT_KEY)!)).toBe(true)
    })

    it('C. 标记存在时：挂载即不渲染引导（不留空容器）', async () => {
        window.localStorage.setItem(HINT_KEY, 'true')
        const w = await mountPage()

        expect(tipbarOf(w), '提示条横条应该还在').toBeTruthy()
        expect(tipbarOf(w)!.textContent).not.toContain(GUIDE_MARK)
        // 收尾：整页任意位置的引导句都不在了
        expect((w.element as Element).textContent).not.toContain(GUIDE_MARK)
        // 横条里没有留下占位的空 <p>：文本为空且没有子元素
        const empty = Array.from(tipbarOf(w)!.querySelectorAll('p')).filter((p) => !p.textContent!.trim())
        expect(empty).toHaveLength(0)
        expect(tipbarOf(w)!.textContent).toContain('头部:')
    })

    it('D. 零信任输入：标记是脏值时当作「没关过」，引导仍然出现', async () => {
        for (const dirty of ['"yes"', '1', '{}', 'null']) {
            window.localStorage.clear()
            window.localStorage.setItem(HINT_KEY, dirty)
            const w = await mountPage()
            expect(tipbarOf(w)!.textContent, `脏标记 ${dirty} 不该被当成已关`).toContain(GUIDE_MARK)
            w.unmount()
            wrapper = null
        }
    })
})
