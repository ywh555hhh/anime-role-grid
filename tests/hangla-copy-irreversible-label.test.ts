/**
 * /hangla 原型：「忘掉全部」按钮的不可逆警告（risk 区拍板项，2026-12-05）
 *
 * 拍板：`forgetEverything()` 会清 board + prefs + 查询缓存 + `undoStack/redoStack`，
 * **确实不可撤销**，而按钮藏在「看状态」调试面板里、没有二次确认 —— 加一句不可逆警告。
 * 本轮只改文案，不改行为：
 *
 *   `忘掉全部记忆` → `忘掉全部（不可撤销）`
 *
 * 依据「例外三类」里的**不可逆操作警告**（≤15 字），所以它是加字，不是本轮"只删不改写"能决定的事，
 * 必须有拍板记录（backlog「风险区」+ docs/copy-audit-hangla.md 第 28 轮）。
 *
 * 钉四件事：
 *   A 源码层：标签恰为 `忘掉全部（不可撤销）`，旧的「忘掉全部记忆」不再出现；
 *   B 字数：「（不可撤销）」这 6 个汉字在，整条标签 ≤15 汉字（例外额度），且没有别的解释句；
 *   C 渲染层：点开「看状态」后，那颗 button 的可读文字就是这条警告（不是 title / aria 里藏一份）；
 *   D 唯一性：整页只有这一处写「不可撤销」，警告不会散落成第二处引导。
 *
 * 反向验证：把标签改回 `忘掉全部记忆` → 4/4 全红；
 *          只删括号警告、留 `忘掉全部` → 同样 4/4 全红。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const okPage = {
    ok: true,
    status: 200,
    json: async () => ({ data: [], total: 0 }),
}

/** 目标标签：动作 + 唯一的不可逆警告 */
const LABEL = '忘掉全部（不可撤销）'
/** 拍板要求守住的 6 个汉字 */
const WARNING = '全部（不可撤销）'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

const source = () => readFileSync(path.resolve(__dirname, '../src/pages/HanglaProto.vue'), 'utf-8')

/** 只数汉字：占位、数字、标点、空白不计（沿用必需信息核对轮的口径） */
function cjkCount(s: string): number {
    return (s.match(/[\u4e00-\u9fff]/g) ?? []).length
}

/** 从源码里取出按钮标签（`忘掉…` 开头的整行文字） */
function sourceLabel(): string {
    const m = source().match(/忘掉[^\n<]*/)
    expect(m, '源码里找不到「忘掉…」按钮标签').toBeTruthy()
    return m![0].trim()
}

describe('/hangla 不可逆警告：「忘掉全部（不可撤销）」', () => {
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

    /** 展开调试面板（按钮只在这里出现） */
    async function openState(w: VueWrapper) {
        await w.findAll('button').find((b) => b.text().trim() === '看状态')!.trigger('click')
        await waitFor(() => w.text().includes('忘掉全部'))
        return w
    }

    it('A 源码层：标签恰为「忘掉全部（不可撤销）」，旧标签已消失', () => {
        expect(sourceLabel()).toBe(LABEL)
        expect(source(), '旧的「忘掉全部记忆」不该再出现').not.toContain('忘掉全部记忆')
    })

    it('B 字数：警告的 6 个汉字在，整条标签仍在 15 字例外额度内', () => {
        const label = sourceLabel()
        expect(label, `标签里缺「${WARNING}」这 6 个字`).toContain(WARNING)
        expect(label, '警告必须在标签末尾（不是夹在中间）').toMatch(/（不可撤销）$/)

        const n = cjkCount(label)
        expect(n, `整条标签 ${n} 个汉字，超过 15 字额度：${label}`).toBeLessThanOrEqual(15)
        // 只加了警告：动作本身没被加解释（括号里除了「不可撤销」没有别的话）
        expect(label.match(/（[^）]*）/g), '括号里只允许有这一句警告').toEqual(['（不可撤销）'])
    })

    it('C 渲染层：按钮的可读文字就是这条警告（不是藏在 title / aria-label 里）', async () => {
        const w = await openState(await mountPage())

        const btn = w.findAll('button').find((b) => b.text().trim() === LABEL)
        expect(btn, `「看状态」面板里没有文字恰为「${LABEL}」的按钮`).toBeTruthy()

        // 读屏念的是可见文字：按钮的可读名称里必须带警告
        const accessible = `${btn!.text()} ${btn!.attributes('aria-label') ?? ''} ${btn!.attributes('title') ?? ''}`
        expect(accessible).toContain('不可撤销')

        // 旧标签在整页 DOM 文本里不存在
        expect(w.text()).not.toContain('忘掉全部记忆')
    })

    it('D 唯一性：整页只有这一处写「不可撤销」', () => {
        const hits = source().match(/不可撤销/g) ?? []
        expect(hits.length, `源码里「不可撤销」出现 ${hits.length} 次，应只有按钮标签 1 处`).toBe(1)
    })
})
