/**
 * /hangla 层级行：装不下时不许被 flex 压矮（B 阶段·间距/对齐，第 24 轮）
 *
 * 缘起（headless chrome 390×844，CDP 实测）：
 *   层级行的内容是「色板 20 + 间距 4 + 三件套 40 = 64」，加上下 1px 边框 = 66，
 *   而模板里写的是 `style="min-height: 64px"` —— 那是**下限**，正常态行高本来就是 66。
 *   行又带着 flex 默认的 `flex-shrink: 1`，预览区一旦装不下（≥8 层，或展开导出设置 +
 *   看状态），flex 就把每一行从 66 压到 64（内容盒 64 → 62）：
 *
 *     | 量                        | 改前（10 层）        | 改后 |
 *     | 行高                      | 64（正常态是 66）    | 66   |
 *     | 物品区内容盒 / scrollH     | 62 / 63（溢出被裁）  | 64 / 64 |
 *     | 虚线＋ 距物品区上下边       | 6 / 6（设计是 8/8） | 8 / 8 |
 *     | 编辑态色板                | 24×18（设计 24×20） | 24×20 |
 *     | 三件套（有 min-height:40） | 40 / 40 / 40        | 40 / 40 / 40（不变）|
 *
 *   修法一处加法：层级行的 class 前加 `shrink-0`（行高由内容说了算，装不下就让预览区滚）。
 *   正常态（5 层）实测 0 位移：行仍是 55..121 / 129..195 / 203..269 / 277..343 / 351..417。
 *
 * 钉住三件事：
 *   A. 源码层：层级行带 `shrink-0`，且 `min-height: 64px` 下限还在（防止把下限删了又靠压缩糊过去）；
 *   B. 渲染层：10 层时每一行都带 `shrink-0`，25 行 class 逐行一致（不许只给前几行加）；
 *   C. 反向守卫：行里那套「20 + 4 + 40 = 64」的尺寸还在（色板 `h-5` / 间距 `gap-1` /
 *      三件套 `h-10`）—— 它们一变，`shrink-0` 守的就不是同一件事了。
 *
 * 文案：本轮不涉及增删（层级名是用户内容）；页面文案仍 54。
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

/** 层级行的 class 串（模板里那一处 `v-for` 的行） */
function tierRowClassFromSource(): string {
    const m = template.match(/v-for="\(tier, ti\) in tiers"[\s\S]{0,200}?class="([^"]+)"/)
    expect(m, '模板里应该能找到层级行的 class 串').toBeTruthy()
    return m![1]
}

/** 渲染后的层级行：直接子节点里带 `data-role="tier-items"` 的那些 */
function rowsOf(wrapper: VueWrapper): HTMLElement[] {
    const preview = wrapper.find('[data-block="preview"]').element
    return [...preview.children].filter((el) => el.querySelector('[data-role="tier-items"]')) as HTMLElement[]
}

/** 挂载页面，进编辑模式，连续加 tierCount 次「加一层」 */
async function mountWithExtraTiers(tierCount: number) {
    vi.stubGlobal('fetch', vi.fn(async () => PAGE_EMPTY))
    const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
    const wrapper = mount(HanglaProto, {
        global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
    })
    const editBtn = wrapper.findAll('button').find((b) => b.text().trim() === '层级编辑')
    expect(editBtn, '「层级编辑」应该在').toBeTruthy()
    await editBtn!.trigger('click')

    for (let i = 0; i < tierCount; i++) {
        const addBtn = wrapper.findAll('button').find((b) => b.text().includes('加一层'))
        expect(addBtn, '编辑态下「＋ 加一层」应该在').toBeTruthy()
        await addBtn!.trigger('click')
    }
    return wrapper
}

describe('/hangla 层级行（装不下时不被 flex 压矮）', () => {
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

    it('源码层：层级行带 shrink-0，min-height 下限还在', () => {
        const cls = tierRowClassFromSource()
        expect(cls, '层级行必须 shrink-0（否则装不下时会被压矮 2px）').toContain('shrink-0')

        const block = template.slice(template.indexOf('v-for="(tier, ti) in tiers"')).slice(0, 400)
        expect(block, '行高的下限（min-height: 64px）不许删').toContain('min-height: 64px')
    })

    it('渲染层：10 层时每一行都 shrink-0，class 逐行一致', async () => {
        wrapper = await mountWithExtraTiers(5)
        const rows = rowsOf(wrapper)
        expect(rows.length, '5 层预设 + 5 层新加 = 10 行').toBe(10)

        const classes = new Set(rows.map((r) => r.className))
        expect(classes.size, `层级行 class 必须逐行一致，实际：${[...classes].join(' | ')}`).toBe(1)
        expect([...classes][0], '每一行都要带 shrink-0').toContain('shrink-0')

        for (const row of rows) {
            expect(row.style.minHeight, '行高下限仍是 64px').toBe('64px')
        }
    })

    it('反向守卫：行的内容尺寸（20 + 4 + 40）与三件套可点面积没变', async () => {
        wrapper = await mountWithExtraTiers(0)
        const row = rowsOf(wrapper)[0]
        expect(row, '第一层应该在').toBeTruthy()

        // 色板 20px（h-5）、间距 4px（gap-1）、三件套 40px（h-10）—— 加起来正好是 64
        const color = row.querySelector('input[type="color"]')
        expect(color, '编辑态色板应该在').toBeTruthy()
        expect(color!.className, '色板仍是 h-5（20px）').toContain('h-5')

        const editor = row.querySelector('[data-role="tier-editor"]') as HTMLElement
        expect(editor.className, '控制列仍是 gap-1（4px）').toContain('gap-1')
        const keys = [...row.querySelectorAll('[data-role="tier-editor"] .flex.items-center.gap-1 > button')]
        expect(keys.length, '▲▼✕ 三个键').toBe(3)
        for (const key of keys) {
            expect((key as HTMLElement).className, '三件套仍是 h-10（40px）').toContain('h-10')
        }
    })

    it('源码层反查：退回「行可被压缩」的旧写法就红', () => {
        expect(template, '层级行退回了不带 shrink-0 的旧写法').not.toMatch(
            /v-for="\(tier, ti\) in tiers"[\s\S]{0,200}?class="flex rounded-lg overflow-hidden border border-gray-200 bg-white"/,
        )
    })
})
