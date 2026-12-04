/**
 * /hangla 原型：区块标题下不许再有「复述标题的说明」（R3）
 *
 * 第 3 轮审计（docs/copy-audit-hangla.md）结论：本页 R3 命中 0 —— 页面上没有
 * 「标题：项目设置 / 说明：在这里配置你的项目」这类副句。既然没有可删的，
 * 这一轮就把「没有」变成一条会红的断言：
 *
 *   A. 辅助句清单守卫：把挂载后 DOM 里所有「句子感」的文本（≥10 字或带句号）
 *      收集起来，逐条必须命中白名单（每条都在审计表里登记过规则与理由）。
 *      以后谁再往页面里塞一句解释性文字，这条测试立刻红。
 *   B. R3 直接断言：每个区块标题（加进榜里 / 筛选 / 排序 / 年份 / 名次 / 平台）
 *      的同级文本里不许出现第二句说明 —— 标题栏除了标题本身只剩关闭按钮。
 *
 * 覆盖的状态：首屏 / 状态面板 / 层级编辑 / 导出设置展开 / 挑错器有结果 /
 * 筛选面板 / 搜索空结果 / 网络失败回落。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'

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

/**
 * 页面里允许存在的「句子」（非标签、非数量、非状态值）。
 * 每条都必须能在 docs/copy-audit-hangla.md 里找到对应行号与保留理由。
 * 数字统一归一成 N，避免被条数变化打红。
 */
const ALLOWED_SENTENCES: Array<{ match: RegExp; why: string }> = [
    { match: /^从夯到拉的排序头脑战$/, why: '品牌 slogan（审计 #1/#2，待拍板①）' },
    { match: /^· 未填排表人 · 显示名字 · 有二维码$/, why: '导出设置折叠态摘要 = 状态值（#10）' },
    { match: /^→ 弹框搜索\/筛选\/排序 → 多选 → 「添加」$/, why: '整页唯一引导（#22，R5 配额）' },
    { match: /^忘掉全部记忆（清榜 \+ 清设置 \+ 清缓存）$/, why: '调试面板按钮，作用域说明（#8，留给 R5 轮）' },
    { match: /^没搜到。换个关键词，或清空关键词直接看榜。$/, why: '空状态 1 句（#38，留给 R5 轮）' },
    { match: /^网络请求失败，已回落到本地 N 个角色（.*）$/, why: '状态 + 数据范围（#43）' },
    // 调试面板（仅「看状态」开启时可见，#9/#63）
    { match: /^tiers: /, why: '调试面板数值' },
    { match: /^total: /, why: '调试面板数值' },
    { match: /^search: /, why: '调试面板数值' },
    { match: /^cache: /, why: '调试面板数值' },
]

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/\d+/g, 'N').trim()

/**
 * 是否像一句「文案」：带标点，或不带标点但够长。
 * 数据值（角色名等，可能在回落数据里是日文）不算文案 —— 这里排除假名，
 * 免得把搜索结果里的角色名当成新写的说明句。
 */
const isCopyLike = (s: string) =>
    /[。！？，、·→（）]/.test(s) || (s.length >= 10 && !/[\u3040-\u30ff\u30a0-\u30ff]/.test(s))

function collectSentences(root: Element): string[] {
    const out: string[] = []
    const walk = (n: Node) => {
        if (n.nodeType === 3) {
            const t = norm(n.textContent || '')
            if (t && isCopyLike(t)) out.push(t)
            return
        }
        if (n.nodeType !== 1) return
        const el = n as Element
        if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return
        el.childNodes.forEach(walk)
    }
    walk(root)
    return out
}

function findButton(wrapper: VueWrapper, text: string) {
    return wrapper.findAll('button').find((b) => b.text().trim() === text)
}

const okPage = {
    ok: true,
    status: 200,
    json: async () => ({ data: [SEARCH_ITEM, SEARCH_ITEM_2], total: 5 }),
}
const emptyPage = { ok: true, status: 200, json: async () => ({ data: [], total: 0 }) }

describe('/hangla R3 标题下无复述说明', () => {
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

    /** 挂载并等首屏那次搜索落地（避免在请求在途时点开弹框） */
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

    it('所有状态里都没有白名单之外的句子（新增说明句会让这条红）', async () => {
        const w = await mountPage()
        const seen = new Set<string>()
        const collect = () => collectSentences(w.element as Element).forEach((s) => seen.add(s))

        collect() // 首屏
        await findButton(w, '看状态')!.trigger('click')
        collect() // 状态面板
        await findButton(w, '层级编辑')!.trigger('click')
        collect() // 层级编辑
        await w.findAll('button').find((b) => b.text().includes('未填排表人'))!.trigger('click')
        await waitFor(() => w.text().includes('显示名字'))
        collect() // 导出设置展开

        // 挑错器：有结果
        await findButton(w, '＋添加')!.trigger('click')
        await waitFor(() => w.findAll('.grid button').length > 0)
        collect()

        // 筛选面板
        await w.findAll('button').find((b) => b.text().startsWith('筛选'))!.trigger('click')
        await waitFor(() => w.text().includes('清空全部'))
        collect()
        await findButton(w, '完成')!.trigger('click')

        // 空结果
        vi.stubGlobal('fetch', vi.fn(async () => emptyPage))
        await findButton(w, '搜索')!.trigger('click')
        await waitFor(() => w.text().includes('没搜到'))
        collect()

        // 网络失败回落
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
        await findButton(w, '搜索')!.trigger('click')
        await waitFor(() => w.text().includes('已回落到本地'))
        collect()

        const unexpected = [...seen].filter((s) => !ALLOWED_SENTENCES.some((a) => a.match.test(s)))
        expect(unexpected, `出现未登记的说明句：${unexpected.join(' ｜ ')}`).toEqual([])
    })

    it('区块标题旁边没有第二句说明（标题栏只剩标题＋关闭）', async () => {
        const w = await mountPage()
        await findButton(w, '＋添加')!.trigger('click')
        await waitFor(() => w.findAll('.grid button').length > 0)
        await w.findAll('button').find((b) => b.text().startsWith('筛选'))!.trigger('click')
        await waitFor(() => w.text().includes('清空全部'))

        const HEADINGS = ['加进榜里', '筛选', '排序', '年份', '名次', '平台']
        const CONTROLS = new Set(['BUTTON', 'INPUT', 'A', 'SELECT', 'svg'])

        // 收集一块区域里的「说明句」文本：遇到控件（按钮/输入/链接）就跳过 ——
        // 那里放的是标签，不是说明
        const sentencesIn = (root: Element): string[] => {
            const out: string[] = []
            const walk = (n: Node) => {
                if (n.nodeType === 3) {
                    const t = norm(n.textContent || '')
                    if (t && (t.length >= 8 || /[。！？]/.test(t))) out.push(t)
                    return
                }
                if (n.nodeType !== 1) return
                const el = n as Element
                if (CONTROLS.has(el.tagName)) return
                el.childNodes.forEach(walk)
            }
            walk(root)
            return out
        }

        const found = new Set<string>()
        for (const el of Array.from((w.element as Element).querySelectorAll('*'))) {
            const own = norm(el.textContent || '')
            if (!HEADINGS.includes(own)) continue
            found.add(own)
            const bar = el.parentElement
            if (!bar) continue
            const aside = Array.from(bar.children)
                .filter((c) => c !== el)
                .flatMap((c) => sentencesIn(c))
            expect(aside, `标题「${own}」旁边出现了说明句：${aside.join(' ｜ ')}`).toEqual([])
        }

        // 六个标题都应真实出现在 DOM 里（否则上面的断言等于没跑）
        expect([...found].sort()).toEqual([...HEADINGS].sort())
    })
})
