/**
 * /hangla 挑错器结果卡：名字区固定两行，三列卡片的三条基线才对得上
 *
 * 缘起（headless chrome 390×844，CDP 实测，结果区 3 列网格）：
 *   卡片是 `<button>`，Chrome 会把 button 的内容块**垂直居中**。同一行里只要有一张卡的名字
 *   换行、另一张没换行，两张卡的说明区就相差 12.5px（`leading-tight` 1.25 × 10px 一行），
 *   居中之后整块跟着上下挪一半 —— 实测第一行三张卡：
 *
 *     | 量                | 改前（309 / 315.25 / 315.23） | 改后（309.02 / 309.02 / 309.00） |
 *     | 封面顶             | 差 6.25px                     | 差 0.02px                        |
 *     | 名字顶             | 488.98 / 495.23 / 495.25      | 489 / 489 / 489.02                |
 *     | 评分行顶（基线）    | 517.98 / 511.73 / 511.75      | 518 / 518 / 518.02                |
 *     | 网格行高           | 226.234 / 226.234 / 213.734   | 226.266 / 226.266 / 226.234（统一）|
 *
 *   修法只有一处：名字区补 `min-h-[2.5em]`（= `leading-tight` 1.25 × 2 行）。每张卡的
 *   说明区因此等高，button 的「垂直居中」变成空操作，三条基线自然对齐。
 *
 * 钉住三件事：
 *   1) 源码层：名字那一行必须同时带 `line-clamp-2` 与 `min-h-[2.5em]`，且用 em 表达
 *      （跟着字号阶梯走，不写死 25px）；
 *   2) 渲染层：长名字/短名字混在一起时，每张卡的名字区 class 完全一致 —— 不许只给某些卡加；
 *   3) 源码层反查：不存在「名字区没留两行高」的那一版写法（改回去就红）。
 *
 * 文案：本轮不涉及增删（名字是用户内容，不是界面文案）；页面文案仍 54。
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

/** 名字长度差异极大的一页：第 1 个必然换行，第 2、3 个只有一行 */
const PAGE_MIXED_NAMES = {
    ok: true,
    status: 200,
    json: async () => ({
        data: [
            {
                id: 92001,
                name: 'Bangumi Wiki 动画测试用沙盘',
                date: '2011-08-14',
                platform: 'TV',
                images: { large: 'https://example.invalid/a.jpg' },
                rating: { score: 5.1 },
            },
            {
                id: 92002,
                name: '黑与白的边缘',
                date: '2023-01-01',
                platform: 'WEB',
                images: { large: 'https://example.invalid/b.jpg' },
                rating: { score: 5.0 },
            },
            {
                id: 92003,
                name: '最后的决战',
                date: '2025-01-01',
                platform: 'WEB',
                images: { large: 'https://example.invalid/c.jpg' },
                rating: { score: 4.6 },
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

/** 结果网格里每张卡的「名字区」= 说明区（`.p-1`）的第一个 div */
function nameBoxesOf(wrapper: VueWrapper) {
    const cards = wrapper.find('[data-block="picker-results"]').findAll('.grid > button')
    return cards.map((card) => {
        const box = card.find('.p-1').element.children[0] as HTMLElement
        return { text: box.textContent ?? '', className: box.className }
    })
}

describe('/hangla 结果卡名字区（两行高 → 三列基线对齐）', () => {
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

    it('源码层：名字行留两行高，且用 em 表达（= leading-tight 1.25 × 2 行）', () => {
        const source = readFileSync(path.resolve(process.cwd(), 'src/pages/HanglaProto.vue'), 'utf8')

        const matched = source.match(
            /class="text-\[10px\] font-bold leading-tight line-clamp-2( min-h-\[([\d.]+)em\])?"/,
        )
        expect(matched, '名字那一行的 class 串应该在').toBeTruthy()
        expect(
            matched![2],
            '名字区必须留两行高（leading-tight 1.25 × 2 = 2.5em），否则三列基线对不上',
        ).toBe('2.5')

        // 不许写死 px：字号阶梯一动就失真
        expect(source, '不许用 px 写死名字区高度').not.toMatch(/line-clamp-2 min-h-\[\d+px\]/)
    })

    it('渲染层：长名字与短名字混排时，每张卡的名字区 class 完全一致', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => PAGE_MIXED_NAMES))
        wrapper = await mountAndOpenPicker()

        const boxes = nameBoxesOf(wrapper)
        expect(boxes.length, '三张结果卡都应该在').toBe(3)

        // 先证明这一页真的长短混排（否则这条用例是空跑）
        expect(boxes[0].text.length, '第一张卡的名字要明显更长').toBeGreaterThan(boxes[1].text.length + 6)

        const classes = new Set(boxes.map((b) => b.className))
        expect(classes.size, `名字区 class 必须逐卡一致，实际：${[...classes].join(' | ')}`).toBe(1)
        expect([...classes][0]).toContain('line-clamp-2')
        expect([...classes][0]).toContain('min-h-[2.5em]')
    })

    it('渲染层：本地回落池（网络失败）也走同一套名字区', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => {
            throw new Error('probe-offline')
        }))
        wrapper = await mountAndOpenPicker()

        const boxes = nameBoxesOf(wrapper)
        expect(boxes.length, '回落池应该有卡').toBeGreaterThan(0)
        for (const box of boxes) {
            expect(box.className, `回落池卡片也该留两行高：${box.text}`).toContain('min-h-[2.5em]')
        }
    })

    it('源码层反查：不存在「名字区没留两行高」的旧写法', () => {
        const source = readFileSync(path.resolve(process.cwd(), 'src/pages/HanglaProto.vue'), 'utf8')
        // 旧写法（`line-clamp-2` 后面直接收引号）一旦复活就红
        expect(source, '名字区退回了没有两行高的旧写法').not.toMatch(/line-clamp-2">/)
    })
})
