/**
 * /hangla 撤销提示条（toast）的无障碍状态
 *
 * 缘起（第 7 / 10 轮两度登记的遗留，见 docs/copy-audit-hangla.md「未动、留给后续轮次」）：
 * 「重置」后那条 6 秒提示条（`已重置 → 撤销`）只是视觉上的一个 fixed 盒子，
 * 没有 `role="status"` / `aria-live`，读屏软件不会念它 —— 也就是说用读屏的人
 * 点完「重置」听不到「发生了什么」，更听不到自己还有 6 秒可以撤销。
 *
 * 本轮只加语义、不改文案、不动色板与字号（页面文案仍是 54），钉四件事：
 *
 *   A. 源码层：提示条根节点带 `role="status"` + `aria-live="polite"`；
 *   B. 渲染层：重置后真实 DOM 上三个属性都在（不是只写在注释里）；
 *   C. 撤销键仍可聚焦：`tabindex` 不是 -1、未禁用、有可读名称 ——
 *      live region 里塞了可交互控件时，最容易的回归就是把按钮变成只能点、不能 Tab；
 *   D. 提示条消失后节点整个不渲染（不留一个空的 status 容器去念空串）。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SOURCE_PATH = path.resolve(__dirname, '../src/pages/HanglaProto.vue')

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

/** 提示条容器：靠它独有的定位类找，不靠文案也不靠新加的角色 */
function toastBar(wrapper: VueWrapper) {
    return wrapper
        .findAll('div')
        .find((d) => d.classes().includes('bottom-32') && d.classes().includes('z-[70]'))
}

describe('/hangla 提示条无障碍状态', () => {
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

    it('源码层：提示条根节点声明 role="status" + aria-live="polite"', () => {
        const source = readFileSync(SOURCE_PATH, 'utf8')
        // 截取「轻提示」那段模板，避免误命中别的 div
        const start = source.indexOf('轻提示（非阻塞）')
        expect(start, '轻提示注释应该在').toBeGreaterThan(-1)
        const block = source.slice(start, start + 800)

        expect(block).toContain('role="status"')
        expect(block).toContain('aria-live="polite"')
        // 角色必须挂在根节点上（v-if 之下第一层），不是挂在内层 span 上：
        // 整个提示条（状态 + 撤销）是一句话，只念半句等于没念
        expect(block).toMatch(
            /<div\s+v-if="toast"\s+role="status"\s+aria-live="polite"/,
        )
    })

    it('渲染层：重置后提示条根节点带 live region 语义，且撤销键可聚焦', async () => {
        const w = await mountPage()
        expect(toastBar(w), '重置前不该有提示条').toBeUndefined()

        await findButton(w, '重置')!.trigger('click')

        const bar = toastBar(w)
        expect(bar, '重置后提示条应该出现').toBeTruthy()
        expect(bar!.attributes('role')).toBe('status')
        expect(bar!.attributes('aria-live')).toBe('polite')
        // 整条一次性念完（「已重置」+「撤销」），不要只念变化的那一小块
        expect(bar!.attributes('aria-atomic')).toBe('true')

        const undo = bar!.findAll('button')
        expect(undo.map((b) => b.text().trim())).toEqual(['撤销'])
        const btn = undo[0]
        // 可聚焦：不是 -1，也没被禁用 —— 否则读屏用户听到「可撤销」却 Tab 不过去
        expect(btn.attributes('tabindex')).not.toBe('-1')
        expect(btn.attributes('disabled')).toBeUndefined()
        expect(btn.attributes('type') ?? 'submit').toBeTruthy()
        expect(btn.text().trim()).not.toBe('')
    })

    it('提示条消失后不留空的 status 容器', async () => {
        const w = await mountPage()
        await findButton(w, '重置')!.trigger('click')
        expect(toastBar(w)).toBeTruthy()

        // 在假计时器下再点一次提示条上的撤销：保证 6 秒的到期计时是假时钟，能确定地推进
        vi.useFakeTimers()
        try {
            await toastBar(w)!.findAll('button')[0].trigger('click')
            expect(toastBar(w)!.attributes('role'), '撤销后的新提示同样是 live region').toBe('status')
            await vi.advanceTimersByTimeAsync(7000)
        } finally {
            vi.useRealTimers()
        }

        expect(toastBar(w), '6 秒到了提示条该收走').toBeUndefined()
        // 页面上不该还残留任何一个空的 status 节点（读屏会把空串再念一遍）
        const statuses = w.findAll('[role="status"]')
        expect(statuses).toHaveLength(0)
    })
})
