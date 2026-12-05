/**
 * /hangla 控件四态一致（B 阶段第 3 条）
 *
 * 这一轮只补「状态」，不改形状、字号、色板、结构。验收要的是两件事：
 *
 *   1. 同类控件的 默认 / 悬停 / 聚焦 / 禁用 四态用同一套 token；
 *   2. 聚焦态可见（不是 outline-none 了事）。
 *
 * 做法：把状态收敛成 4 个快捷键（`uno.config.ts`）——
 *   `hg-ctl`         与全局 `btn` 完全同一套：悬停由各控件自己给，聚焦 2px 粉环，
 *                    禁用 50% 透明 + 禁用光标。
 *   `hg-chip-off`    开关的「关」：gray-100 → 悬停 gray-200（深一档）
 *   `hg-chip-on`     开关的「开」：primary → 悬停 primary-hover
 *   `hg-chip-dark-on` 深色组的「开」：gray-800 → 悬停 gray-700
 *
 * 断言口径（三层，缺一层都可能「源码看着对、渲染没跟上」）：
 *   A. 定义层：快捷键展开后真的含 focus ring / hover / disabled 三件套。
 *   B. 源码层：模板里每个 `<button>` 都能解析出 hover 与 focus ring；
 *      禁用态不再用 `opacity-40` 这种一次性写法（统一走 disabled token）。
 *   C. 渲染层：挂载后逐个 `<button>` 复查；禁用态是真正的 `disabled` 属性。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const source = readFileSync(path.join(ROOT, 'src/pages/HanglaProto.vue'), 'utf-8')
const template = source.slice(source.indexOf('<template>'))
const unoSource = readFileSync(path.join(ROOT, 'uno.config.ts'), 'utf-8')

/** 从 uno.config.ts 里抽出快捷键定义，用于把 class 展开成真实工具类 */
const shortcuts = new Map<string, string>()
for (const m of unoSource.matchAll(/^\s*'([a-z0-9-]+)':\s*'([^']*)',/gm)) {
    shortcuts.set(m[1], m[2])
}

/** 把一串 class 递归展开（快捷键可以引用快捷键，比如 btn-primary → btn） */
function expand(tokens: string[], depth = 0): string[] {
    if (depth > 5) return tokens
    return tokens.flatMap((t) => (shortcuts.has(t) ? [t, ...expand(shortcuts.get(t)!.split(/\s+/), depth + 1)] : [t]))
}

const CLASS_TOKEN = /^-?[a-z0-9[]/i
function tokenize(raw: string): string[] {
    return raw
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t && CLASS_TOKEN.test(t) && !/[?'"()=<>|]/.test(t))
}

/** 取出一个开标签里的静态 class 与动态 :class 的字面量，合并成 class 串 */
function classesOfTag(tag: string): string {
    const parts: string[] = []
    const staticClass = tag.match(/(?:^|\s)class="([^"]*)"/)
    if (staticClass) parts.push(staticClass[1])
    const dynamic = tag.match(/(?:^|\s):class="([^"]*)"/)
    if (dynamic) {
        // 三元里的每个分支都是类名字面量，模板里一律用单引号
        for (const m of dynamic[1].matchAll(/'([^']*)'/g)) parts.push(m[1])
    }
    return parts.join(' ')
}

/** 一个控件是否四态齐全：可悬停 + 聚焦有环（环由快捷键展开后提供） */
function statesOf(tag: string) {
    const expanded = expand(tokenize(classesOfTag(tag)))
    return {
        expanded,
        hover: expanded.some((c) => c.startsWith('hover:')),
        ring: expanded.some((c) => /^focus:ring-\d/.test(c)),
        ringColor: expanded.some((c) => /^focus:ring-(?!\d)/.test(c)),
    }
}

const BUTTON_TAGS = [...template.matchAll(/<button\b[^>]*>/g)].map((m) => m[0])

const SEARCH_ITEM = {
    id: 90001,
    name: '测试角色',
    images: { large: 'https://example.invalid/cover.jpg' },
    platform: 'TV',
}
const okPage = {
    ok: true,
    status: 200,
    json: async () => ({ data: [SEARCH_ITEM], total: 3 }),
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

describe('/hangla 控件四态一致：默认 / 悬停 / 聚焦 / 禁用', () => {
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

    async function mountPage() {
        vi.stubGlobal('fetch', vi.fn(async () => okPage))
        const Page = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(Page, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        await waitFor(() => wrapper!.text().includes('导出图片'))
        await sleep(60)
        return wrapper!
    }

    const buttonByText = (w: VueWrapper, text: string) => w.findAll('button').find((b) => b.text().trim() === text)

    it('A. 快捷键定义：聚焦 2px 粉环 / 禁用半透明 / 悬停深一档，三件套都在', () => {
        // 起手先确认快捷键真的被解析到（防止正则空跑）
        for (const name of ['hg-ctl', 'hg-chip-off', 'hg-chip-on', 'hg-chip-dark-on']) {
            expect(shortcuts.has(name), `uno.config.ts 缺少快捷键 ${name}`).toBe(true)
        }

        const ctl = expand(['hg-ctl'])
        expect(ctl, '聚焦环缺失：outline-none 之后必须补一个可见的环').toContain('focus:ring-2')
        expect(ctl, '聚焦环颜色缺失').toContain('focus:ring-primary/50')
        expect(ctl, '禁用态缺失').toContain('disabled:opacity-50')
        expect(ctl, '禁用态光标缺失').toContain('disabled:cursor-not-allowed')

        // 与全局 btn 对齐：同一个环、同一条禁用规则 —— 这就是「同类控件表现一致」的定义
        const btn = expand(['btn'])
        for (const token of ['focus:ring-2', 'focus:ring-primary/50', 'disabled:opacity-50', 'disabled:cursor-not-allowed']) {
            expect(btn, `btn 与 hg-ctl 的 ${token} 不一致`).toContain(token)
        }

        // 开关两态都必须有悬停，且往深一档走（关 gray-100→200 / 开 primary→hover / 深色 800→700）
        expect(shortcuts.get('hg-chip-off')).toMatch(/hover:bg-gray-200/)
        expect(shortcuts.get('hg-chip-on')).toMatch(/hover:bg-primary-hover/)
        expect(shortcuts.get('hg-chip-dark-on')).toMatch(/hover:bg-gray-700/)
    })

    it('B. 源码：每个按钮都有悬停 + 聚焦环，禁用态只有一种写法', () => {
        // 防空跑：模板里确实扫到了按钮
        expect(BUTTON_TAGS.length).toBeGreaterThan(20)

        const broken = BUTTON_TAGS.map((tag) => ({ tag: tag.slice(0, 90), ...statesOf(tag) })).filter(
            (s) => !s.hover || !s.ring || !s.ringColor,
        )
        expect(
            broken.map((b) => `${b.tag} → hover=${b.hover} ring=${b.ring}/${b.ringColor}`),
            '这些按钮缺悬停或聚焦环',
        ).toEqual([])

        // 禁用态不许再各写一遍：曾经是 opacity-40 的一次性 class
        expect(template, '禁用态只能走 disabled token，不许手写 opacity-40').not.toMatch(/opacity-40/)
        expect(source).not.toMatch(/opacity-40/)

        // 输入框同样要有可见聚焦环（默认/悬停/聚焦/禁用 里的聚焦那一态）
        const inputs = [...template.matchAll(/<input\b[^>]*>/g)].map((m) => m[0])
        expect(inputs.length).toBeGreaterThan(3)
        const dull = inputs.filter((tag) => !statesOf(tag).expanded.some((c) => /^focus:ring-\d|^focus:border-/.test(c)))
        expect(dull, '这些输入框聚焦时没有可见变化').toEqual([])
    })

    it('C. 渲染后：每个按钮在 DOM 上都带同一套状态类，禁用态是真 disabled', async () => {
        const w = await mountPage()

        // 首屏：撤销 / 重做 栈为空 → 真正的 disabled（不是只把透明度调低还能点）
        for (const label of ['撤销', '重做']) {
            const btn = buttonByText(w, label)!
            expect(btn.attributes('disabled'), `${label} 空栈时应当是 disabled`).toBeDefined()
            expect(btn.attributes('class')).not.toMatch(/opacity-40/)
        }
        // 有东西可撤销时自动恢复可点
        await w.findAll('button').find((b) => b.text() === '＋')!.trigger('click')
        await waitFor(() => w.findAll('.grid button').length > 0)
        const commit = () => w.findAll('button').find((b) => b.text().trim().startsWith('添加到'))!
        expect(commit().attributes('disabled'), '没选东西时添加应当是 disabled').toBeDefined()
        await w.findAll('.grid button')[0].trigger('click')
        expect(commit().attributes('disabled'), '选中一个后添加应当可点').toBeUndefined()
        await w.findAll('.grid button')[0].trigger('click')
        expect(commit().attributes('disabled'), '取消选中后回到 disabled').toBeDefined()

        // 把挑错器里的按钮、筛选面板里的按钮都展开出来，逐个复查
        await w.findAll('button').find((b) => b.text().includes('筛选'))!.trigger('click')
        await sleep(40)

        const buttons = w.findAll('button')
        expect(buttons.length).toBeGreaterThan(20)
        const missing = buttons
            .map((b) => ({ el: b, ...statesOf(`<button class="${b.attributes('class') || ''}">`) }))
            .filter((s) => !s.hover || !s.ring || !s.ringColor)
            .map((s) => `${(s.el.text() || s.el.attributes('aria-label') || '?').slice(0, 12)} → hover=${s.hover} ring=${s.ring}`)
        expect(missing, '渲染后仍有按钮缺悬停或聚焦环').toEqual([])

        // 关键词输入框：聚焦环与 btn 同一个颜色，键盘用户才看得见当前在哪
        const keyword = (w.element as Element).querySelector('input[placeholder="搜作品名"]')!
        expect(keyword, '搜索框没渲染出来').toBeTruthy()
        expect(keyword.getAttribute('class')).toMatch(/focus:ring-2/)
    })

    it('D. 层级编辑：首末层的上移/下移是 disabled，边界不可点也不报错', async () => {
        const w = await mountPage()
        await buttonByText(w, '层级编辑')!.trigger('click')
        await sleep(40)

        const ups = w.findAll('button[aria-label="上移层级"]')
        const downs = w.findAll('button[aria-label="下移层级"]')
        expect(ups.length).toBe(5)
        expect(downs.length).toBe(5)

        expect(ups[0].attributes('disabled'), '首层上移应当 disabled').toBeDefined()
        expect(downs[4].attributes('disabled'), '末层下移应当 disabled').toBeDefined()
        expect(ups[2].attributes('disabled'), '中层上移不该 disabled').toBeUndefined()
        expect(downs[2].attributes('disabled'), '中层下移不该 disabled').toBeUndefined()

        // 色板输入框原本没有可读名称，本轮补上（图标/无字控件的可读名）
        const color = (w.element as Element).querySelector('input[type="color"]')!
        expect(color.getAttribute('aria-label')).toBe('层级颜色')
    })
})
