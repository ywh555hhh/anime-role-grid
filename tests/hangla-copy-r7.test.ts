/**
 * /hangla 原型：R7 图标复述文字 —— 只留图标，图标必须有可读名称
 *
 * 第 5 轮审计（docs/copy-audit-hangla.md）删掉了「虚线＋」按钮下方那行 8px 的「添加」：
 * `＋` 本身已经表达了添加这个动作，文字只是把图标的意思再说一遍（R7 emoji 配对）。
 * 删字之后这个按钮在 DOM 里只剩一个符号，因此必须补 `aria-label`——
 * 否则按钮既没有可见标签、也没有可读名称，会撞上「必需信息不得被误删」的红线。
 *
 * 同一轮补齐了审计表 #6 列出的纯符号按钮（▲ ▼ ✕）的 `aria-label`，以及弹框/筛选面板
 * 右上角的 `×` 关闭按钮。断言口径：
 *
 *   A. 虚线＋按钮的可见文本恰好只剩 `＋`，且可读名称是「添加」；
 *   B. 源码里不再有「图标 + 复述文字」的写法（`<span>添加</span>` 之类）；
 *   C. 遍历首屏 / 层级编辑 / 挑错器弹框 / 筛选面板四个状态，
 *      所有「可见文本是纯符号」的按钮都必须有非空 aria-label 或 title。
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

const okPage = {
    ok: true,
    status: 200,
    json: async () => ({ data: [SEARCH_ITEM], total: 1 }),
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

function findButton(wrapper: VueWrapper, text: string) {
    return wrapper.findAll('button').find((b) => b.text().trim() === text)
}

/** 可见文本是纯符号（没有文字）的按钮 */
const GLYPHS = new Set(['＋', '▲', '▼', '✕', '×', '+', '×'])
const isGlyphOnly = (s: string) => s.length > 0 && s.length <= 2 && GLYPHS.has(s.trim())

/** 可读名称：aria-label / title / 非符号的可见文本 */
function accessibleName(btn: Element): string {
    const labelled = btn.getAttribute('aria-label') || btn.getAttribute('title') || ''
    if (labelled.trim()) return labelled.trim()
    const text = (btn.textContent || '').trim()
    return isGlyphOnly(text) ? '' : text
}

describe('/hangla R7 图标复述文字', () => {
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
        await sleep(80)
        return wrapper!
    }

    /** 首屏 → 层级编辑 → 加一条 → 挑错器 → 筛选面板，每个状态都查一遍纯图标按钮 */
    async function walkAndCheck(w: VueWrapper) {
        const seen: string[] = []
        const check = (where: string) => {
            const bad: string[] = []
            ;(w.element as Element).querySelectorAll('button').forEach((btn) => {
                const text = (btn.textContent || '').trim()
                if (!isGlyphOnly(text)) return
                seen.push(text)
                if (!accessibleName(btn)) bad.push(`${text}（${btn.className}）`)
            })
            expect(bad, `${where}：纯图标按钮缺少 aria-label/title：${bad.join('，')}`).toEqual([])
        }

        check('首屏')

        // 层级编辑：露出 ▲ ▼ ✕ 三件套
        await findButton(w, '层级编辑')!.trigger('click')
        check('层级编辑')

        // 挑错器：加一条进去，露出条目上的 ✕ 与弹框的 ×
        await findButton(w, '＋')!.trigger('click')
        await waitFor(() => w.findAll('.grid button').length > 0)
        check('挑错器弹框')
        await w.findAll('.grid button')[0].trigger('click')
        const commit = w.findAll('button').find((b) => b.text().includes('添加到「'))
        expect(commit, '底部提交按钮应该在').toBeTruthy()
        await commit!.trigger('click')
        await sleep(20)
        check('加完一条后（条目上的 ✕）')

        // 筛选面板：右上角还有一个 ×
        await findButton(w, '＋')!.trigger('click')
        await waitFor(() => w.findAll('button').some((b) => b.text().startsWith('筛选')))
        await w.findAll('button').find((b) => b.text().startsWith('筛选'))!.trigger('click')
        await waitFor(() => w.text().includes('清空全部'))
        check('筛选面板')
        await findButton(w, '完成')!.trigger('click')

        return seen
    }

    it('虚线＋按钮只剩图标，可读名称是「添加」', async () => {
        const w = await mountPage()
        const add = findButton(w, '＋')
        expect(add, '第一层的虚线＋入口应该在').toBeTruthy()

        // 可见文本只有符号：8px 的「添加」小字已经删掉
        expect(add!.element.textContent!.trim()).toBe('＋')
        expect(add!.text()).not.toContain('添加')

        // 但可读名称还在（删字不是删功能）
        expect(add!.attributes('aria-label')).toBe('添加')
    })

    it('源码里不再有「图标 + 复述文字」的写法', () => {
        const source = readFileSync(path.resolve(__dirname, '../src/pages/HanglaProto.vue'), 'utf-8')
        // 图标下面再跟一行说明图标含义的文字
        expect(source).not.toMatch(/<span[^>]*>\s*添加\s*<\/span>/)
        // 审计 #5 那行 8px 小字的完整形态
        expect(source).not.toContain('text-[8px] leading-none mt-0.5">添加')
    })

    it('四个状态里的纯图标按钮都有可读名称', async () => {
        const w = await mountPage()
        const seen = await walkAndCheck(w)

        // 走到的状态确实覆盖了这些符号（否则上面的循环等于空跑）
        for (const g of ['＋', '▲', '▼', '✕', '×']) {
            expect(seen, `状态遍历里没遇到 ${g}，断言等于空跑`).toContain(g)
        }
    })

    it('删掉文字的按钮仍能完成原任务（点＋照样打开挑错器）', async () => {
        const w = await mountPage()
        await findButton(w, '＋')!.trigger('click')
        // 弹框标题 = 挑错器真的开了（删除的只是按钮上的文字，不是按钮的作用）
        await waitFor(() => w.text().includes('加进榜里'))
        expect(w.text()).toContain('加进榜里')
    })
})
