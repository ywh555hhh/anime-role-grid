/**
 * /hangla 挑错器弹框的「块缝分隔线」（B 阶段·美化，第 25 轮）
 *
 * 缘起：弹框是六块上下堆叠的白色区块（顶栏 / 目标层 / 类型 tab / 搜索 / 结果 / 底栏），
 * 每一条块缝都是「8 + 1px 分隔线 + 8 = 17px」。只有顶栏下面那条是裸的 ——
 * 顶栏没有 `border-b`，于是它是全弹框唯一一条 **白 → 白、无线、且矮 1px（16px）** 的缝。
 *
 *   390×844 headless chrome 实测（改前）：
 *     关闭键底 48 → 层胶囊顶 64 = **16px**，无 1px 线   ← 独一份
 *     层胶囊底 → 类型 tab 顶            = 17px（8 + 1px + 8）
 *     类型 tab 底 → 搜索框顶            = 17px
 *     筛选键底 → 计数行顶               = 17px
 *
 * 一条 1px `border-gray-100` 的代价/收益（改后）：顶栏 56 → 57、那条缝 16 → 17、
 * 结果区 505 → 504，其余区块位置与 40px 的键逐条未变。
 *
 * 钉四件事：
 *
 *   A. 源码层：`picker-head` 的 class 里有 `border-b` + `border-gray-100`，
 *      且仍是 `py-2`（不许把第 15 轮定下的上下对称内边距改回去）；
 *   B. 渲染层：顶栏紧邻的下一个块就是目标层，两者都是白底 —— 这条缝必须有序；
 *   C. 守卫层：弹框里每个 `data-block` 的下边界都要有分隔（自身 `border-b`，
 *      或紧邻的下一个元素 `border-t*`），不许再出现裸缝；
 *   D. 相邻白底块必须分隔：直接按「元素兄弟」遍历，绕过 `data-block` 标记
 *      （类型 tab 行没有 `data-block`，只看 C 会漏掉它）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

const classes = (el: Element) => Array.from(el.classList)

/** 下边界有分隔线：`border-b` / `border-b-2` 这类（`border-gray-100` 是颜色，不算） */
const bottomSeparated = (el: Element) => classes(el).some((c) => /^border-b(-\d+)?$/.test(c))
/** 上边界有分隔线：`border-t` / `border-t-2` */
const topSeparated = (el: Element) => classes(el).some((c) => /^border-t(-\d+)?$/.test(c))
const isWhite = (el: Element) => classes(el).includes('bg-white')

describe('/hangla 挑错器弹框的块缝分隔线', () => {
    let wrapper: VueWrapper | null = null

    beforeEach(() => {
        window.localStorage.clear()
        window.sessionStorage.clear()
    })

    afterEach(() => {
        wrapper?.unmount()
        wrapper = null
    })

    async function openPicker() {
        const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(HanglaProto, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        await waitFor(() => wrapper!.findAll('button').length > 0)
        await wrapper.find('button[aria-label="添加"]').trigger('click')
        await waitFor(() => wrapper!.text().includes('加进榜里'))
        return wrapper
    }

    /** 弹框根节点 = 顶栏的父元素 */
    function dialogRoot(w: VueWrapper): Element {
        const head = (w.element as Element).querySelector('[data-block="picker-head"]')
        expect(head, 'picker-head 没找到').toBeTruthy()
        return head!.parentElement!
    }

    it('A. 源码层：顶栏带 1px 灰色下分隔线，且上下内边距仍是 8/8', () => {
        const head = template.match(/class="([^"]*)" data-block="picker-head"/)
        expect(head, 'picker-head 容器没找到').toBeTruthy()
        const list = head![1].split(/\s+/)
        expect(list).toContain('border-b')
        expect(list).toContain('border-gray-100')
        // 第 15 轮的成果不能被顺手改回去
        expect(list).toContain('py-2')
        expect(list).not.toContain('pt-2')
    })

    it('B. 渲染层：顶栏下面是目标层，两者都是白底 —— 这条缝必须有序', async () => {
        const w = await openPicker()
        const head = (w.element as Element).querySelector('[data-block="picker-head"]')!
        const next = head.nextElementSibling!
        expect(next.getAttribute('data-block')).toBe('picker-targets')
        expect(isWhite(head)).toBe(true)
        expect(isWhite(next)).toBe(true)
        expect(bottomSeparated(head), '顶栏下面这条白→白的缝没有分隔线').toBe(true)
        // 标题与关闭键仍在（改的只是边框）
        expect((head as HTMLElement).textContent).toContain('加进榜里')
        expect(head.querySelector('button[aria-label="关闭"]')).toBeTruthy()
    })

    it('C. 守卫层：弹框里每个 data-block 的下边界都有分隔线', async () => {
        const w = await openPicker()
        const root = dialogRoot(w)
        const blocks = Array.from(root.querySelectorAll('[data-block]'))
        expect(blocks.length, '弹框区块数不对').toBeGreaterThanOrEqual(5)

        const naked = blocks
            .map((el) => {
                const next = el.nextElementSibling
                const separated = bottomSeparated(el) || (next ? topSeparated(next) : true)
                return { name: el.getAttribute('data-block'), separated }
            })
            .filter((b) => !b.separated)

        expect(naked, '这些弹框区块下面没有分隔线（会和下一块漂在一起）').toEqual([])
    })

    it('D. 相邻的两个白底块之间必须有分隔线（按元素兄弟遍历，不看 data-block）', async () => {
        const w = await openPicker()
        const root = dialogRoot(w)
        const kids = Array.from(root.children).filter((el) => el.tagName === 'DIV')

        const nakedPairs: string[] = []
        for (let i = 0; i < kids.length - 1; i++) {
            const a = kids[i]
            const b = kids[i + 1]
            if (!isWhite(a) || !isWhite(b)) continue
            if (bottomSeparated(a) || topSeparated(b)) continue
            nakedPairs.push(`${a.getAttribute('data-block') ?? a.tagName} | ${b.getAttribute('data-block') ?? b.tagName}`)
        }

        expect(nakedPairs, '这些相邻白底块之间没有分隔线').toEqual([])
    })
})
