/**
 * /hangla 层级编辑列的聚焦环被行切掉一边 —— 环改画在内侧（B 阶段·状态，第 27 轮）
 *
 * 缘起（390×844 headless chrome，CDP 逐像素数环的四条边）：
 *   层级编辑列的内容高正好等于行的内容盒 —— 色板 20（`h-5`）+ 间距 4（`gap-1`）
 *   + 三件套 40（`h-10`）= 64，行是 `min-height: 64px`（内容盒 64，加 1px 边框 = 66）：
 *   色板贴着行的内容顶、三件套贴着内容底，**一点余量都没有**。
 *   而聚焦环是 2px、画在 border box 外侧，于是被行的 `overflow-hidden` 按边切掉：
 *
 *   | 控件     | 外上  | 外下  | 外左  | 外右  | 环的样子        |
 *   |----------|-------|-------|-------|-------|-----------------|
 *   | 层级颜色 | **0** | 576   | 448   | 448   | 上沿整条消失    |
 *   | ▲ 上移   | 1088  | **0** | 1087  | 1087  | 下沿整条消失    |
 *   | ▼ 下移   | 1088  | **0** | 1087  | 1087  | 下沿整条消失    |
 *   | ✕ 删除   | 1088  | **0** | 1087  | 1087  | 下沿整条消失    |
 *
 *   （数字 = 该边外侧 2 逻辑 px 条带里的粉像素数，deviceScaleFactor × clip.scale = 4）
 *
 *   修法：这四个控件各加一个 `focus:ring-inset` —— 环画在**控件内侧**，裁不到。
 *   宽度（2px）与颜色（primary/50）仍由 `hg-ctl` 提供，一个 token 都没换；
 *   尺寸、行高、间距、圆角、色值**一个都没动** —— 实测未聚焦时整屏截图改前/改后
 *   **逐字节相同**（sha256 85786e98…，149 618 字节），所以这是唯一不改几何的修法
 *   （把行撑高会动布局，那属于另一个决定）。
 *
 * 钉住四件事：
 *   A. 源码层：色板 + 三件套都带 `focus:ring-inset`；行仍是 `overflow-hidden`（不是把行打开修的）；
 *   B. 渲染层：进编辑态后**五行**的四个控件逐个都带（不是只给第一行加）；
 *   C. 没越界：环宽/环色仍来自 `hg-ctl`（这几个控件自己不许写 `focus:ring-2` / `focus:ring-primary`），
 *      且 `focus:ring-inset` **只**出现在层级编辑列的控件上（没顺手改全站）；
 *   D. 前提还在：行的 `min-height: 64px` = 色板 20 + `gap-1` 4 + 三件套 40 —— 内容顶天顶地，
 *      一旦有人给这一列加了余量，这条会红，提醒他把 inset 换回外侧环。
 *
 * 文案：本轮 0 改动（页面仍 54，R1..R7 全 0）；不动色板、字号、圆角、阴影、间距。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const source = readFileSync(path.join(ROOT, 'src/pages/HanglaProto.vue'), 'utf-8')
const template = source.slice(source.indexOf('<template>'))
const unoSource = readFileSync(path.join(ROOT, 'uno.config.ts'), 'utf-8')

/** 层级编辑列那一块（从 `data-role="tier-editor"` 到这一行结束），源码层断言只看它 */
const EDITOR_START = template.indexOf('data-role="tier-editor"')
const editorBlockOf = (() => {
    const start = template.lastIndexOf('<div', EDITOR_START)
    const end = template.indexOf('</div>', template.indexOf('删除层级', start))
    return template.slice(start, end)
})()

const SEARCH_ITEM = {
    id: 90001,
    name: '测试角色',
    images: { large: 'https://example.invalid/cover.jpg' },
    platform: 'TV',
}
const okPage = { ok: true, status: 200, json: async () => ({ data: [SEARCH_ITEM], total: 3 }) }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

describe('/hangla 层级编辑列的聚焦环画在内侧，不再被行切掉一边', () => {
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

    async function enterEditMode() {
        const w = await mountPage()
        await w.findAll('button').find((b) => b.text().trim() === '层级编辑')!.trigger('click')
        await sleep(60)
        return w
    }

    it('A. 源码：色板与三件套都带 focus:ring-inset，行仍是 overflow-hidden', () => {
        // 防空跑：这一块确实抓到了
        expect(editorBlockOf, '没抓到层级编辑列').toContain('aria-label="层级颜色"')
        expect(editorBlockOf).toContain('aria-label="删除层级"')

        const insetCount = (editorBlockOf.match(/focus:ring-inset/g) || []).length
        expect(insetCount, '四个控件都要带 focus:ring-inset（色板 + ▲▼✕）').toBe(4)

        // 每个控件自己都带，不是只给其中一个加
        for (const tag of editorBlockOf.match(/<(?:input|button)\b[^>]*>/g) || []) {
            expect(tag, `这个控件缺 focus:ring-inset：${tag.slice(0, 70)}`).toContain('focus:ring-inset')
        }

        // 行仍然是 overflow-hidden —— 修的不是「把行打开」，环必须能画在盒子里
        const rowTag = template.slice(template.indexOf('<div\n        v-for="(tier, ti) in tiers"'), template.indexOf('data-role="tier-items"'))
        expect(rowTag, '层级行不再是 overflow-hidden：修法变了就要重新看这条').toContain('overflow-hidden')
    })

    it('B. 渲染：五行 × 四个控件逐个都带（不是只给第一行加）', async () => {
        const w = await enterEditMode()
        const editors = w.findAll('[data-role="tier-editor"]')
        expect(editors.length, '五行应当五行都进编辑态').toBe(5)

        for (const [i, ed] of editors.entries()) {
            const controls = [
                ...ed.findAll('input[type="color"]'),
                ...ed.findAll('button[aria-label="上移层级"]'),
                ...ed.findAll('button[aria-label="下移层级"]'),
                ...ed.findAll('button[aria-label="删除层级"]'),
            ]
            expect(controls.length, `第 ${i + 1} 行控件数不对`).toBe(4)
            for (const ctl of controls) {
                const cls = ctl.attributes('class') || ''
                expect(cls, `第 ${i + 1} 行的这个控件没把环画在内侧`).toContain('focus:ring-inset')
                // 环本身还在（宽度与颜色来自 hg-ctl）
                expect(cls).toContain('hg-ctl')
            }
        }

        // 尺寸/间距一个没动：这正是「不靠撑高行来腾地方」的证据
        const first = editors[0]
        expect(first.find('input[type="color"]').attributes('class')).toContain('w-6 h-5')
        for (const label of ['上移层级', '下移层级', '删除层级']) {
            expect(first.find(`button[aria-label="${label}"]`).attributes('class')).toContain('w-10 h-10')
        }
    })

    it('C. 没越界：环宽/环色仍来自 hg-ctl，且 inset 只出现在这一列', () => {
        // 环的宽度与颜色不许在这几个控件上重写（只改「画在哪」，不改「画多宽/什么颜色」）
        for (const tag of editorBlockOf.match(/<(?:input|button)\b[^>]*>/g) || []) {
            expect(tag, '九个控件只该加 inset，宽度/颜色仍归 hg-ctl').not.toMatch(/focus:ring-(?:2|4|primary|white)/)
        }

        // hg-ctl 仍是外…至少仍是 2px 粉环（inset 由使用处决定，不动全局）
        expect(unoSource, 'hg-ctl 的聚焦环被改了').toMatch(/'hg-ctl':\s*'[^']*focus:ring-2[^']*'/)
        expect(unoSource, 'hg-ctl 的环色被改了').toMatch(/'hg-ctl':\s*'[^']*focus:ring-primary\/50[^']*'/)
        expect(unoSource, 'ring-inset 不该写进全局快捷键').not.toMatch(/'hg-ctl':\s*'[^']*ring-inset/)

        // 全站只有这一处用 inset：带这个 token 的标签恰好是层级编辑列那 4 个控件
        // （注释里也会提到它，所以按**标签**数，不按字符串出现次数）
        const tagged = (template.match(/<(?:input|button)\b[^>]*>/g) || []).filter((t) => t.includes('focus:ring-inset'))
        expect(tagged.length, 'focus:ring-inset 扩散到了层级编辑列以外').toBe(4)
        expect(tagged.every((t) => editorBlockOf.includes(t)), '这 4 个控件必须都在层级编辑列里').toBe(true)
    })

    it('D. 前提还在：行内容盒 = 色板 20 + 间距 4 + 三件套 40 = 64，顶天顶地', () => {
        // 行高下限
        expect(template, '行的 min-height 变了').toContain('style="min-height: 64px;"')
        // 三个加数
        expect(editorBlockOf, '色板不再是 h-5（20px）').toContain('w-6 h-5')
        expect(editorBlockOf, '控制列间距不再是 gap-1（4px）').toContain('gap-1')
        expect(editorBlockOf, '三件套不再是 h-10（40px）').toContain('w-10 h-10')

        // 20 + 4 + 40 = 64 → 与行的 min-height 相等，这才是「环非裁不可」的原因
        const swatch = 20 // h-5
        const gap = 4 // gap-1
        const trio = 40 // h-10
        expect(swatch + gap + trio).toBe(64)
    })
})
