/**
 * /hangla 间距节奏统一（B 阶段第 1 条）
 *
 * 本轮只动 class，不动色板/字号/圆角/阴影/结构。规则见 docs/copy-audit-hangla.md
 * 末尾「间距节奏」一节：
 *
 *   - 所有 padding / gap / margin 只允许落在 4px 网格上（Tailwind 的 1 / 2 / 3 / 4 …），
 *     页面上不再出现 6px（`*1.5`）、10px（`*2.5`）、14px（`*3.5`）、2px（`*0.5`）这类零散值；
 *   - 控件内边距（按钮 / 输入框 / chip / 行容器）向上取整到网格：6 → 8、10 → 12
 *     —— 不拿可点面积去换整齐；
 *   - 标签到内容的排版间距向下取整：6 → 4；分组间距 14 → 12。
 *
 * 三条断言：
 *   A. 源码扫描：模板里每一个间距工具类的值都是 4px 的整数倍（并给出扫到多少个，防止空跑）。
 *   B. 源码扫描：模板里不存在 `*0.5` / `*1.5` / `*2.5` / `*3.5` 这四个非网格档。
 *   C. 渲染后：底部按钮区、导出主按钮、导出设置里的输入框、筛选面板分组容器上挂的
 *      确实是本轮改后的网格值（DOM 级，防止只改了源码没生效在渲染结果上）。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SFC = path.resolve(__dirname, '../src/pages/HanglaProto.vue')
const source = readFileSync(SFC, 'utf-8')
const template = source.slice(source.indexOf('<template>'))

/** 静态 class="…"（排除 :class 绑定里的字面量，那里的类不涉及间距） */
const staticClasses: string[] = Array.from(template.matchAll(/(?<![:\w-])class="([^"]*)"/g)).map((m) => m[1])

const allTokens = staticClasses.flatMap((v) => v.split(/\s+/).filter(Boolean))

/** 只看间距类：p / px / py / pt / pb / pl / pr / m / mx / my / mt / mb / ml / mr / gap / space */
const SPACING = /^-?(gap|gap-x|gap-y|space-x|space-y|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr)-(\d+(?:\.\d+)?)$/

const spacingTokens = allTokens
    .map((t) => ({ token: t, m: t.match(SPACING) }))
    .filter((x): x is { token: string; m: RegExpMatchArray } => x.m !== null)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

const okPage = {
    ok: true,
    status: 200,
    json: async () => ({ data: [], total: 0 }),
}

describe('/hangla 间距节奏：一律落在 4px 网格', () => {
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

    it('A. 模板里每个间距工具类都是 4px 的整数倍', () => {
        // 防止空跑：这个页面本来就有一大批间距类
        expect(spacingTokens.length).toBeGreaterThan(60)

        const offGrid = spacingTokens
            .map(({ token, m }) => ({ token, px: Number(m[2]) * 4 }))
            .filter(({ px }) => !Number.isInteger(px) || px % 4 !== 0)

        expect(
            offGrid.map((o) => `${o.token} (${o.px}px)`),
            '这些间距值不在 4px 网格上',
        ).toEqual([])
    })

    it('B. 模板里没有 0.5 / 1.5 / 2.5 / 3.5 这四个非网格档', () => {
        const halfSteps = allTokens.filter((t) => /-(0\.5|1\.5|2\.5|3\.5)$/.test(t))
        expect(halfSteps).toEqual([])
        // 文档里的对照表引用这几个旧值，源码里必须一个不剩
        expect(template).not.toMatch(/\b(gap|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr)-(0\.5|1\.5|2\.5|3\.5)\b/)
    })

    it('C. 渲染后：底部按钮区 / 导出主按钮 / 导出输入框 / 筛选分组用的是网格值', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => okPage))
        const Page = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(Page, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        const w = wrapper
        await waitFor(() => w.text().includes('导出图片'))

        // 底部按钮区：容器内边距 6 → 8、控件间距 6 → 8
        const actions = (w.element as Element).querySelector('[data-block="actions"]')!
        expect(actions).toBeTruthy()
        for (const cls of ['px-2', 'pt-2', 'pb-2', 'gap-2']) {
            expect(actions.classList.contains(cls), `actions 容器缺少 ${cls}`).toBe(true)
        }

        // 导出主按钮：10 → 12
        const exportBtn = w.findAll('button').find((b) => b.text().includes('导出图片'))!
        expect(exportBtn.classes()).toContain('py-3')

        // 导出设置：10 → 12 横向、6 → 8 纵向
        const summaryBtn = w.findAll('button').find((b) => b.text().includes('我的夯拉榜'))!
        await summaryBtn.trigger('click')
        const titleInput = w.find('input[placeholder="榜单标题"]')
        expect(titleInput.exists()).toBe(true)
        expect(titleInput.classes()).toEqual(expect.arrayContaining(['px-3', 'py-2']))

        // 筛选面板：chip 10 → 12 / 6 → 8，分组间距 14 → 12
        const addBtn = w.find('button[aria-label="添加"]')
        await addBtn.trigger('click')
        const filterBtn = w.findAll('button').find((b) => b.text().startsWith('筛选'))!
        expect(filterBtn, '筛选入口没渲染出来').toBeTruthy()
        await filterBtn.trigger('click')
        const sheet = (w.element as Element).querySelector('[data-block="filter-sheet"]')!
        expect(sheet).toBeTruthy()
        const groups = sheet.querySelectorAll('.flex.flex-wrap')
        expect(groups.length).toBeGreaterThan(0)
        groups.forEach((g, i) => {
            expect(g.classList.contains('gap-2'), `分组 ${i} 的 chip 间距应为 8px`).toBe(true)
        })
        const firstChip = groups[0].querySelector('button')!
        expect(firstChip.classList.contains('px-3')).toBe(true)
        expect(firstChip.classList.contains('py-2')).toBe(true)
        const body = sheet.querySelector('.gap-3')
        expect(body, '筛选面板正文分组间距应为 12px').toBeTruthy()
    })
})
