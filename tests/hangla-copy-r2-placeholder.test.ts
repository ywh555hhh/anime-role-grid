/**
 * /hangla 原型：R2 信息增量 —— 排表人占位符的括号说明
 *
 * 基线表（docs/copy-audit-hangla.md）第 13 条：
 *   `placeholder="排表人（留空则不显示）"` → 命中 R2 → **删括号**，占位符只留「排表人」。
 *   理由：留空会怎样，在折叠态的导出摘要里就是可见状态（`未填排表人`），
 *   导出图也随时可预览，且整件事可逆 —— 括号没有提供标题/标签/占位符之外的新事实。
 *
 * 这一条从第 4 轮起被两度顺延（「留给必需信息核对轮顺带决定」），本轮补做，
 * 并把「删掉之后那句话承载的事实还在别处」写成断言，防止为了减字把信息一起删掉。
 *
 * 反向验证：把 `（留空则不显示）` 加回 `placeholder`，用例 A / B 会红。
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

const source = () => readFileSync(path.resolve(__dirname, '../src/pages/HanglaProto.vue'), 'utf-8')

describe('/hangla R2 排表人占位符不再解释「留空则不显示」', () => {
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

    /** 挂载页面并展开「导出设置」，返回 wrapper */
    async function mountWithOptionsOpen() {
        vi.stubGlobal('fetch', vi.fn(async () => okPage))
        const Page = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(Page, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        await waitFor(() => wrapper!.text().includes('导出图片'))
        await sleep(80)
        // 折叠态的摘要按钮（含「未填排表人」）就是展开入口
        await wrapper!.findAll('button').find((b) => b.text().includes('未填排表人'))!.trigger('click')
        await waitFor(() => wrapper!.text().includes('显示名字'))
        return wrapper!
    }

    /** 页面里所有 input 的 placeholder */
    function placeholders(w: VueWrapper): string[] {
        return w.findAll('input').map((i) => i.attributes('placeholder') ?? '')
    }

    it('A 源码层：括号说明已删，占位符只剩「排表人」', () => {
        const src = source()
        expect(src, '源码里仍有「留空则不显示」').not.toContain('留空则不显示')
        expect(src, 'placeholder 应只剩「排表人」').toContain('placeholder="排表人"')
        // 只删这一处：兄弟占位符「榜单标题」不属 R2，必须原样还在
        expect(src).toContain('placeholder="榜单标题"')
    })

    it('B 渲染层：排表人框的 placeholder 恰为「排表人」，DOM 里不再出现那句解释', async () => {
        const w = await mountWithOptionsOpen()
        const all = placeholders(w)
        expect(all, `排表人框的 placeholder 不对：${JSON.stringify(all)}`).toContain('排表人')
        expect(all.some((p) => p.includes('留空'))).toBe(false)

        // 不看属性看文本：整页可读文字与 title 里也不该留下这句
        const domText = w.text()
        expect(domText).not.toContain('留空则不显示')
        w.findAll('[title]').forEach((el) => {
            expect(el.attributes('title') ?? '').not.toContain('留空则不显示')
        })
    })

    it('C 事实没丢：留空与否仍能从折叠态摘要读出（删括号的依据）', async () => {
        const w = await mountWithOptionsOpen()

        // 留空 → 摘要写「未填排表人」
        const authorInput = w.findAll('input').find((i) => i.attributes('placeholder') === '排表人')!
        expect(authorInput.element.value).toBe('')
        expect(w.text()).toContain('未填排表人')

        // 填上 → 摘要变成作者名，「不显示」这件事直接可见（无需括号解释）
        await authorInput.setValue('测试排表人')
        expect(w.text()).toContain('测试排表人')
        expect(w.text()).not.toContain('未填排表人')
    })
})
