/**
 * /hangla 挑错器结果卡：卡片内容改成**顶对齐**，缺元信息行的卡才不会被居中往下推
 *
 * 缘起（headless chrome 390×844，CDP 实测，结果区 3 列网格）：
 *   卡片是 `<button>`，Chrome 把它的内容块**垂直居中**。上一轮已经用
 *   `min-h-[2.5em]` 把「名字换行 vs 不换行」拉平（差 12.5px → 0.02px），
 *   但还有另一半：同一行里只要有一张卡**少了元信息行**（评分/年份/平台三缺一），
 *   它的说明区就短 15.2px，居中的那一半又把整块往下推 7.6px。
 *
 *     | 量       | 改前（混合页：第 3 张没有元信息） | 改后 |
 *     | 封面顶    | 309 / 309 / **316.61**（差 7.61px）| 309 / 309 / 309（差 0.02px）|
 *     | 名字顶    | 488.98 / 488.98 / 496.63         | 488.98 / 488.98 / 489.02   |
 *     | 卡片高    | 226.23                            | 226.23（未变）             |
 *     | 封面尺寸  | 117.33 × 175.98                   | 117.33 × 175.98（未变）    |
 *
 *   修法一处：卡片的 class 加 `flex flex-col`（内容从卡片上沿排，空出来的那截留在底部）。
 *   没有改 display 之外的任何东西：`aspect-[2/3]` 的封面尺寸、选中角标（top-1 right-1）、
 *   已入榜角标（top-1 left-1）、边框、圆角、字号、色板逐字未动。
 *
 * 钉住三件事：
 *   1) 源码层：结果卡的 class 串里必须有 `flex` + `flex-col`，且不许再出现把内容居中的
 *      `items-center` / `justify-center`（那会让居中的位移回来）；
 *   2) 渲染层：三张结果卡的 class 逐卡一致，且都带 `flex flex-col`（不许只给某些卡加）；
 *   3) 源码层反查 + 结构守卫：名字区的两行高仍在（它守卡片**内部**对齐，两件事不能互相取代），
 *      并且演示「混合页」的用例证明这条修的是真事 —— 元信息行该在的还在、该没的没渲染。
 *
 * 文案：本轮不涉及增删（卡名与评分是用户/接口内容，不是界面文案）；页面文案仍 54。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

/**
 * 一页「混合」数据：前两条有评分/年份/平台，第三条三样全无。
 * 这就是会触发居中位移的那一页（缺元信息行的卡说明区短 15.2px）。
 */
const PAGE_MIXED_META = {
    ok: true,
    status: 200,
    json: async () => ({
        data: [
            {
                id: 93001,
                name: '黑与白的边缘',
                date: '2023-01-01',
                platform: 'WEB',
                images: { large: 'https://example.invalid/a.jpg' },
                rating: { score: 5.0 },
            },
            {
                id: 93002,
                name: '最后的决战',
                date: '2025-01-01',
                platform: 'WEB',
                images: { large: 'https://example.invalid/b.jpg' },
                rating: { score: 4.6 },
            },
            {
                id: 93003,
                name: '还没人打分的条目',
                images: { large: 'https://example.invalid/c.jpg' },
            },
        ],
        total: 3,
    }),
}

/** 挂载 + 打开挑错器（用第一层的「虚线＋」） */
async function mountAndOpenPicker() {
    const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
    const wrapper = mount(HanglaProto, {
        global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
    })
    const addEntry = wrapper.findAll('button').find((b) => b.attributes('aria-label') === '添加')
    expect(addEntry, '第一层的虚线＋入口应该在').toBeTruthy()
    await addEntry!.trigger('click')
    await waitFor(() => wrapper.text().includes('加进榜里'))
    await waitFor(() => !wrapper.text().includes('搜索中…'))
    return wrapper
}

function cardsOf(wrapper: VueWrapper) {
    return wrapper.find('[data-block="picker-results"]').findAll('.grid > button')
}

describe('/hangla 结果卡（顶对齐 → 缺元信息行的卡不再被居中下推）', () => {
    let wrapper: VueWrapper | null = null
    const source = () => readFileSync(path.resolve(process.cwd(), 'src/pages/HanglaProto.vue'), 'utf8')

    beforeEach(() => {
        window.localStorage.clear()
        window.sessionStorage.clear()
    })

    afterEach(() => {
        wrapper?.unmount()
        wrapper = null
        vi.unstubAllGlobals()
    })

    it('源码层：结果卡是顶对齐的 flex 列，且不许再把内容居中', () => {
        const src = source()
        const card = src.match(/class="([^"]*\brounded-lg overflow-hidden bg-white border text-left[^"]*)"/)
        expect(card, '结果卡的 class 串应该在').toBeTruthy()

        const cls = card![1]
        expect(cls, '结果卡必须是 flex 列（否则 button 的垂直居中会把短卡往下推）').toMatch(/\bflex\b/)
        expect(cls, '结果卡必须是 flex-col').toContain('flex-col')

        // 居中的两个类一旦回来，位移就回来
        expect(cls, '结果卡不许带 items-center').not.toContain('items-center')
        expect(cls, '结果卡不许带 justify-center').not.toContain('justify-center')
    })

    it('渲染层：混合页里每张卡都顶对齐，class 逐卡一致', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => PAGE_MIXED_META))
        wrapper = await mountAndOpenPicker()

        const cards = cardsOf(wrapper)
        expect(cards.length, '三张结果卡都应该在').toBe(3)

        // 先证明这一页真的是混合的（否则这条用例是空跑）
        const metaRows = cards.map((c) => c.find('.p-1').element.children.length)
        expect(metaRows, '前两张卡有元信息行、第三张没有 —— 这一页就是会触发位移的那种').toEqual([2, 2, 1])

        const classes = new Set(cards.map((c) => c.attributes('class') ?? ''))
        expect(classes.size, `结果卡 class 必须逐卡一致，实际：${[...classes].join(' | ')}`).toBe(1)
        const cls = [...classes][0]
        expect(cls).toMatch(/\bflex\b/)
        expect(cls).toContain('flex-col')
    })

    it('渲染层：卡片内部的两行高仍在（顶对齐不取代名字区等高）', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => PAGE_MIXED_META))
        wrapper = await mountAndOpenPicker()

        for (const card of cardsOf(wrapper)) {
            const nameRow = card.find('.p-1').element.children[0] as HTMLElement
            expect(nameRow.className, '名字区仍要留两行高').toContain('min-h-[2.5em]')
        }
    })

    it('源码层反查：退回「卡片不顶对齐」的旧写法就红', () => {
        const src = source()
        // 旧写法：class 直接以 `relative rounded-lg …` 开头（没有 flex flex-col）
        expect(src, '结果卡退回了没有顶对齐的旧写法').not.toMatch(
            /class="relative rounded-lg overflow-hidden bg-white border text-left/,
        )
        // 角标仍是相对卡片绝对定位（改成 flex 不许把它们挪进流里）
        expect(src, '选中角标要仍在卡片右上角绝对定位').toContain('absolute top-1 right-1 w-5 h-5')
        expect(src, '已入榜角标要仍在卡片左上角绝对定位').toContain('absolute top-1 left-1 max-w-[74px]')
    })
})
