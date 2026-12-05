/**
 * /hangla 宽屏（≥1280）的内容列宽度上限（B 阶段·美化，「宽屏没有任何宽度上限」那条已拍板项）
 *
 * 缘起：整个原型是按 390 设计的，宽屏下没有任何宽度约束 —— 1440×800 实测（改前，headless chrome）：
 *   层级行 1424 宽、导出主按钮 1424 宽，而层级色块仍只有 76px；
 *   结果网格写死 `grid-cols-3`，每张卡 469.3×751.0（封面 467.3×701.0），而结果区只有 403 高
 *   —— 一屏连一行卡片都放不下，卡片被放大到手机的 4 倍。
 *
 * 拍板的做法（2026-12-05，选项 A）：内容容器 `max-width: 1024px; margin-inline: auto`，≥1280 生效，
 * **390 视口行为完全不变**。落地成一个快捷键 `hg-shell`，挂在两屏的十四条「整宽横条」上。
 *
 * 为什么是 5 列而不是继续 3 列：1024 的列宽下，3 列每张卡 330.7 宽 → 封面 496 + 文字 ≈ 545 高，
 * 仍比结果区（403）高 —— 拍板的验收是「一屏能放下一行以上」。5 列把卡宽收到 195.2（手机的 1.6 倍）、
 * 行高 340.1 < 403，一行完整可见。3 列仍是**基础（手机）列数**，`grid-cols-3` 一个字没动。
 *
 * 钉四件事：
 *   A. 快捷键层：`hg-shell` 的每一个 token 都带 `xl:` 前缀 —— xl 以下一个声明都不进样式表，
 *      这是「390 逐像素不变」的唯一保证；且 max-width 只出现在这个快捷键里（不许就地硬编码）。
 *   B. 源码层：两屏十四条整宽横条逐个带 `hg-shell`；`data-block` 里除了结果区内部的
 *      `picker-empty`（它本身就是网格里的一块，不是横条）全都带。
 *   C. 渲染层：主界面四条 + 弹框六条 + 筛选面板，挂载后逐个复查 class（不是只加在源码里）。
 *   D. 列数层：结果网格仍是 `grid-cols-3`（手机不变）+ `xl:grid-cols-5`（宽屏一行放得下）。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SFC = path.resolve(__dirname, '../src/pages/HanglaProto.vue')
const source = readFileSync(SFC, 'utf-8')
const template = source.slice(source.indexOf('<template>'))
const UNO = path.resolve(__dirname, '../uno.config.ts')
const unoSource = readFileSync(UNO, 'utf-8')

/**
 * 两屏的十四条整宽横条。前四条是主界面（品牌头 / 预览区 / 按钮区 / 提示条），
 * 接着两条是导出结果浮层（图片区 / 按钮条），其余是挑错器弹框与筛选面板。
 */
const SHELL_HOSTS = [
    'header',
    'preview',
    'actions',
    'tipbar',
    'picker-head',
    'picker-targets',
    'picker-search',
    'picker-results',
    'filter-sheet',
    'picker-footer',
]

/** 带 `data-block` 但**不该**是横条的：结果区里那个空状态块 */
const NOT_A_BAND = ['picker-empty']

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

/** 从 uno.config.ts 里取出某个快捷键的 token 列表 */
function shortcutTokens(name: string): string[] {
    const m = unoSource.match(new RegExp(`'${name}':\\s*'([^']*)'`))
    expect(m, `uno.config.ts 里没有快捷键 ${name}`).toBeTruthy()
    return m![1].split(/\s+/).filter(Boolean)
}

/** 模板里所有静态 class 串（排除 :class 绑定） */
const staticClasses: string[] = Array.from(template.matchAll(/(?<![:\w-])class="([^"]*)"/g)).map((m) => m[1])

describe('/hangla 宽屏内容列宽度上限（hg-shell）', () => {
    let wrapper: VueWrapper | null = null

    beforeEach(() => {
        window.localStorage.clear()
        window.sessionStorage.clear()
    })

    afterEach(() => {
        wrapper?.unmount()
        wrapper = null
    })

    describe('A 快捷键层：只在 xl 断点生效', () => {
        it('hg-shell 的每个 token 都带 xl: 前缀（xl 以下零声明 → 390 逐像素不变）', () => {
            const tokens = shortcutTokens('hg-shell')
            expect(tokens.length, 'hg-shell 是空的').toBeGreaterThan(0)
            for (const t of tokens) {
                expect(t.startsWith('xl:'), `hg-shell 里出现了无前缀的 token：${t}`).toBe(true)
            }
            expect(tokens).toContain('xl:max-w-[1024px]')
            // 居中必须靠自动外边距；只给 max-width 时 flex 子项的 width:auto 会收缩成 fit-content
            expect(tokens).toContain('xl:mx-auto')
            expect(tokens).toContain('xl:w-full')
        })

        it('不把 1024 就地硬编码进模板（只有快捷键这一处定义）', () => {
            expect(template).not.toMatch(/max-w-\[1024px\]/)
            expect(template).not.toMatch(/(?<!xl:)mx-auto/)
        })
    })

    describe('B 源码层：十四条整宽横条都挂了 hg-shell', () => {
        it('每个 SHELL_HOST 的容器 class 里都有 hg-shell', () => {
            for (const block of SHELL_HOSTS) {
                const m = template.match(new RegExp(`class="([^"]*)"[^>]*data-block="${block}"`))
                expect(m, `没找到 data-block="${block}" 的容器`).toBeTruthy()
                expect(m![1].split(/\s+/), `data-block="${block}" 漏了 hg-shell`).toContain('hg-shell')
            }
        })

        it('data-block 全集里除了结果区空状态，都必须带 hg-shell', () => {
            const blocks: string[] = Array.from(template.matchAll(/data-block="([^"]+)"/g)).map((m) => m[1])
            expect(blocks.length, 'data-block 扫到 0 个，选择器写错了').toBeGreaterThan(8)
            for (const b of blocks) {
                if (NOT_A_BAND.includes(b)) continue
                const m = template.match(new RegExp(`class="([^"]*)"[^>]*data-block="${b}"`))
                expect(m![1].split(/\s+/), `data-block="${b}" 漏了 hg-shell`).toContain('hg-shell')
            }
        })

        it('没有 data-block 的三条横条（类型 tab / 常驻加载条 / 导出浮层两个）也挂了', () => {
            // 模板里 hg-shell 的出现次数：14 条横条各一次，注释里不再提这个 token
            const hits = (template.match(/hg-shell/g) || []).length
            expect(hits, 'hg-shell 出现次数不对（漏挂或重复挂）').toBe(14)
            const classesWithShell = staticClasses.filter((c) => c.split(/\s+/).includes('hg-shell'))
            expect(classesWithShell.length, 'hg-shell 只出现在注释里').toBe(14)
        })
    })

    describe('C 渲染层：挂载后横条上确实有 hg-shell', () => {
        it('主界面四条', async () => {
            const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
            wrapper = mount(HanglaProto, {
                global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
            })
            await waitFor(() => wrapper!.findAll('button').length > 0)
            for (const block of ['header', 'preview', 'actions', 'tipbar']) {
                const el = wrapper.find(`[data-block="${block}"]`)
                expect(el.exists(), `渲染后没找到 ${block}`).toBe(true)
                expect(el.classes(), `${block} 渲染后没有 hg-shell`).toContain('hg-shell')
            }
        })

        it('弹框六条 + 筛选面板', async () => {
            const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
            wrapper = mount(HanglaProto, {
                global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
            })
            await waitFor(() => wrapper!.findAll('button').length > 0)
            await wrapper.find('button[aria-label="添加"]').trigger('click')
            await waitFor(() => wrapper!.text().includes('加进榜里'))

            for (const block of ['picker-head', 'picker-targets', 'picker-search', 'picker-results', 'picker-footer']) {
                const el = wrapper.find(`[data-block="${block}"]`)
                expect(el.exists(), `渲染后没找到 ${block}`).toBe(true)
                expect(el.classes(), `${block} 渲染后没有 hg-shell`).toContain('hg-shell')
            }

            // 类型 tab 行没有 data-block：它是目标层行与搜索区之间的那个兄弟
            const targets = wrapper.find('[data-block="picker-targets"]').element
            const kinds = targets.nextElementSibling as Element | null
            expect(kinds, '目标层行后面没有类型 tab 行').toBeTruthy()
            expect(kinds!.className, '类型 tab 行没有 hg-shell').toContain('hg-shell')

            // 筛选面板
            const filterBtn = wrapper.findAll('button').find((b) => b.text().includes('筛选'))
            expect(filterBtn, '没找到筛选入口').toBeTruthy()
            await filterBtn!.trigger('click')
            await waitFor(() => wrapper!.find('[data-block="filter-sheet"]').exists())
            expect(wrapper.find('[data-block="filter-sheet"]').classes()).toContain('hg-shell')
        })
    })

    describe('D 列数层：手机仍是 3 列，宽屏 5 列', () => {
        it('结果网格 = grid-cols-3（基础）+ xl:grid-cols-5，且没有其他断点的列数', () => {
            const m = template.match(/class="grid ([^"]*)"\s*>\s*\n\s*<button/)
            expect(m, '没找到结果网格的 class').toBeTruthy()
            const tokens = m![1].split(/\s+/)
            expect(tokens).toContain('grid-cols-3')
            expect(tokens).toContain('xl:grid-cols-5')
            const otherCols = tokens.filter((t) => /grid-cols-/.test(t) && !/^grid-cols-3$/.test(t) && !/^xl:grid-cols-5$/.test(t))
            expect(otherCols, '结果网格上还挂着别的列数档').toEqual([])
        })

        it('模板里不存在无前缀的 grid-cols-5（手机列数不许被顺手改掉）', () => {
            expect(template).not.toMatch(/(?<!xl:)grid-cols-5/)
        })
    })
})
