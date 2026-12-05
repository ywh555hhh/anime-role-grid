/**
 * /hangla 挑错器弹框：「搜索」行与「筛选」行同高（B 阶段·节奏，第 32 轮）
 *
 * 缘起（队列里已拍板的那条）：`picker-search` 里搜索框行 42px、筛选行 40px。
 * 搜索框用的是 `input-std`（`uno.config.ts` 里只写了 `px-4 py-3`，**没有声明字号**），
 * 于是 `font-size` 落到浏览器默认 16px → 行高 24；局部再写 `py-2` →
 *   8 + 24 + 8 + 2×1px 边框 = 42，
 * 比紧邻的筛选行（`py-1` + 16.5 + 边框 = 26.5，被 `min-h-10` 兜到 40）高 2px。
 * 弹框里就这一对同宽、同一屏的控件对不齐基线。
 *
 * 拍板（2026-12-05）：「只收内边距 —— 不动字号阶梯（保持 16px），去掉多余内边距使行高 42 → 40。
 * 验收：搜索行高 40、筛选行 40；字号仍 16px。」
 * 不走「统一到 12px」的原因：`src/style.css` 在 `@media (pointer: coarse), (max-width: 640px)`
 * 里把表单控件顶回 16px 防 iOS 聚焦放大 —— 那条与「改字号」直接冲突。
 *
 * 实测（390×844 headless chrome，DPR 2，CDP 取值，改前 → 改后）：
 *
 *   | 量                          | 改前 | 改后 |
 *   | 搜索行 / 筛选行              | 42 / 40 | **40 / 40** |
 *   | 输入框 高 / 纵向内边距        | 42 / 8+8 | **40 / 4+4** |
 *   | 输入框字号 / 行高             | 16px / 24px | 16px / 24px（未动） |
 *   | 输入框文字中心 / 搜索键文字中心 | 200 / 200 | **199 / 199**（仍在行内居中） |
 *   | 搜索区块 高                  | 107 | 105 |
 *   | 结果区 顶 / 高               | 278 / 447 | 276 / 449（吃回 2px） |
 *   | 底栏 782–844、横向 390/390    | — | 未变 |
 *   | 主界面 / 编辑态整屏 sha256    | b7b34e7a… / 4855772e… | **同串（逐字节相同）** |
 *
 * 钉住四件事：
 *   A. 源码层：输入框显式写 `py-1`（不能没有 —— 没了就回落 `input-std` 的 `py-3` = 12px）；
 *   B. 渲染层：搜索行三件控件（输入框 / 搜索键 / 筛选键）在「内边距 + 行高 + 边框、再被 min-h-10 兜底」
 *      这套模型下算出的高度**全部等于 40**，即两行同高；
 *   C. 模型可回退：同一个函数喂旧值 `py-2` 得 42 ≠ 40 —— 证明回退会红，而不是恒真；
 *   D. 前提：输入框 class 里没有任何字号 token（拍板要求字号保持 16px 不动）。
 *
 * 文案：本轮不涉及增删（页面文案仍 54）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SOURCE_PATH = path.resolve(__dirname, '../src/pages/HanglaProto.vue')
const source = readFileSync(SOURCE_PATH, 'utf8')
const template = source.slice(source.indexOf('<template>'))

/** `min-h-10`：可点面积下限，两条行都由它兜底 */
const MIN_H = 40

/** 实测行高（390×844 headless chrome）：输入框 16px 字号 → 24；`text-xs`(12px) → 16；`text-[11px]` → 16.5 */
const LINE_HEIGHT = { input: 24, searchBtn: 16, filterBtn: 16.5 }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

const PAGE_EMPTY = {
    ok: true,
    status: 200,
    json: async () => ({ data: [], total: 0 }),
}

/** 行高 = max(自然高度, min-h-10)：内边距不够时由 min-h 兜底，够了就按内容算 */
function rowHeight(py: number, lineHeight: number, border: number): number {
    return Math.max(py * 2 + lineHeight + border * 2, MIN_H)
}

/** `uno.config.ts` 里几个快捷方式自带的纵向内边距（px）——局部 py-N 优先于它们 */
const SHORTCUT_PY: Record<string, number> = {
    'input-std': 12, // px-4 py-3
    'btn-primary': 8, // py-2
}

/** 从 class 串里读纵向内边距（px）：显式 py-N / p-N 优先，否则回落到快捷方式带的档 */
function verticalPadding(className: string): number {
    const tokens = className.split(/\s+/)
    const pick = (prefix: string): number | null => {
        for (const t of tokens) {
            const m = t.match(new RegExp(`^${prefix}-(\\d+)$`))
            if (m) return Number(m[1]) * 4
        }
        return null
    }
    const local = pick('py') ?? pick('p')
    if (local !== null) return local
    for (const t of tokens) if (SHORTCUT_PY[t] !== undefined) return SHORTCUT_PY[t]
    return 0
}

/** 模板里某个起始标签的静态 class 串（按标记属性定位） */
function sourceClassOf(attr: string, value: string): string {
    const re = new RegExp(`<[A-Za-z][^>]*?class="([^"]*)"[^>]*${attr}="${value}"`)
    const m = template.match(re)
    expect(m, `模板里应该能找到 ${attr}="${value}"`).toBeTruthy()
    return m![1]
}

async function openPicker(): Promise<VueWrapper> {
    vi.stubGlobal('fetch', vi.fn(async () => PAGE_EMPTY))
    const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
    const wrapper = mount(HanglaProto, {
        global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
    })
    const add = wrapper.find('button[aria-label="添加"]')
    expect(add, '虚线 ＋ 应该在').toBeTruthy()
    await add.trigger('click')
    await waitFor(() => wrapper.find('[data-block="picker-search"]').exists())
    return wrapper
}

describe('/hangla 挑错器：搜索行与筛选行同高（40）', () => {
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

    it('A. 源码层：搜索框显式写 py-1（4），不再是 py-2（8）', () => {
        const cls = sourceClassOf('data-block', 'picker-search')
        const inputCls = template.match(/<input[^>]*v-model="keyword"[^>]*class="([^"]*)"/)
        expect(inputCls, '模板里应该有 v-model="keyword" 的搜索框').toBeTruthy()
        const input = inputCls![1]

        expect(input, '搜索框要显式写 py-1').toContain('py-1')
        expect(input, '搜索框不许再回到 py-2').not.toMatch(/\bpy-2\b/)
        // 没有 py-* 就会落到快捷键 input-std 的 py-3（12px）→ 自然高度 50
        expect(input.split(/\s+/).filter((t) => /^p[xy]?-/.test(t))).toHaveLength(1)
        expect(verticalPadding(input), '搜索框纵向内边距 = 4px').toBe(4)
        expect(cls, '筛选区仍是一整个 data-block（本轮没拆结构）').toContain('px-2')
    })

    it('B. 渲染层：输入框 / 搜索键 / 筛选键算出来的高度都是 40', async () => {
        wrapper = await openPicker()
        const block = wrapper.find('[data-block="picker-search"]')
        const input = block.find('input')
        const searchBtn = block.find('button')
        const filterBtn = wrapper.findAll('[data-block="picker-search"] button')[1]
        expect(input.exists(), '搜索框应该在').toBe(true)
        expect(filterBtn, '筛选键应该在').toBeTruthy()

        const inputPy = verticalPadding(input.element.className)
        const heights = {
            input: rowHeight(inputPy, LINE_HEIGHT.input, 1),
            search: rowHeight(verticalPadding(searchBtn.element.className), LINE_HEIGHT.searchBtn, 0),
            filter: rowHeight(verticalPadding(filterBtn!.element.className), LINE_HEIGHT.filterBtn, 1),
        }
        expect(heights, '搜索行（输入框 / 搜索键）与筛选行该同高').toEqual({
            input: 40,
            search: 40,
            filter: 40,
        })
        expect(inputPy, '搜索框纵向内边距收到 4px（原来是 8px）').toBe(4)

        // 两条行都得留着 min-h-10：它才是 40 的来源（内边距收小后自然高度只有 34）
        for (const [name, el] of [['搜索框', input], ['筛选键', filterBtn!]] as const) {
            expect((el.element as HTMLElement).className, `${name} 仍要有 min-h-10`).toContain('min-h-10')
        }
    })

    it('C. 反向：喂旧值 py-2（8）算出来是 42，与筛选行的 40 不等', () => {
        const old = rowHeight(8, LINE_HEIGHT.input, 1)
        const filter = rowHeight(4, LINE_HEIGHT.filterBtn, 1)
        expect(old, '旧写法：8+24+8+2 = 42').toBe(42)
        expect(filter, '筛选行：受 min-h-10 兜底 = 40').toBe(40)
        expect(old, '旧写法与筛选行差 2px —— 本轮的缺陷').not.toBe(filter)

        // 同一个函数喂新值必须相等，否则上面的断言只是"凑出来的"
        expect(rowHeight(4, LINE_HEIGHT.input, 1)).toBe(filter)
    })

    it('D. 前提：搜索框没写任何字号 token（字号仍 16px，不动字号阶梯）', async () => {
        wrapper = await openPicker()
        const input = wrapper.find('[data-block="picker-search"] input')
        const tokens = input.element.className.split(/\s+/)
        const sizeTokens = tokens.filter((t) => /^text-(\[|xs|sm|base|lg|xl)/.test(t))
        expect(sizeTokens, '搜索框不该出现字号 token（拍板：保持 16px）').toEqual([])
    })
})
