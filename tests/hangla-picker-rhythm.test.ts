/**
 * /hangla 挑错器弹框的竖向节奏（B 阶段·美化，第 15 轮）
 *
 * 缘起：`picker-head` 是弹框里唯一上下内边距不对称的区块 —— 它是 `px-2 pt-2`（无 `pb`），
 * 而其余五个区块（目标层 / 类型 tab / 搜索 / 结果 / 底部提交）与常驻加载条都是 `py-2`。
 * 后果（390×844 headless chrome 实测）：
 *
 *   关闭键底 48 → 目标层胶囊顶 56 = **8px**   ← 独一份的「半档缝」
 *   目标层胶囊底 96 → 类型 tab 顶 113   = 17px （8 + 1px 分隔线 + 8）
 *   类型 tab 底 153 → 搜索框顶 170      = 17px
 *   筛选键底 260   → 计数行顶 277       = 17px
 *
 * 本轮只把顶栏补成 `py-2`（不改色板 / 字号 / 圆角 / 阴影 / 结构 / 文案），钉三件事：
 *
 *   A. 源码层：`picker-head` 的 class 里有 `py-2`，且不再出现只给上半边的 `pt-2`；
 *   B. 渲染层：真实 DOM 上顶栏同时有 `pt-2` 与 `pb-2` 的等效（`py-2`），关闭键仍 40×40；
 *   C. 守卫层：弹框内所有 `data-block` 区块的纵向内边距必须上下对称 ——
 *      防后来人再往某一块里塞个 `pt-3` 把节奏改回去。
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

/** 从 class 串里读纵向内边距（px）：py-N 为上下同值，pt-N / pb-N 各管一边 */
function verticalPadding(classes: string[]): { top: number; bottom: number } | null {
    const val = (prefix: string): number | null => {
        for (const c of classes) {
            const m = c.match(new RegExp(`^${prefix}-(\\d+)$`))
            if (m) return Number(m[1]) * 4
        }
        return null
    }
    const all = val('p')
    const py = val('py')
    const top = val('pt') ?? py ?? all
    const bottom = val('pb') ?? py ?? all
    if (top === null && bottom === null) return null
    // 缺了哪一边就是 0 —— 不能拿另一边顶上，否则 `pt-2` 会被当成「上下都 8」，不对称就查不出来
    return { top: top ?? 0, bottom: bottom ?? 0 }
}

describe('/hangla 挑错器弹框竖向节奏', () => {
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
        return wrapper
    }

    async function openPicker() {
        const w = await mountPage()
        await w.find('button[aria-label="添加"]').trigger('click')
        await waitFor(() => w.text().includes('加进榜里'))
        return w
    }

    it('A. 源码层：顶栏是全 `py-2`，不再是只有上半边的 `pt-2`', () => {
        const head = template.match(/class="([^"]*)" data-block="picker-head"/)
        expect(head, 'picker-head 容器没找到').toBeTruthy()
        const classes = head![1].split(/\s+/)
        expect(classes).toContain('py-2')
        expect(classes).not.toContain('pt-2')
        expect(verticalPadding(classes)).toEqual({ top: 8, bottom: 8 })
    })

    it('B. 渲染层：顶栏上下都是 8px，关闭键仍是 40×40', async () => {
        const w = await openPicker()
        const head = (w.element as Element).querySelector('[data-block="picker-head"]')!
        expect(head).toBeTruthy()
        expect(verticalPadding(Array.from(head.classList))).toEqual({ top: 8, bottom: 8 })

        const close = head.querySelector('button[aria-label="关闭"]')!
        expect(close, '关闭键没找到').toBeTruthy()
        for (const cls of ['w-10', 'h-10']) {
            expect(close.classList.contains(cls), `关闭键缺 ${cls}`).toBe(true)
        }
        expect((head as HTMLElement).textContent).toContain('加进榜里')
    })

    it('C. 守卫层：弹框内每个 data-block 的纵向内边距都上下对称', async () => {
        const w = await openPicker()
        const root = (w.element as Element).querySelector('[data-block="picker-head"]')!.parentElement!
        const blocks = Array.from(root.querySelectorAll('[data-block]'))
        expect(blocks.length).toBeGreaterThanOrEqual(5)

        const asymmetric = blocks
            .map((el) => ({
                name: el.getAttribute('data-block'),
                pad: verticalPadding(Array.from(el.classList)),
            }))
            .filter((b) => b.pad && b.pad.top !== b.pad.bottom)

        expect(
            asymmetric,
            '这些弹框区块的上下内边距不对称（会在块之间留下半档的缝）',
        ).toEqual([])
    })

    it('D. 每个弹框区块的上下内边距都落在 8px 档（4 的倍数，且同用一档）', async () => {
        const w = await openPicker()
        const root = (w.element as Element).querySelector('[data-block="picker-head"]')!.parentElement!
        const pads = Array.from(root.querySelectorAll('[data-block]'))
            .map((el) => verticalPadding(Array.from(el.classList)))
            .filter((p): p is { top: number; bottom: number } => p !== null)

        // 弹框是有分隔线的上下堆叠：每块 8 + 8 + 1px 线 = 16~17px 的块间距
        expect(new Set(pads.map((p) => p.top))).toEqual(new Set([8]))
        expect(new Set(pads.map((p) => p.bottom))).toEqual(new Set([8]))
    })
})
