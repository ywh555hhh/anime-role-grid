/**
 * /hangla 移动端密度（B 阶段第 4 条）：390px 下的可点面积与信息密度
 *
 * 本轮只动尺寸/内边距声明，不动色板、字号阶梯、圆角、阴影、信息架构。规则见
 * docs/copy-audit-hangla.md 末尾「移动端密度」一节。实测（headless chrome，390×844）：
 *
 *   改前：13 个可点控件里有 7 个不到 40px（底部动作行 32、导出摘要 35、提示条开关 23、
 *         弹框关闭 × 25×20、层胶囊 27、类型 tab 32、筛选入口 27、加载更多 23…），
 *         编辑模式下 ▲▼✕ 是 16×16、色板 24×20 —— 390 屏上手指按不准。
 *   改后：除两处已被行高/缩略图钉死的例外，全部 ≥40×40。
 *
 * 三条断言：
 *   A. 可点面积：源码层每个 `<button>` 都声明了 ≥40 的高度下限（`min-h-10` / `h-10` /
 *      `w-10`），只有两类豁免：结果卡片（靠 2:3 封面撑大）与两个「小到放不进 40」的例外；
 *      渲染层在四种状态（主屏 / 编辑模式 / 弹框 / 筛选面板）里逐个复查。
 *   B. 长层级可继续添加：item 滚动区的最后一个子元素就是那个虚线 ＋（跟着列表滚，不是
 *      钉在右边的 sticky —— 钉住会长期盖住一个 48px 物品位），且不被 flex 压扁。
 *   C. 不新增横向滚动：弹框根节点必须是 `w-full` 的显式宽度 —— 它原来是 shrink-to-fit，
 *      层级加到 6 层时目标层胶囊把弹框撑到 421px，搜索按钮被裁到屏幕外。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SFC = path.resolve(__dirname, '../src/pages/HanglaProto.vue')
const source = readFileSync(SFC, 'utf-8')
const template = source.slice(source.indexOf('<template>'))

/** 可以不到 40px 的两处：条目 ✕ 角标（盖在 48px 缩略图角上，撑大会盖住图/与相邻角标重叠）
 *  与层级色板（input[type=color]，撑大会挤掉 item 区）。两处都可撤销 / 都在编辑模式里。 */
const SMALL_BY_DESIGN = [
    { label: '移除物品', w: 16, h: 16 },
    { label: '层级颜色', w: 24, h: 20 },
]

const SEARCH_ITEM = { id: 90001, name: '测试角色', images: { large: 'https://example.invalid/a.jpg' }, platform: 'TV' }
const okPage = { ok: true, status: 200, json: async () => ({ data: [SEARCH_ITEM], total: 1 }) }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

/**
 * 从 class 串里读出「显式声明的盒子高度下限」：
 *   min-h-10 → 40、h-10 → 40、w-10 → 40（正方形键）、h-12 → 48。
 * 返回 0 表示没有显式声明。
 */
function declaredHeight(className: string): number {
    const cls = className.split(/\s+/)
    const pick = (re: RegExp) => {
        for (const c of cls) {
            const m = c.match(re)
            if (m) return Number(m[1]) * 4
        }
        return 0
    }
    return Math.max(pick(/^min-h-(\d+)$/), pick(/^h-(\d+)$/), pick(/^w-(\d+)$/))
}

/** 从起始标签里取静态 class 串 */
function classOf(tag: string): string {
    return (tag.match(/class="([^"]*)"/) || ['', ''])[1]
}

/** 源码层：抓出每个 <button …> 起始标签，以及它到 </button> 之间的内容 */
function buttonTags(src: string): Array<{ tag: string; inner: string }> {
    const out: Array<{ tag: string; inner: string }> = []
    const re = /<button\b([^>]*)>/g
    for (let m = re.exec(src); m; m = re.exec(src)) {
        const start = m.index + m[0].length
        const end = src.indexOf('</button>', start)
        out.push({ tag: m[0], inner: src.slice(start, end === -1 ? src.length : end) })
    }
    return out
}

describe('/hangla 移动端密度：可点面积 ≥40 / 长层级可加 / 无横向滚动', () => {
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

    it('A1. 源码：每个 <button> 都声明了 ≥40px 的高度（豁免只允许两类）', () => {
        const all = buttonTags(template)
        expect(all.length, '一个按钮都没扫到，正则失效了').toBeGreaterThan(20)

        const offenders = all
            .filter(({ tag, inner }) => {
                if (declaredHeight(classOf(tag)) >= 40) return false
                // 结果卡片：靠 2:3 封面撑高，本身没有尺寸类
                if (inner.includes('<img')) return false
                // ⋯ 两类刻意留小的例外
                if (SMALL_BY_DESIGN.some((s) => tag.includes(`aria-label="${s.label}"`))) return false
                return true
            })
            .map(({ tag }) => tag.replace(/\s+/g, ' ').slice(0, 120))

        expect(offenders, '这些按钮在 390 屏上没有 40px 的可点面积').toEqual([])

        // 反向对照：改前的 16px 三件套不许回来
        expect(template).not.toMatch(/w-4 h-4 flex items-center justify-center text-\[10px\]/)
    })

    it('A2. 渲染：主屏 13 个可点控件里，除两处例外都声明了 ≥40', async () => {
        const w = await mountPage()
        const els = Array.from((w.element as Element).querySelectorAll('button, input, a[href]'))

        const below = els
            .map((el) => ({
                el,
                label: el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 10) || el.getAttribute('placeholder') || '',
                px: declaredHeight(el.getAttribute('class') ?? ''),
                isCard: !!el.querySelector('img'),
            }))
            .filter((x) => !x.isCard && x.px < 40)
            .map((x) => `${x.el.tagName}:${x.label || '(无名)'}`)

        // 主屏上本来就不该有任何小键
        expect(below).toEqual([])
        expect(els.length, '主屏可点控件数量异常').toBeGreaterThanOrEqual(13)
    })

    it('A3. 渲染：编辑模式 / 弹框 / 筛选面板里也逐个复查，小键只剩两类豁免', async () => {
        const w = await mountPage()
        const root = w.element as Element

        // 先往第一层放一个物品（编辑模式下的「移除物品」角标只长在物品上）
        await w.findAll('button').find((b) => b.attributes('aria-label') === '添加')!.trigger('click')
        await waitFor(() => w.findAll('.grid button').length > 0)
        await w.findAll('.grid button')[0].trigger('click')
        await sleep(30)
        await w.findAll('button').find((b) => b.text().includes('添加到「'))!.trigger('click')
        await sleep(40)

        // 进编辑模式：▲▼✕ 与色板出现
        await w.findAll('button').find((b) => b.text() === '层级编辑')!.trigger('click')
        await sleep(40)

        for (const label of ['上移层级', '下移层级', '删除层级']) {
            const el = root.querySelector(`button[aria-label="${label}"]`)!
            expect(el, `${label} 没渲染`).toBeTruthy()
            expect(declaredHeight(el.getAttribute('class') ?? ''), `${label} 的可点面积`).toBe(40)
        }

        // 两处刻意留小：尺寸写死在这里，谁想悄悄改小都会撞红
        for (const s of SMALL_BY_DESIGN) {
            const el = root.querySelector(`[aria-label="${s.label}"]`)!
            expect(el, `${s.label} 没渲染`).toBeTruthy()
            const cls = (el.getAttribute('class') ?? '').split(/\s+/)
            expect(cls, `${s.label} 的尺寸`).toEqual(
                expect.arrayContaining([`w-${s.w / 4}`, `h-${s.h / 4}`]),
            )
        }

        // 弹框 + 筛选面板
        await w.findAll('button').find((b) => b.attributes('aria-label') === '添加')!.trigger('click')
        await waitFor(() => w.text().includes('加进榜里'))
        await w.findAll('button').find((b) => b.text().startsWith('筛选'))!.trigger('click')
        await sleep(40)

        const offenders = Array.from(root.querySelectorAll('button, input, a[href]'))
            .filter((el) => !el.querySelector('img'))
            .filter((el) => !SMALL_BY_DESIGN.some((s) => el.getAttribute('aria-label') === s.label))
            .filter((el) => declaredHeight(el.getAttribute('class') ?? '') < 40)
            .map((el) => `${el.tagName}:${el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 10)}`)

        expect(offenders, '弹框/筛选面板里还有不到 40px 的键').toEqual([])
    })

    it('B. 长层级仍可继续添加：虚线 ＋ 是 item 滚动区的最后一项，且不被压扁', async () => {
        const w = await mountPage()
        const row = (w.element as Element).querySelector('[data-role="tier-items"]')!
        expect(row, 'item 滚动区没打标记').toBeTruthy()

        // DOM 顺序：物品… → ＋。滑到这个滚动区末尾就能点（content 296px 起，长层级才会溢出）
        const kids = Array.from(row.children)
        const add = kids[kids.length - 1]
        expect(add.getAttribute('aria-label'), '滚动区最后一个子元素应当是虚线 ＋').toBe('添加')

        // 不压扁：shrink-0 保证它在 flex 行里恒为 48px
        const cls = add.getAttribute('class')!.split(/\s+/)
        expect(cls).toEqual(expect.arrayContaining(['shrink-0', 'w-12', 'h-12']))
        // 也不许改成 sticky：390 下编辑模式 item 区只有 164px，钉住会长期盖住一个物品位
        expect(cls, '＋ 不该是 sticky（会长期盖住一个 48px 物品位）').not.toContain('sticky')
        // 它必须还在 VueDraggable 的插槽里（跟着列表滚的语义）
        const open = template.indexOf('<VueDraggable')
        const close = template.indexOf('</VueDraggable>')
        expect(template.indexOf('aria-label="添加"')).toBeGreaterThan(open)
        expect(template.indexOf('aria-label="添加"')).toBeLessThan(close)
    })

    it('C. 不新增横向滚动：弹框根是显式满宽，不再被宽子元素撑出屏幕', async () => {
        // 源码层：fixed left-0 top-0 必须配 w-full（原来靠 shrink-to-fit，6 层时 421px 裁掉搜索键）
        const rootDiv = template.match(/<div\s[^>]*v-if="dialogOpen"[\s\S]*?>/)
        expect(rootDiv, '弹框根节点没找到').toBeTruthy()
        expect(rootDiv![0]).toMatch(/\bfixed\b/)
        expect(rootDiv![0]).toMatch(/\bw-full\b/)
        expect(rootDiv![0]).not.toMatch(/\bright-|\bw-\[\d+px\]/)

        // 渲染层：弹框根节点上确实是 w-full
        const w = await mountPage()
        await w.findAll('button').find((b) => b.attributes('aria-label') === '添加')!.trigger('click')
        await waitFor(() => w.text().includes('加进榜里'))
        const head = (w.element as Element).querySelector('[data-block="picker-head"]')!
        const dialogRoot = head.parentElement!
        expect(dialogRoot.classList.contains('w-full'), '弹框根节点缺 w-full').toBe(true)

        // 可能横向滚动的行（目标层 / 类型 tab）必须仍然各自内部滚动，而不是撑宽父级
        const targets = (w.element as Element).querySelector('[data-block="picker-targets"]')!
        expect(targets.classList.contains('overflow-x-auto')).toBe(true)
    })

    it('D. 密度结构没被写死：三个固定区块 + 一个吸收余高的预览区', () => {
        // 主屏 = h-[100dvh] flex-col + overflow-hidden；header/actions/tipbar 是 shrink-0，
        // 预览区 flex-1 min-h-0 overflow-y-auto。谁给区块写死高度就会把页面撑出滚动条。
        expect(template).toMatch(/class="h-\[100dvh\] flex flex-col [^"]*overflow-hidden/)
        const blocks = Array.from(template.matchAll(/class="([^"]*)" data-block="([a-z-]+)"/g))
        const byName = new Map(blocks.map((m) => [m[2], m[1].split(/\s+/)]))
        for (const name of ['header', 'actions', 'tipbar']) {
            expect(byName.get(name), `${name} 缺 shrink-0`).toContain('shrink-0')
        }
        expect(byName.get('preview')).toEqual(expect.arrayContaining(['flex-1', 'min-h-0', 'overflow-y-auto']))
    })

    it('E. 字号阶梯没动：模板里的内联字号仍只有 9 / 10 / 11 三档', () => {
        const sizes = new Set(Array.from(template.matchAll(/text-\[(\d+)px\]/g)).map((m) => Number(m[1])))
        expect([...sizes].sort((a, b) => a - b)).toEqual([9, 10, 11])
    })
})
