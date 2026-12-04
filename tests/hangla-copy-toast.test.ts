/**
 * /hangla 原型：撤销提示条文案 ≤15 字，且不解释「为什么」
 *
 * 第 7 轮（docs/copy-audit-hangla.md）的对象是 `14e87c9` 给「重置」加的那条提示条：
 * 重置不可逆 → 6 秒内显示「撤销」。这一轮的验收只有两条：
 *
 *   1. 提示条文本字数 ≤15；
 *   2. 撤销行为仍有测试覆盖。
 *
 * 字数本来就没超（8 字 / 9 字），超的是**后半截在复述按钮标签**：
 * 「重置」→「为默认层级」、「撤销」→「重置前的榜单」，两句都是把刚点过的那个词的宾语再说一遍。
 * 按 R2 删掉复述部分、只留状态动词，于是本轮**删 2 处、共 11 个汉字**：
 * `已重置为默认层级` → `已重置`、`已恢复重置前的榜单` → `已恢复`。
 * 两句都还在告诉用户「刚刚发生了什么」，而「撤销」按钮本身就是出路，没有任何不可逆信息被删。
 *
 * 断言：
 *
 *   A. 重置后的提示条：汉字数 ≤15，且只由「状态 + 撤销」两部分组成；
 *   B. 点了撤销之后：状态换句、动作收走、撤销栈被消费 → 说明提示条真的接到了撤销，不是死文案；
 *   C. 源码里所有 showToast 文案（含模板串）骨架都 ≤15 汉字，且不含解释「为什么」的词；
 *   D. 本轮删掉的两个复述半句，DOM 与源码里都不再出现。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SEARCH_ITEM = {
    id: 90001,
    name: '测试角色',
    images: { large: 'https://example.invalid/cover.jpg' },
    platform: 'TV',
}

vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ data: [SEARCH_ITEM], total: 1 }),
    })),
)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

/** 口径同 docs/copy-audit-hangla.md：只数汉字，占位/数字/标点/空白不计 */
const hanCount = (s: string) => (s.match(/[\u4e00-\u9fa5]/g) ?? []).length

/** 「解释为什么」的句式词：提示条只说发生了什么，不许讲原因 */
const WHY_WORDS = /因为|由于|所以|原因|为了|其实|说明|请注意|提示：/

/** 本轮的限额 */
const TOAST_HAN_LIMIT = 15

/** 重置后 / 撤销后 的两句状态（DOM 归一化后） */
const RESET_TOAST = '已重置'
const UNDONE_TOAST = '已恢复'
const UNDO_LABEL = '撤销'

/** 本轮删掉的复述半句：DOM 与源码里都不许再出现 */
const REMOVED_IN_R7 = ['为默认层级', '重置前的榜单']

function findButton(wrapper: VueWrapper, text: string) {
    return wrapper.findAll('button').find((b) => b.text().trim() === text)
}

/** 提示条容器：右下角常驻的 fixed 层，靠它独有的定位类找，不靠文案 */
function toastBar(wrapper: VueWrapper) {
    return wrapper
        .findAll('div')
        .find((d) => d.classes().includes('bottom-32') && d.classes().includes('z-[70]'))
}

const toastText = (wrapper: VueWrapper) => (toastBar(wrapper)?.text() ?? '').replace(/\s+/g, '')

describe('/hangla 撤销提示条文案', () => {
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

    it('重置后的提示条 ≤15 个汉字，且只有「状态 + 撤销」两部分', async () => {
        const w = await mountPage()
        expect(toastBar(w), '重置前不该有提示条').toBeUndefined()

        await findButton(w, '重置')!.trigger('click')

        const text = toastText(w)
        expect(text, '提示条应该出现').not.toBe('')
        // 文案本体 + 动作标签，逐字对上（不是「更短的废话」，也不是「更长的解释」）
        expect(text).toBe(`${RESET_TOAST}${UNDO_LABEL}`)
        expect(hanCount(text)).toBeLessThanOrEqual(TOAST_HAN_LIMIT)
        expect(text).not.toMatch(WHY_WORDS)
        for (const gone of REMOVED_IN_R7) {
            expect(w.text(), `复述半句还在：${gone}`).not.toContain(gone)
        }
        // 动作必须可点，否则这条 6 秒提示等于一张海报
        const undoBtn = toastBar(w)!.findAll('button')
        expect(undoBtn.map((b) => b.text().trim())).toEqual([UNDO_LABEL])
    })

    it('点提示条上的撤销：状态换句、动作收走、撤销栈被消费', async () => {
        const w = await mountPage()

        // 空榜时工具栏的撤销是光杆「撤销」（无步数）
        expect(findButton(w, '撤销'), '空榜时工具栏撤销无步数').toBeTruthy()

        await findButton(w, '重置')!.trigger('click')
        // 重置本身进了撤销栈 → 工具栏出现步数
        expect(findButton(w, '撤销 1'), '重置前必须留快照').toBeTruthy()

        await toastBar(w)!.findAll('button')[0].trigger('click')

        const text = toastText(w)
        expect(text).toBe(UNDONE_TOAST)
        expect(hanCount(text)).toBeLessThanOrEqual(TOAST_HAN_LIMIT)
        expect(text).not.toMatch(WHY_WORDS)
        // 动作是一次性的：撤销完之后提示条上不再挂着「撤销」，避免点到已过期的动作
        expect(toastBar(w)!.findAll('button')).toHaveLength(0)
        // 撤销栈被消费（步数归零），说明提示条接的是真的 undo()
        expect(findButton(w, '撤销'), '撤销后步数归零').toBeTruthy()
        expect(w.text()).toContain('夯')
    })

    it('源码里所有 showToast 文案骨架 ≤15 汉字，且都不解释为什么', () => {
        const source = readFileSync(path.resolve(__dirname, '../src/pages/HanglaProto.vue'), 'utf8')

        const literals = [...source.matchAll(/showToast\(\s*'([^']*)'/g)].map((m) => m[1])
        const templates = [...source.matchAll(/showToast\(\s*`([^`]*)`/g)].map((m) =>
            // 去掉 ${…} 运行时插值：数字与层名是值，不占字数
            m[1].replace(/\$\{[^}]*\}/g, ''),
        )
        const labels = [...source.matchAll(/label:\s*'([^']*)'/g)].map((m) => m[1])
        const copies = [...literals, ...templates, ...labels]

        // 别空跑：两句撤销状态 + 动作标签至少要在
        expect(literals).toContain(RESET_TOAST)
        expect(literals).toContain(UNDONE_TOAST)
        expect(labels).toContain(UNDO_LABEL)
        expect(copies.length).toBeGreaterThanOrEqual(3)

        for (const copy of copies) {
            expect(hanCount(copy), `提示条文案超 15 字：${copy}`).toBeLessThanOrEqual(TOAST_HAN_LIMIT)
            expect(copy, `提示条文案在解释「为什么」：${copy}`).not.toMatch(WHY_WORDS)
        }
        // 本轮删掉的复述半句不许回到源码里（两条分支都算）
        for (const gone of REMOVED_IN_R7) {
            expect(source, `复述半句还在源码里：${gone}`).not.toContain(gone)
        }
    })
})
