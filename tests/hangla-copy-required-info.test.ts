/**
 * /hangla 原型：必需信息核对 —— 限额 / 单位 / 不可逆警告必须还在，且每处 ≤15 字
 *
 * 第 6 轮（docs/copy-audit-hangla.md）是**回溯核对轮**：前 5 轮一共删了 12 处文案，
 * 本轮要证明被删的都只是解释性文字，三类必需信息一处没被误删，并且都还在渲染结果里。
 * 这里把「必需信息」变成登记表 + 断言，以后谁误删一行都会红：
 *
 *   A. 登记表里的每一条，在对应状态的 DOM 里仍然存在（不是扫源码，是挂载后的真实渲染）；
 *   B. 每一条的汉字数 ≤15（口径：`{{…}}` 占位、数字、标点、空白不计，只数汉字）；
 *   C. 前 5 轮删掉的文案，没有一条属于限额 / 单位 / 不可逆警告（结构断言，防止下轮把
 *      「删除后无法恢复」这类句子当废话删掉）；
 *   D. 破坏性操作要么有撤销出路（提示条上的「撤销」），要么标签本身写明不可逆。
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

/** 第一页 2 条、总数 5 条 → hasMore 为真，底部的「已加载 N 条 / 共 M 条」常驻条会渲染 */
const okPage = {
    ok: true,
    status: 200,
    json: async () => ({ data: [SEARCH_ITEM, SEARCH_ITEM_2], total: 5 }),
}

/** 一页就撞上 MAX_ITEMS=200 的限额：结果区显示「结果很多 · 已加载 200 条」 */
const capPage = {
    ok: true,
    status: 200,
    json: async () => ({
        data: Array.from({ length: 200 }, (_, i) => ({
            id: 80000 + i,
            name: `角色${i}`,
            images: { large: `https://example.invalid/${i}.jpg` },
        })),
        total: 500,
    }),
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 4000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
/** 归一化 + 数字→N：DOM 断言用，跟登记表里的 `dom` 形态对齐 */
const nz = (s: string) => norm(s).replace(/\d+/g, 'N')

/** 口径：只数汉字。`{{…}}` 占位、数字、标点、空白都不计入 15 字上限 */
const cjkCount = (s: string) => (s.replace(/\{\{[^}]*\}\}/g, '').match(/[\u4e00-\u9fff]/g) || []).length

/**
 * 必需信息登记表。
 * `template` 写成源码里的字面形态（动态部分是 `{{…}}`），汉字数按上面口径数。
 * `seenIn` 是它能被看到的状态，用于在 DOM 里抽查。
 */
interface RequiredInfo {
    id: string
    kind: '限额' | '单位' | '不可逆警告'
    line: string
    template: string
    /** DOM 里出现时的归一化形态（数字→N） */
    dom?: RegExp
    /** 枚举型条目：每一档都必须 ≤15 字（`template` 只用于说明） */
    variants?: string[]
    why: string
}

const REQUIRED_INFO: RequiredInfo[] = [
    {
        id: 'cap-notice',
        kind: '限额',
        line: 'HanglaProto.vue:1334（上限常量见 :470 MAX_ITEMS = 200）',
        template: '结果很多 · 已加载 {{N}} 条',
        dom: /结果很多 · 已加载 N 条/,
        why: '到 200 条上限后停止自动加载，这条是「为什么不再加载」的唯一解释；删了会被当成卡住',
    },
    {
        id: 'loaded-total',
        kind: '单位',
        line: 'HanglaProto.vue:1289、1436',
        template: '已加载 {{N}} 条 / 共 {{M}} 条',
        dom: /已加载 N 条 \/ 共 N 条/,
        why: '「条」是量纲，总量/已加载量是用户判断还要不要翻页的唯一依据',
    },
    {
        id: 'filtered-count',
        kind: '单位',
        line: 'HanglaProto.vue:1290-1292',
        template: '（筛选后显示 {{N}} 条）',
        dom: /筛选后显示 N 条/,
        why: '客户端二次过滤后的真实条数；没有它，用户会以为服务端只给了这么点',
    },
    {
        id: 'selected-count',
        kind: '单位',
        line: 'HanglaProto.vue:1448',
        template: '已选 {{N}} 个',
        dom: /已选 N 个/,
        why: '「个」是量纲；底栏是添加前最后一次核对选中数量的地方',
    },
    {
        id: 'tier-count',
        kind: '单位',
        line: 'HanglaProto.vue:1031',
        template: '{{N}}',
        why: '每层色块里的层内计数（单位由上下文「层」给出），导出前核对格数的唯一凭据',
    },
    {
        id: 'fallback-range',
        kind: '单位',
        line: 'HanglaProto.vue:1340',
        template: '网络请求失败，已回落到本地 {{N}} 个角色（{{err}}）',
        dom: /网络请求失败，已回落到本地 28 个角色/,
        why: '「28 个角色」是数据范围：用户看到的到底是线上那批还是本地回落那批',
    },
    {
        id: 'year-ranges',
        kind: '单位',
        line: 'HanglaProto.vue:129-133（YEAR_FILTERS）',
        template: '2020后 / 2010s / 2000s / 更早',
        dom: /2000s/,
        why: '年份区间是量纲；区间端点写死在筛选上，删了就成了无范围的标签',
    },
    {
        id: 'commit-counts',
        kind: '单位',
        line: 'HanglaProto.vue:893-896',
        template: '「{{层名}}」：新增 {{N}} 个 · 移到本层 {{N}} 个 · 已在「{{层名}}」跳过 {{N}} 个',
        why: '「点了 5 个怎么只多了 3 个」的答案：新增/移入/跳过各多少',
    },
    {
        id: 'history-depth',
        kind: '单位',
        line: 'HanglaProto.vue:1161-1162',
        template: '撤销 {{N}} / 重做 {{N}}',
        why: '剩余可撤销步数；数字消失就等于告诉用户「没得退了」',
    },
    {
        id: 'export-summary',
        kind: '单位',
        line: 'HanglaProto.vue:918-920（exportSummary）',
        template: '未填排表人 · 显示名字 · 有二维码（三段值，逐档校验见 variants）',
        variants: ['未填排表人', '显示名字', '不显示名字', '有二维码', '无二维码'],
        why: '折叠态下的导出结果值（作者名 / 名字开关 / 二维码开关），不是解释',
    },
    {
        id: 'forget-everything',
        kind: '不可逆警告',
        line: 'HanglaProto.vue:1143',
        template: '忘掉全部（不可撤销）',
        dom: /忘掉全部（不可撤销）/,
        why: '全页唯一不可撤销的动作（连撤销栈一起清）。标签写明作用域与不可逆性，见 D 组断言',
    },
]

/**
 * 前 5 轮删掉的用户可见文案（R4 / R5 / R7 三张审计表的删除项，逐条抄下来）。
 * 断言：没有一条带限额 / 单位 / 警告的标记词 —— 也就是说删的全是解释性文字。
 */
const REMOVED_TEXT = [
    '加载失败，点这里重试', // R4：#40
    '输入关键词能更快找到', // R4：只删了这半句，数量前半句保留
    '清空筛选试试', // R4：#39 删「试试」
    'iOS 上长按图片保存到相册；桌面端可右键另存。', // R4：#24
    '忘掉全部记忆（清榜 + 清设置 + 清缓存）', // R5：#8 删括号
    '搜作品名（留空＝直接看榜）', // R5：#30 删括号
    '未加筛选', // R5：#33
    '没搜到。换个关键词，或清空关键词直接看榜。', // R5：#38 删第 2 句
    '添加', // R7：#5 虚线＋下的 8px 小字（改由 aria-label 承担）
]

/** 必需信息的标记词：出现在被删文案里 = 误删 */
const REQUIRED_MARKERS = /无法|不可|最多|上限|恢复|条|个角色/

describe('/hangla 必需信息核对（限额 / 单位 / 不可逆警告）', () => {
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

    async function mountPage(page: unknown = okPage) {
        vi.stubGlobal('fetch', vi.fn(async () => page))
        const Page = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(Page, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        await waitFor(() => wrapper!.text().includes('导出图片'))
        await sleep(80)
        return wrapper!
    }

    function findButton(w: VueWrapper, text: string) {
        return w.findAll('button').find((b) => b.text().trim() === text)
    }

    async function openPicker(w: VueWrapper) {
        await findButton(w, '＋')!.trigger('click')
        await waitFor(() => w.findAll('.grid button').length > 0)
    }

    it('登记的每一条必需信息都还在 DOM 里（不是源码里）', async () => {
        const w = await mountPage()
        const seen: string[] = []

        // ---- 首屏：层内计数 / 撤销重做步数 ----
        const counts = w
            .findAll('[data-block="preview"] span')
            .map((s) => s.text().trim())
            .filter((t) => /^\d+$/.test(t))
        expect(counts.length, '每层色块里都该有一个层内计数').toBeGreaterThanOrEqual(5)
        seen.push('tier-count')

        // ---- 导出设置展开：摘要值 ----
        await w.findAll('button').find((b) => b.text().includes('未填排表人'))!.trigger('click')
        await waitFor(() => w.text().includes('显示名字'))
        expect(norm(w.text())).toContain('未填排表人')
        expect(norm(w.text())).toContain('有二维码')
        seen.push('export-summary')

        // ---- 挑错器：已加载/共/已选 ----
        await openPicker(w)
        const pickerText = nz(w.text())
        expect(pickerText).toMatch(REQUIRED_INFO.find((r) => r.id === 'loaded-total')!.dom!)
        expect(pickerText).toMatch(/已选 N 个/)
        seen.push('loaded-total', 'selected-count')

        // ---- 选中 1 个 → 已选 1 个 ----
        await w.findAll('.grid button')[0].trigger('click')
        await waitFor(() => norm(w.text()).includes('已选 1 个'))
        seen.push('selected-count-1')

        // ---- 筛选面板：年份区间 ----
        await w.findAll('button').find((b) => b.text().startsWith('筛选'))!.trigger('click')
        await waitFor(() => w.text().includes('清空全部'))
        for (const label of ['全部年份', '2020后', '2010s', '2000s', '更早']) {
            expect(norm(w.text()), `年份区间「${label}」应还在筛选面板里`).toContain(label)
        }
        seen.push('year-ranges')
        await findButton(w, '完成')!.trigger('click')
        await sleep(20)

        // ---- 添加 → 提示条里的新增/移入/跳过计数 ----
        await w.findAll('button').find((b) => b.text().includes('添加到「夯」'))!.trigger('click')
        await waitFor(() => norm(w.text()).includes('「夯」：新增 1 个'))
        seen.push('commit-counts')

        // ---- 撤销步数：加完一条后按钮上带数字 ----
        await waitFor(() => !!findButton(w, '撤销 1'))
        expect(findButton(w, '撤销 1'), '撤销按钮应显示剩余步数').toBeTruthy()
        seen.push('history-depth')

        // ---- 调试面板：不可逆动作的标签 ----
        await findButton(w, '看状态')!.trigger('click')
        await waitFor(() => w.text().includes('忘掉全部（不可撤销）'))
        expect(norm(w.text())).toMatch(REQUIRED_INFO.find((r) => r.id === 'forget-everything')!.dom!)
        expect(nz(w.text())).toMatch(/可撤销 N \/ 可重做 N/)
        seen.push('forget-everything')

        // 登记表里的每一条都必须被走到（否则上面的抽查等于空跑）
        // cap-notice / fallback-range 需要特殊数据（撞上限 / 请求失败），各自有独立用例
        const covered = [
            'loaded-total',
            'selected-count',
            'tier-count',
            'year-ranges',
            'commit-counts',
            'history-depth',
            'export-summary',
            'forget-everything',
        ].filter((id) => !seen.some((s) => s.startsWith(id)))
        expect(covered, `这些登记项没在本次遍历里被验证：${covered.join('、')}`).toEqual([])
    })

    it('撞上 200 条上限时，那行限额提示仍在（含单位「条」）', async () => {
        const w = await mountPage(capPage)
        await openPicker(w)
        const text = norm(w.text())
        expect(text).toMatch(/结果很多 · 已加载 200 条/)
        expect(text).toMatch(/已加载 200 条 \/ 共 500 条/)
        // 上限常量与文案必须一致：改了常量却忘了文案，这条会红
        const source = readFileSync(path.resolve(__dirname, '../src/pages/HanglaProto.vue'), 'utf-8')
        expect(source).toContain('const MAX_ITEMS = 200')
        expect(source).toContain('结果很多 · 已加载 {{ rawResults.length }} 条')
    })

    it('网络失败回落时，那句「已回落到本地 28 个角色」仍在（数据范围）', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => {
            throw new Error('offline')
        }))
        const Page = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(Page, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        const w = wrapper
        await waitFor(() => w.text().includes('导出图片'))
        await findButton(w, '＋')!.trigger('click')
        await waitFor(() => w.text().includes('没搜到') === false && w.findAll('.grid button').length > 0)
        expect(norm(w.text())).toMatch(/网络请求失败，已回落到本地 28 个角色/)
    })

    it('每条必需信息 ≤15 字（只数汉字，占位/数字/标点不计）', () => {
        for (const item of REQUIRED_INFO) {
            for (const variant of item.variants ?? [item.template]) {
                const n = cjkCount(variant)
                expect(
                    n,
                    `必需信息「${item.id}」有 ${n} 字，超过 15 字上限：${variant}`,
                ).toBeLessThanOrEqual(15)
                if (/[\u4e00-\u9fff]/.test(variant)) {
                    expect(n, `必需信息「${item.id}」一个字都没有，登记表写错了`).toBeGreaterThan(0)
                }
            }
        }
    })

    it('前 5 轮删掉的文案里，没有一条属于限额 / 单位 / 不可逆警告', () => {
        const offenders = REMOVED_TEXT.filter((s) => REQUIRED_MARKERS.test(s))
        expect(
            offenders,
            `这些被删的句子里带了必需信息标记词，属于误删：${offenders.join(' ｜ ')}`,
        ).toEqual([])
    })

    it('破坏性操作都有撤销出路，或者标签本身写明不可逆', async () => {
        const w = await mountPage()
        const actionsBlock = () => w.element.querySelector('[data-block="actions"]') as Element
        /** 工具栏「撤销」按钮上的剩余步数（0 = 按钮上没数字） */
        const undoSteps = () => {
            const btn = [...actionsBlock().querySelectorAll('button')].find((b) =>
                (b.textContent || '').trim().startsWith('撤销'),
            )
            const m = (btn?.textContent || '').match(/(\d+)/)
            return m ? Number(m[1]) : 0
        }

        // 1) 加一个条目：进撤销栈
        await openPicker(w)
        await w.findAll('.grid button')[0].trigger('click')
        await w.findAll('button').find((b) => b.text().includes('添加到「夯」'))!.trigger('click')
        await waitFor(() => undoSteps() >= 1)
        const afterAdd = undoSteps()

        // 2) 重置：提示条给出「撤销」出路
        await findButton(w, '重置')!.trigger('click')
        await waitFor(() => w.text().includes('已重置'))
        expect(findButton(w, '撤销'), '重置后提示条上必须有撤销').toBeTruthy()
        expect(undoSteps(), '重置也必须进撤销栈').toBe(afterAdd + 1)

        // 3) 删除层级：同样进撤销栈
        await findButton(w, '层级编辑')!.trigger('click')
        const beforeRemove = undoSteps()
        await w.findAll('button').find((b) => b.attributes('aria-label') === '删除层级')!.trigger('click')
        await waitFor(() => undoSteps() === beforeRemove + 1)
        expect(undoSteps(), '删除层级必须可撤销').toBe(beforeRemove + 1)

        // 4) 忘掉全部：全页唯一不可逆的动作 —— 连撤销栈一起清，标签写明「（不可撤销）」
        await findButton(w, '看状态')!.trigger('click')
        await waitFor(() => w.text().includes('忘掉全部（不可撤销）'))
        expect(undoSteps(), '清空之前撤销栈里确实有步数').toBeGreaterThan(0)
        await findButton(w, '忘掉全部（不可撤销）')!.trigger('click')
        await waitFor(() => undoSteps() === 0)
        expect(undoSteps(), '忘掉全部不可逆：撤销栈必须被清空（正因如此标签写明「（不可撤销）」）').toBe(0)
    })

})
