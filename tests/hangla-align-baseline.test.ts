/**
 * /hangla 对齐与基线（B 阶段第 2 条）
 *
 * 本轮只动 padding / 对齐类，不动色板、字号、圆角、阴影、结构。规则见
 * docs/copy-audit-hangla.md 末尾「对齐与基线」一节：
 *
 *   A. 一条左边缘轴：主页面四个纵向区块（header / preview / actions / tipbar）
 *      与挑错器弹框内所有区块容器，内容左边缘都在 8px。
 *      弹框顶栏、常驻加载条、底部提交栏原来是 12px，与同屏其它区块差 4px。
 *   B. 方框里的符号居中：条目上的 ✕ 移除角标原来把字形顶在 16px 圆的左上角；
 *      ▲▼✕ 三件套原来靠 `px-1` 撑宽度，三个按钮宽窄不一、与上方色板不在一条中心轴。
 *   C. 同一行的文字基线：含数字的复合行（已选 N 个 / 已加载 N 条 / 筛选 加到）
 *      一律 `items-center`（文字盒中心对齐）；数字本身是行内 `<b>`，
 *      与两侧 12px 文字共用同一条基线（没有被 block 化）。
 *
 * 断言口径：A 同时查源码与渲染结果（防「只改了源码、渲染没跟上」）；
 * B/C 查渲染后的真实 DOM class。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SFC = path.resolve(__dirname, '../src/pages/HanglaProto.vue')
const source = readFileSync(SFC, 'utf-8')
const template = source.slice(source.indexOf('<template>'))

const SEARCH_ITEM = {
    id: 90001,
    name: '测试角色',
    images: { large: 'https://example.invalid/cover.jpg' },
    platform: 'TV',
}
const SEARCH_ITEM_2 = {
    id: 90002,
    name: '测试角色二',
    images: { large: 'https://example.invalid/cover2.jpg' },
    platform: '剧场版',
}

const okPage = {
    ok: true,
    status: 200,
    json: async () => ({ data: [SEARCH_ITEM, SEARCH_ITEM_2], total: 5 }),
}

/**
 * 必须共处同一条 8px 左边缘轴上的区块容器。
 * 不在表里的两个（filter-sheet 底出面板、导出结果覆盖层）是独立表面：
 * 各自内部统一在 12px（面板标题/正文/底部按钮同为 12），本轮刻意不动。
 */
const LEFT_AXIS_BLOCKS = [
    'header',
    'preview',
    'actions',
    'tipbar',
    'picker-head',
    'picker-targets',
    'picker-search',
    'picker-results',
    'picker-footer',
]

/** 从 class 串里算出左内边距（px），认 p-x / px-x / pl-x 三种写法 */
function leftPadding(classes: string[]): number {
    const pad = (prefix: string): number | null => {
        for (const c of classes) {
            const m = c.match(new RegExp(`^${prefix}-(\\d+)$`))
            if (m) return Number(m[1]) * 4
        }
        return null
    }
    return pad('pl') ?? pad('px') ?? pad('p') ?? 0
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

function classesOf(el: Element): string[] {
    return Array.from(el.classList)
}

describe('/hangla 对齐与基线：一条左边缘轴 / 符号居中 / 行内基线', () => {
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

    it('A1. 源码：左边缘轴上的每个区块容器都是 8px 水平内边距', () => {
        const found = new Map<string, string[]>()
        for (const m of template.matchAll(/class="([^"]*)"[^>]*data-block="([a-z-]+)"/g)) {
            const [, cls, name] = m
            if (!LEFT_AXIS_BLOCKS.includes(name)) continue
            found.set(name, cls.split(/\s+/).filter(Boolean))
        }
        // 防止空跑：9 个区块一个都不能漏
        expect([...found.keys()].sort()).toEqual([...LEFT_AXIS_BLOCKS].sort())

        const offAxis = LEFT_AXIS_BLOCKS.map((name) => ({
            name,
            px: leftPadding(found.get(name)!),
        })).filter((b) => b.px !== 8)

        expect(offAxis, '这些区块的左边缘不在 8px 轴上').toEqual([])
        // 反向对照：原来跑偏的三处（12px）在源码里应当已经不存在
        expect(template).not.toMatch(/px-3 pt-2 flex items-center gap-2" data-block="picker-head"/)
    })

    it('A2. 渲染后：同一批区块在 DOM 上确实是 8px，且逐块对齐', async () => {
        const w = await mountPage()

        // 弹框要打开，弹框内的区块才会出现在 DOM 里
        await w.findAll('button').find((b) => b.text() === '＋')!.trigger('click')
        await waitFor(() => w.text().includes('加进榜里'))

        for (const name of LEFT_AXIS_BLOCKS) {
            const el = (w.element as Element).querySelector(`[data-block="${name}"]`)
            expect(el, `区块 ${name} 没渲染出来`).toBeTruthy()
            expect(leftPadding(classesOf(el!)), `区块 ${name} 的左内边距`).toBe(8)
        }
    })

    it('B1. 层级编辑：▲▼✕ 三件套等宽且字形居中，与色板同一条中心轴', async () => {
        const w = await mountPage()
        await w.findAll('button').find((b) => b.text() === '层级编辑')!.trigger('click')
        await sleep(40)

        const bars = ['上移层级', '下移层级', '删除层级'].map((label) => {
            const el = (w.element as Element).querySelector(`button[aria-label="${label}"]`)
            expect(el, `${label} 按钮没渲染出来`).toBeTruthy()
            return el!
        })

        for (const el of bars) {
            const cls = classesOf(el)
            // 尺寸由「移动端密度」那一轮从 16×16 提到 40×40（手指够不着 16px 的键）；
            // 这里断言的口径不变：三个键同一尺寸、字形居中、与色板同一条中心轴。
            for (const required of ['w-10', 'h-10', 'flex', 'items-center', 'justify-center']) {
                expect(cls, `${el.getAttribute('aria-label')} 缺少 ${required}`).toContain(required)
            }
        }

        // 等宽：三个按钮的盒子类完全一致（只允许背景/文字色不同）
        const boxes = bars.map((el) => classesOf(el).sort().join(' '))
        const shape = (s: string) => s.replace(/\b(bg|text)-\S+/g, '').replace(/\s+/g, ' ').trim()
        expect(new Set(boxes.map(shape)).size, `三件套宽窄不一：${boxes.join(' | ')}`).toBe(1)

        // 中心轴：按钮行与色板都在同一个 items-center 的列里
        const row = bars[0].parentElement!
        expect(classesOf(row)).toContain('items-center')
        const column = row.parentElement!
        expect(classesOf(column), '编辑控件列没在十字方向上都居中').toEqual(
            expect.arrayContaining(['flex', 'items-center', 'justify-center']),
        )
    })

    it('B2. 条目上的 ✕ 移除角标与 ✓ 选中角标都把字形居中', async () => {
        const w = await mountPage()

        // ✓ 选中角标：打开弹框选一个
        await w.findAll('button').find((b) => b.text() === '＋')!.trigger('click')
        await waitFor(() => w.findAll('.grid button').length > 0)
        await w.findAll('.grid button')[0].trigger('click')
        const check = (w.element as Element).querySelector('.grid button .bg-primary')
        expect(check, '选中角标没渲染出来').toBeTruthy()
        expect(classesOf(check!)).toEqual(expect.arrayContaining(['flex', 'items-center', 'justify-center']))

        // ✕ 移除角标：提交进层 + 进编辑模式
        await w.findAll('button').find((b) => b.text().includes('添加到「'))!.trigger('click')
        await sleep(30)
        await w.findAll('button').find((b) => b.text() === '层级编辑')!.trigger('click')
        await sleep(30)

        const remove = (w.element as Element).querySelector('button[aria-label="移除物品"]')
        expect(remove, '条目上的 ✕ 移除角标没渲染出来').toBeTruthy()
        expect(classesOf(remove!)).toEqual(expect.arrayContaining(['flex', 'items-center', 'justify-center']))
    })

    it('C. 同一行的文字基线：含数字的复合行都按中心对齐，数字是行内元素', async () => {
        const w = await mountPage()
        await w.findAll('button').find((b) => b.text() === '＋')!.trigger('click')
        await waitFor(() => w.text().includes('加进榜里'))

        // 「已选 N 个」行：整行 items-center，数字是行内 <b>（继承基线，没被 block 化）
        const footer = (w.element as Element).querySelector('[data-block="picker-footer"]')!
        expect(classesOf(footer)).toContain('items-center')
        const num = footer.querySelector('b')!
        expect(num, '已选数字应该是 <b>').toBeTruthy()
        expect(num.getAttribute('class') ?? '').not.toMatch(/\b(block|inline-block)\b/)

        // 「已加载 N 条 / 共 M 条」常驻条：「数字 + 加载更多按钮」同一行，两个字号不同
        const loadedSpan = Array.from((w.element as Element).querySelectorAll('span')).find((s) =>
            (s.textContent || '').includes('已加载'),
        )
        expect(loadedSpan, '已加载计数没渲染出来').toBeTruthy()
        const bar = loadedSpan!.parentElement!
        expect(classesOf(bar), '计数与按钮那一行没有显式对齐').toContain('items-center')
        const btn = Array.from(bar.querySelectorAll('button')).find((b) => b.textContent!.includes('加载更多'))
        expect(btn, '加载更多按钮应该在计数行里').toBeTruthy()

        // 「加到」+ 层名胶囊行：10px 标签与 11px 胶囊同一行
        const targets = (w.element as Element).querySelector('[data-block="picker-targets"]')!
        expect(classesOf(targets)).toContain('items-center')
        const targetLabel = Array.from(targets.querySelectorAll('span')).find(
            (s) => (s.textContent || '').trim() === '加到',
        )
        expect(targetLabel, '「加到」标签没渲染出来').toBeTruthy()
    })
})
