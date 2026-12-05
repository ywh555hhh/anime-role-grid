/**
 * /hangla 底部轻提示的锚点（B 阶段·美化，第 16 轮）
 *
 * 缘起：提示条原来是 `fixed bottom-32`（距视口底 128px），写死的是「距屏幕底」而不是「距按钮区」。
 * 390×844 headless chrome 实测（改前）：
 *
 *   按钮区 `actions`（导出设置摘要 / 导出图片 / 动作行）在收起态就有 157px 高、展开「导出设置」后 319px，
 *   而提示条固定落在 y 684–716 —— 正好压在「导出图片」这个 44px 主按钮的上半截（盖住 20px），
 *   展开态还额外压住「显示名字 / 二维码」那一行的下沿。
 *
 * 本轮只换锚点（不动文案、色板、字号、圆角、阴影、元素顺序）：
 * 提示条挪进按钮区，改 `absolute bottom-full mb-2` —— 永远落在按钮区上方 8px，
 * 按钮区长高（展开导出设置）时自己跟着上移，不再需要维护一个会过期的魔数。
 *
 * 钉四件事：
 *   A. 源码层：提示条在 `actions` 块之内，且不再有 `fixed` / `bottom-<n>` 这类视口锚点；
 *   B. 渲染层：重置后提示条的真实 DOM 父链里有 `[data-block="actions"]`，按钮区带 `relative`；
 *   C. 守卫层：提示条到按钮区之间没有 `overflow-hidden` —— 它要往上溢出按钮区，被裁掉就等于没修；
 *   D. 反向守卫：任何 `data-role="toast"` 的节点都不许再写视口偏移（`bottom-32` 那类），
 *      理由就是 C 里那 20px 的重叠会在按钮区再长高时复活。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

/** 提示条模板片段：从 `v-if="toast"` 那个 div 到它的闭合 */
function toastMarkup(): string {
    const start = template.indexOf('v-if="toast"')
    expect(start, '提示条模板没找到').toBeGreaterThan(-1)
    return template.slice(start, template.indexOf('</div>', template.indexOf('runToastAction')))
}

describe('/hangla 底部轻提示的锚点', () => {
    let wrapper: VueWrapper | null = null

    beforeEach(() => {
        window.localStorage.clear()
        window.sessionStorage.clear()
    })

    afterEach(() => {
        wrapper?.unmount()
        wrapper = null
    })

    async function mountPage() {
        const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(HanglaProto, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        await waitFor(() => wrapper!.findAll('button').length > 0)
        return wrapper
    }

    /** 点「重置」让提示条出现（重置后一定有一段 6 秒提示，且带「撤销」动作） */
    async function showToast() {
        const w = await mountPage()
        await w.findAll('button').find((b) => b.text().trim() === '重置')!.trigger('click')
        await sleep(30)
        const bar = w.element as Element
        const toast = bar.querySelector('[data-role="toast"]')
        expect(toast, '重置后提示条没出现').toBeTruthy()
        return { w, toast: toast as HTMLElement }
    }

    it('A. 源码层：提示条挂在按钮区里，且不再用视口锚点（fixed / bottom-32）', () => {
        const actionsAt = template.indexOf('data-block="actions"')
        const tipbarAt = template.indexOf('data-block="tipbar"')
        expect(actionsAt).toBeGreaterThan(-1)
        expect(tipbarAt).toBeGreaterThan(actionsAt)

        // 提示条必须落在「按钮区开始」与「提示条区开始」之间 —— 也就是按钮区的子树里
        const toastAt = template.indexOf('data-role="toast"')
        expect(toastAt, '提示条没打 data-role 标记').toBeGreaterThan(actionsAt)
        expect(toastAt, '提示条应该挂在按钮区内').toBeLessThan(tipbarAt)

        const classes = toastMarkup().match(/class="([^"]*)"/)![1].split(/\s+/)
        expect(classes).toContain('absolute')
        expect(classes).toContain('bottom-full')
        expect(classes).toContain('mb-2')
        // 视口锚点必须完全消失：`fixed` 让它跟屏幕走，`bottom-N` 是一个会过期的魔数
        expect(classes).not.toContain('fixed')
        expect(classes.filter((c) => /^bottom-\d/.test(c))).toEqual([])

        // 锚点得有人给：按钮区要是定位元素，`bottom-full` 才有参照物
        const actionsCls = template.match(/class="([^"]*)" data-block="actions"/)![1].split(/\s+/)
        expect(actionsCls, '按钮区缺 `relative`，提示条会跑到视口上去').toContain('relative')
    })

    it('B. 渲染层：提示条的父链里有按钮区，按钮区是 relative', async () => {
        const { toast } = await showToast()
        const host = toast.closest('[data-block="actions"]')
        expect(host, '提示条不在按钮区里').toBeTruthy()
        expect((host as Element).classList.contains('relative'), '按钮区不是 relative').toBe(true)
    })

    it('C. 守卫层：提示条到按钮区之间没有裁剪容器（它要往上溢出按钮区）', async () => {
        const { toast } = await showToast()
        let el: Element | null = toast
        const host = toast.closest('[data-block="actions"]')!
        const chain: Element[] = []
        while (el && el !== host) {
            chain.push(el)
            el = el.parentElement
        }
        expect(chain.length).toBeGreaterThan(0)
        const clipped = chain.filter((node) => {
            const cls = node.classList
            return cls.contains('overflow-hidden') || cls.contains('overflow-y-hidden')
        })
        expect(
            clipped.map((n) => n.getAttribute('class')),
            '这些容器会裁掉向上溢出的提示条',
        ).toEqual([])
    })

    it('D. 反向守卫：整份模板里没有任何带视口偏移的 toast 节点', () => {
        const tags = Array.from(template.matchAll(/<div[^>]*>/g)).filter((m) =>
            m[0].includes('data-role="toast"'),
        )
        expect(tags, '提示条节点应当只有一个').toHaveLength(1)
        for (const tag of tags) {
            expect(tag[0]).not.toMatch(/\bfixed\b/)
            expect(tag[0]).not.toMatch(/\bbottom-\d/)
            expect(tag[0]).toMatch(/\bbottom-full\b/)
        }
    })
})
