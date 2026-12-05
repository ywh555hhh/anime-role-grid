/**
 * /hangla 挑错器：结果区计数行的上下留白（B 阶段·美化，第 20 轮）
 *
 * 缘起（headless chrome 390×844 实测）：
 *   结果区容器是 `p-2`（上下各 8），而里面那行「已加载 N 条 / 共 M 条」自己带 `pb-1`，
 *   于是这行文字**上 8 下 4** —— 全页唯一一处半档（4px）的块级内边距。
 *   代价不只是节奏：选中卡片的选中环是 `ring-2`，画在边框盒**外**，
 *   4px 的缝里被它吃掉 2px，环的上沿正好压进这行文字的留白盒
 *   （改前实测：文字行盒底 300 / 计数行盒底 304 / 环顶 302）。
 *
 * 本轮只把 `pb-1` 改成 `pb-2`（8 + 8 对称，环顶退到 306，回到容器留白里），
 * 不动字号 / 色板 / 文案 / 结构。钉四件事：
 *
 *   A. 源码层：计数行是 `pb-2`，模板里再没有 `pb-1`；
 *   B. 渲染层：计数行的下内边距与容器上内边距同为 8（上下对称）；
 *   C. 守卫层：结果区里不许再出现 4px 的纵向内边距（防后来人又塞半档）；
 *   D. 文案：这行的字一个字没改（删/改文案是另一条线的事）。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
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

/** 从 class 串里读纵向内边距（px）：缺哪一边就是 0，不能拿另一边顶上 */
function verticalPadding(classes: string[]): { top: number; bottom: number } {
    const val = (prefix: string): number | null => {
        for (const c of classes) {
            const m = c.match(new RegExp(`^${prefix}-(\\d+)$`))
            if (m) return Number(m[1]) * 4
        }
        return null
    }
    const all = val('p')
    const py = val('py')
    return { top: val('pt') ?? py ?? all ?? 0, bottom: val('pb') ?? py ?? all ?? 0 }
}

const ITEMS = Array.from({ length: 9 }, (_, i) => ({
    id: 91000 + i,
    name: `测试角色 ${i + 1}`,
    images: { large: 'https://example.invalid/cover.jpg' },
}))

/** 挂载 + 打开挑错器 + 搜出 9 条（total 40 → 计数行的「共 M 条」也渲染） */
async function mountWithResults() {
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: ITEMS, total: 40 }) })),
    )
    const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
    const wrapper = mount(HanglaProto, {
        global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
    })
    const addEntry = wrapper.findAll('button').find((b) => b.attributes('aria-label') === '添加')
    expect(addEntry, '第一层的虚线＋入口应该在').toBeTruthy()
    await addEntry!.trigger('click')
    await waitFor(() => wrapper.text().includes('加进榜里'))

    const input = wrapper.find('[data-block="picker-search"] input')
    await input.setValue('测试')
    const search = wrapper.findAll('button').find((b) => b.text().trim() === '搜索')
    await search!.trigger('click')
    await waitFor(() => wrapper.text().includes('已加载 9 条'))
    return wrapper
}

const resultsOf = (wrapper: VueWrapper) => wrapper.find('[data-block="picker-results"]')

function countLineOf(wrapper: VueWrapper) {
    return resultsOf(wrapper)
        .findAll(':scope > *')
        .find((el) => el.text().includes('已加载'))
}

describe('/hangla 结果区计数行的上下留白', () => {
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

    it('A 源码层：计数行是 pb-2，模板里不再有半档的 pb-1', () => {
        expect(template, '计数行改为 pb-2').toMatch(/text-\[10px\] text-gray-400 pb-2/)
        // 只查 class 属性（注释里提到旧值不算）
        expect(template, 'class 里不该再有 pb-1（4px 的块级下留白）').not.toMatch(/class="[^"]*\bpb-1\b/)
    })

    it('B 渲染层：计数行下留白 = 容器上留白 = 8px（上下对称）', async () => {
        wrapper = await mountWithResults()
        const count = countLineOf(wrapper)
        expect(count, '有结果时计数行应该渲染').toBeTruthy()

        const countPad = verticalPadding(count!.classes())
        const boxPad = verticalPadding(resultsOf(wrapper).classes())
        expect(boxPad, '结果区容器仍是 p-2（8/8）').toEqual({ top: 8, bottom: 8 })
        expect(countPad.bottom, '计数行下留白要与上方一致').toBe(boxPad.top)
        expect(countPad.top, '计数行自己不加额外上留白（由容器给）').toBe(0)
    })

    it('C 守卫层：结果区里不许再出现 4px 的纵向内边距', async () => {
        wrapper = await mountWithResults()
        const kids = resultsOf(wrapper).findAll(':scope > *')
        expect(kids.length, '结果区应有计数行与结果网格').toBeGreaterThan(1)
        const offenders = kids
            .filter((el) => {
                const pad = verticalPadding(el.classes())
                return pad.top === 4 || pad.bottom === 4
            })
            .map((el) => el.classes().join(' '))
        expect(offenders, '结果区不许有半档（4px）纵向内边距').toEqual([])
    })

    it('D 文案：这行的字一个字没改', async () => {
        wrapper = await mountWithResults()
        const text = countLineOf(wrapper)!.text().replace(/\s+/g, ' ').trim()
        expect(text).toBe('已加载 9 条 / 共 40 条')
    })
})
