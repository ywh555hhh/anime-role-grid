/**
 * /hangla 层级行：编辑控制列右内边距补齐到 8px（B 阶段·对齐，第 31 轮）
 *
 * 缘起（队列里已拍板的那条）：编辑模式下 ✕ 距行右边缘 4px（`pr-1`），
 * 而同行 ＋ 距物品区左边缘 8px（`px-2`）—— 同一行两条边差一档，右边缘看着像被削掉一块。
 *
 * 实测（headless chrome，390×844，CDP 取值，改前 → 改后）：
 *
 *   | 量                          | 改前   | 改后 |
 *   | ✕ 右沿 → 控制列右沿（内边距）| 4px    | 8px  |
 *   | ＋ 左沿 → 物品区左沿（内边距）| 8px    | 8px  |
 *   | 控制列宽                    | 132    | 136  |
 *   | 物品区宽                    | 164    | 160  |
 *   | 行高 / 五行行顶              | 66 / 55·129·203·277·351 | 同值（0 位移）|
 *   | 色板 24×20 / 三件套 40×40    | 未变   | 未变 |
 *   | 页面横向溢出                 | 390/390 | 390/390 |
 *
 * 非编辑态整屏截图 sha256 改前/改后同串（`b7b34e7a…`）—— 只影响编辑模式。
 *
 * 钉住四件事：
 *   A. 源码层：`[data-role="tier-editor"]` 带 `pr-2`，不带 `pr-1`；
 *   B. 渲染层：编辑态控制列的右内边距 8px，与物品区左内边距 8px 相等（真对称，不是都写死）；
 *   C. 守卫：控制列内部节奏（色板 h-5 / gap-1 / 三件套 h-10）没变 —— 变了守的就不是同一件事；
 *   D. 反向：把 `pr-2` 退回 `pr-1`，A/B 立刻红。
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

/** 模板里某段起始标签的静态 class 串（找带 `data-role="X"` 的那个元素，div 或组件都行） */
function sourceClassOf(role: string): string {
    const re = new RegExp(`<[A-Za-z][^>]*?class="([^"]*)"[^>]*data-role="${role}"`)
    const m = template.match(re)
    expect(m, `模板里应该能找到 data-role="${role}" 的容器`).toBeTruthy()
    return m![1]
}

/** 从 class 串里读某个方向的声明内边距（px）：认 p-x / px-x / pl-x / pr-x 三种写法 */
function paddingOf(className: string, side: 'left' | 'right'): number {
    const tokens = className.split(/\s+/)
    const pick = (prefix: string): number | null => {
        for (const t of tokens) {
            const m = t.match(new RegExp(`^${prefix}-(\\d+)$`))
            if (m) return Number(m[1]) * 4
        }
        return null
    }
    return side === 'left' ? (pick('pl') ?? pick('px') ?? pick('p') ?? 0) : (pick('pr') ?? pick('px') ?? pick('p') ?? 0)
}

async function mountEditMode(): Promise<VueWrapper> {
    vi.stubGlobal('fetch', vi.fn(async () => PAGE_EMPTY))
    const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
    const wrapper = mount(HanglaProto, {
        global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
    })
    const editBtn = wrapper.findAll('button').find((b) => b.text().trim() === '层级编辑')
    expect(editBtn, '「层级编辑」应该在').toBeTruthy()
    await editBtn!.trigger('click')
    await waitFor(() => wrapper.findAll('[data-role="tier-editor"]').length > 0)
    return wrapper
}

describe('/hangla 层级行编辑控制列：右侧内边距 8px（与左侧对称）', () => {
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

    it('A. 源码层：控制列是 pr-2，不是 pr-1', () => {
        const cls = sourceClassOf('tier-editor')
        expect(cls, '控制列必须补到 pr-2（8px）').toContain('pr-2')
        expect(cls, '控制列不许再回到 pr-1（4px）').not.toMatch(/\bpr-1\b/)
        expect(paddingOf(cls, 'right'), '控制列右内边距 = 8px').toBe(8)
    })

    it('B. 渲染层：控制列右内边距 = 物品区左内边距 = 8px', async () => {
        wrapper = await mountEditMode()
        const editors = wrapper.findAll('[data-role="tier-editor"]')
        const itemAreas = wrapper.findAll('[data-role="tier-items"]')
        expect(editors.length, '编辑态每层一个控制列').toBe(itemAreas.length)

        for (const [i, editor] of editors.entries()) {
            const right = paddingOf(editor.element.className, 'right')
            const left = paddingOf(itemAreas[i].element.className, 'left')
            expect(right, `第 ${i + 1} 层控制列右内边距应为 8px`).toBe(8)
            expect(left, `第 ${i + 1} 层物品区左内边距应为 8px`).toBe(8)
            expect(right, `第 ${i + 1} 层：同一行左右两侧该对称`).toBe(left)
        }
    })

    it('C. 守卫：控制列内部节奏（色板 h-5 / gap-1 / 三件套 h-10）没变', async () => {
        wrapper = await mountEditMode()
        const row = wrapper.find('[data-role="tier-editor"]').element.parentElement as HTMLElement

        const color = row.querySelector('input[type="color"]')
        expect(color, '编辑态色板应该在').toBeTruthy()
        expect(color!.className, '色板仍是 h-5（20px）').toContain('h-5')

        const editor = row.querySelector('[data-role="tier-editor"]') as HTMLElement
        expect(editor.className, '控制列仍是 gap-1（4px）').toContain('gap-1')

        const keys = [...editor.querySelectorAll('.flex.items-center.gap-1 > button')]
        expect(keys.length, '▲▼✕ 三个键').toBe(3)
        for (const key of keys) {
            expect((key as HTMLElement).className, '三件套仍是 h-10（40px）').toContain('h-10')
        }
    })

    it('D. 反向：源码里退回 pr-1 必须红', () => {
        const reverted = sourceClassOf('tier-editor').replace(/\bpr-2\b/, 'pr-1')
        expect(reverted, '退回 pr-1 后右内边距应变成 4px').not.toContain('pr-2')
        expect(paddingOf(reverted, 'right'), 'pr-1 = 4px ≠ 物品区的 8px').toBe(4)
        expect(paddingOf(reverted, 'right')).not.toBe(paddingOf(sourceClassOf('tier-items'), 'left'))
    })
})
