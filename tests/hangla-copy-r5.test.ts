/**
 * /hangla 原型：R5 数量上限 —— 每区块辅助文字 ≤1 行、整页引导 ≤1 处、空状态 ≤1 句
 *
 * 第 4 轮审计（docs/copy-audit-hangla.md）删掉了四处超配额的辅助文字：
 *   - 忘掉全部记忆（清榜 + 清设置 + 清缓存） → 忘掉全部记忆（括号说明删掉）
 *   - placeholder 搜作品名（留空＝直接看榜） → 搜作品名（第 2 处引导，删）
 *   - 筛选摘要位的「未加筛选」（按钮上没数字就是没筛选，0 信息）
 *   - 没搜到。换个关键词，或清空关键词直接看榜。 → 没搜到（空状态只留 1 句）
 *
 * 这一轮把「数量上限」变成可执行的脚本（backlog 验收：脚本统计每个区块的辅助文字行数）：
 *
 *   A. 逐区块统计：模板里的每个区块容器都带 data-block，测试对每个区块收集
 *      「辅助文字行」（不在控件里的、像句子的、不含数量的文本节点），
 *      对照 `BLOCK_BUDGET`：每块上限 1 行，且必须命中该块的登记模式。
 *   B. 整页引导 ≤1：全页含「虚线」的文本节点只能有 1 处。
 *   C. 空状态 ≤1 句：空结果区块的文本（除按钮）只有 1 段。
 *
 * 数量/状态行（已加载 N 条 / 共 M 条 / 已选 N 个）不计入辅助文字：它们是必需信息，
 * 见 docs/copy-audit-hangla.md「保留项分类核对」。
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
const emptyPage = { ok: true, status: 200, json: async () => ({ data: [], total: 0 }) }

/** 本轮删掉的辅助文字：DOM 与源码里都不许再出现 */
const REMOVED_IN_R5 = [
    '清榜 + 清设置 + 清缓存',
    '留空＝直接看榜',
    '未加筛选',
    '换个关键词',
    '清空关键词直接看榜',
]

/**
 * 每个区块的辅助文字预算。
 * `max` = 允许的辅助文字行数；`allow` = 这些行必须命中的登记模式（登记在审计表里）。
 * 未登记的区块 = 0 行。
 */
const BLOCK_BUDGET: Record<string, { max: number; allow?: RegExp[]; why?: string }> = {
    header: { max: 1, allow: [/从夯到拉的排序头脑战/], why: '品牌 slogan（审计 #1/#2，待拍板①）' },
    preview: { max: 0 },
    actions: { max: 0 },
    tipbar: { max: 1, allow: [/^→ 弹框搜索\/筛选\/排序 → 多选 → 「添加」$/], why: '整页唯一引导（#22）' },
    'picker-head': { max: 0 },
    'picker-targets': { max: 0 },
    'picker-search': { max: 0 },
    'picker-results': { max: 0 },
    'picker-empty': { max: 0 },
    'filter-sheet': { max: 0 },
    'picker-footer': { max: 0 },
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/\d+/g, 'N').trim()

const CONTROLS = new Set(['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A'])

/** 数量/状态行：归一化后含 N（来自数字）。属必需信息，不算辅助文字 */
const isQuantityLine = (s: string) => s.includes('N')

/** 「像一句辅助文字」：带解释性标点，或不带标点但够长（≥8 字） */
const isAuxLike = (s: string) => /[。！？，、＝（）「」→]/.test(s) || s.length >= 8

/**
 * 收集一个区块内的辅助文字。
 * - 跳过控件内部的文字（按钮/输入框里的字是标签，不是说明）；
 * - 跳过嵌套的 data-block 子区块（各自单独统计，避免重复计数）。
 */
function auxLinesOf(root: Element): string[] {
    const out: string[] = []
    const walk = (n: Node) => {
        if (n.nodeType === 3) {
            const t = norm(n.textContent || '')
            if (t && isAuxLike(t) && !isQuantityLine(t)) out.push(t)
            return
        }
        if (n.nodeType !== 1) return
        const el = n as Element
        if (el !== root && el.hasAttribute('data-block')) return
        if (CONTROLS.has(el.tagName)) return
        el.childNodes.forEach(walk)
    }
    walk(root)
    return out
}

/** 一个区块里所有可读文本（含控件，用于空状态这类需要看全的断言） */
function allTextsOf(root: Element): string[] {
    const out: string[] = []
    const walk = (n: Node) => {
        if (n.nodeType === 3) {
            const t = norm(n.textContent || '')
            if (t) out.push(t)
            return
        }
        if (n.nodeType !== 1) return
        const el = n as Element
        if (el !== root && el.hasAttribute('data-block')) return
        el.childNodes.forEach(walk)
    }
    walk(root)
    return out
}

/** 整页所有可读文本（不跳过 data-block 边界，用于统计全页引导数） */
function everyTextOf(root: Element): string[] {
    const out: string[] = []
    const walk = (n: Node) => {
        if (n.nodeType === 3) {
            const t = norm(n.textContent || '')
            if (t) out.push(t)
            return
        }
        if (n.nodeType !== 1) return
        ;(n as Element).childNodes.forEach(walk)
    }
    walk(root)
    return out
}

function findButton(wrapper: VueWrapper, text: string) {
    return wrapper.findAll('button').find((b) => b.text().trim() === text)
}

function blockOf(wrapper: VueWrapper, name: string): Element | null {
    return (wrapper.element as Element).querySelector(`[data-block="${name}"]`)
}

describe('/hangla R5 每区块辅助文字 ≤1 行', () => {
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

    async function mountPage(initial = okPage) {
        vi.stubGlobal('fetch', vi.fn(async () => initial))
        const Page = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(Page, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        await waitFor(() => wrapper!.text().includes('导出图片'))
        await sleep(80)
        return wrapper!
    }

    /** 所有出现过的区块（首屏 + 调试面板 + 挑错器 + 空结果 + 筛选面板） */
    async function walkAllStates(w: VueWrapper) {
        const seen = new Set<string>()
        const snapshot = () => {
            ;(w.element as Element).querySelectorAll('[data-block]').forEach((el) => {
                const name = el.getAttribute('data-block')!
                seen.add(name)
                const budget = BLOCK_BUDGET[name] ?? { max: 0 }
                const lines = auxLinesOf(el)
                expect(
                    lines.length,
                    `区块「${name}」有 ${lines.length} 行辅助文字（上限 ${budget.max}）：${lines.join(' ｜ ')}`,
                ).toBeLessThanOrEqual(budget.max)
                if (budget.allow) {
                    for (const line of lines) {
                        expect(
                            budget.allow.some((re) => re.test(line)),
                            `区块「${name}」出现未登记的辅助文字：${line}${budget.why ? `（该块只允许：${budget.why}）` : ''}`,
                        ).toBe(true)
                    }
                }
            })
        }

        snapshot() // 首屏
        await findButton(w, '看状态')!.trigger('click')
        snapshot() // 调试面板
        await findButton(w, '层级编辑')!.trigger('click')
        snapshot() // 层级编辑
        await w.findAll('button').find((b) => b.text().includes('未填排表人'))!.trigger('click')
        await waitFor(() => w.text().includes('显示名字'))
        snapshot() // 导出设置展开（多了一个占位符，不是辅助文字）

        // 挑错器：有结果
        await findButton(w, '＋')!.trigger('click')
        await waitFor(() => w.findAll('.grid button').length > 0)
        snapshot()

        // 筛选面板
        await w.findAll('button').find((b) => b.text().startsWith('筛选'))!.trigger('click')
        await waitFor(() => w.text().includes('清空全部'))
        snapshot()
        await findButton(w, '完成')!.trigger('click')

        // 空结果
        vi.stubGlobal('fetch', vi.fn(async () => emptyPage))
        await findButton(w, '搜索')!.trigger('click')
        await waitFor(() => w.text().includes('没搜到'))
        snapshot()

        return seen
    }

    it('每个区块的辅助文字都 ≤1 行，且只出现登记过的那一处引导', async () => {
        const w = await mountPage()
        const seen = await walkAllStates(w)

        // 登记的区块都应真实出现在 DOM 里（否则上面的断言等于没跑）
        expect([...seen].sort()).toEqual(Object.keys(BLOCK_BUDGET).sort())
    })

    it('整页只剩 1 处引导（含「虚线」的文本只出现一次）', async () => {
        const w = await mountPage()
        await walkAllStates(w)
        const guides = everyTextOf(w.element as Element).filter((t) => t.includes('虚线'))
        expect(guides.length, `整页引导应只有 1 处，实际：${guides.join(' ｜ ')}`).toBe(1)
        // 且这一处就在提示条里，提示条是唯一解释「虚线＋怎么用」的地方
        expect(blockOf(w, 'tipbar')!.textContent).toContain('弹框搜索/筛选/排序')
    })

    it('空状态只有 1 句，且不再是两句黏在一起', async () => {
        const w = await mountPage(emptyPage)
        await findButton(w, '＋')!.trigger('click')
        await waitFor(() => !!blockOf(w, 'picker-empty'))

        const empty = blockOf(w, 'picker-empty')!
        // 未加筛选时：空状态里只有这一句话，没有额外的指引按钮
        const texts = allTextsOf(empty)
        expect(texts).toEqual(['没搜到'])
        expect(empty.textContent!.trim().endsWith('。')).toBe(false)
    })

    it('删掉的四处辅助文字在 DOM 与源码里都不再出现', async () => {
        const w = await mountPage()
        await walkAllStates(w)
        const domText = w.text()

        const source = readFileSync(path.resolve(__dirname, '../src/pages/HanglaProto.vue'), 'utf-8')
        for (const gone of REMOVED_IN_R5) {
            expect(domText, `DOM 里仍有：${gone}`).not.toContain(gone)
            expect(source, `源码里仍有：${gone}`).not.toContain(gone)
        }
    })

    it('必需信息（数量/状态）没有被一起削掉', async () => {
        const w = await mountPage()
        await findButton(w, '＋')!.trigger('click')
        await waitFor(() => w.findAll('.grid button').length > 0)
        const text = norm(w.text())
        expect(text).toContain('已加载 N 条')
        expect(text).toContain('共 N 条')
        expect(text).toContain('已选 N 个')

        // 调试图层面板：按钮标签仍在（R5 删了括号说明，第 28 轮补了「（不可撤销）」）
        await findButton(w, '关闭')?.trigger('click')
        await sleep(10)
        await findButton(w, '看状态')!.trigger('click')
        expect(w.text()).toContain('忘掉全部（不可撤销）')
    })
})
