/**
 * /hangla 层级色块里的层名：用户数据必须有上界（B 阶段·间距/节奏，第 26 轮）
 *
 * 缘起（headless chrome 390×844，CDP 实测）：
 *   层名是用户改的用户数据（`renameTier` 没有长度上限，还跟着 localStorage 持久化），
 *   而色块里那个名字 `<span>` 没有任何宽度/行数约束，于是它自己改写了这一行的几何：
 *
 *   | 层名                            | 改前名字盒        | 改前溢出                                      | 改前行高 |
 *   |---------------------------------|-------------------|-----------------------------------------------|----------|
 *   | `Supercalifragilistic`（无空格） | 155.81 宽         | 左 39.91（被行的 overflow-hidden 切掉开头几个字母）<br>右 39.91（压到物品区的虚线 ＋ 上，名字右沿 124.91 > 色块右沿 85） | 66 |
 *   | 中文 2 行（`有点难说但还行`）    | 68 宽 / 35 高     | 0                                             | 66       |
 *   | 中文 3 行（`完全彻底拉完了没法看`）| 68 宽 / 52.5 高  | 0                                             | **73.5** |
 *   | 中文 4 行                        | 68 宽 / 70 高     | 0                                             | **91**   |
 *
 *   3 行起，色块上下留白从 13.75 / 13.75 被压到 0 / 0（内容顶到边框），行高按 17.5px/行
 *   一路长，下面所有行跟着下移（五行行顶 55/129/203/277/351 → 55/136.5/210.5/284.5/358.5），
 *   而且这份坏布局**刷新后还在**（层名在 localStorage 里）。
 *
 *   修法是一处 class 加法（`max-w-full line-clamp-2 break-all`）：
 *   - `max-w-full`：宽度封在色块内容盒（68px）以内，但不撑满 —— 短名字仍是 fit-content，
 *     默认那五个层名逐像素不变（改前/改后名字盒 14.36 / 28.7 / 43.06 / 33.31 / 43.06 全等）；
 *   - `break-all`：无空格的名字（英文/拼音）也能在 68px 里折行（中文本来就折）；
 *   - `line-clamp-2`：行数钉死 2 行，与结果卡名字同一个决定（第 21 轮就有的 `line-clamp-2`）。
 *   改后：英文长名盒 68×35（2 行）、溢出 −4 / −4（都在色块内）、色块 scrollWidth 116 → 76；
 *   3 / 4 行中文名一律收成 2 行，行高 66，色块留白 5 / 5（2 行名本来就是这个数）。
 *   代价（如实记）：`line-clamp` 需要 `overflow: hidden`，1 行名字的字形顶端那半像素被裁掉
 *   —— 2x 截图逐像素比下来 7 个像素不同（3 个字形各 1 个半像素行），几何一个没动。
 *
 * 钉住四件事：
 *   A. 源码层：层名 span 三件套齐全（宽度上界 + 折行 + 两行上限），且没动字号/字重/行高；
 *   B. 渲染层：喂一个无空格的长名字，渲染出来的名字节点仍带三件套，且**文本一个字没丢**
 *      （裁的是视觉，不是数据）；后面的计数节点仍在（`mt-1` 未动）；
 *   C. 渲染层：五个默认层名逐个都带上界（v-for 一处，不许只给某一行加）；
 *   D. 反向守卫：退回「没有上界」的旧写法就红（`truncate` / `whitespace-nowrap` 也不行 ——
 *      那会把两行名砍成一行）。
 *
 * 文案：本轮 0 改动（层名是用户内容，不是界面文案）；页面文案仍 54。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

const PAGE_EMPTY = {
    ok: true,
    status: 200,
    json: async () => ({ data: [], total: 0 }),
}

/** 层名那一段（模板里 `v-else` 的 span）的整行源码 */
function tierNameSpanSource(): string {
    const m = template.match(/<span v-else[^>]*>\{\{ tier\.name \}\}<\/span>/)
    expect(m, '模板里应该能找到层级色块里的层名 span（v-else 那一个）').toBeTruthy()
    return m![0]
}

/** 渲染后的层级行（直接带 `data-role="tier-items"` 的那些容器所在的父节点） */
function rowsOf(wrapper: VueWrapper): HTMLElement[] {
    return wrapper.findAll('[data-role="tier-items"]').map((w) => w.element.parentElement as HTMLElement)
}

/** 色块里的层名节点（普通态是 span，编辑态是 input） */
function tierNameNodes(wrapper: VueWrapper): HTMLElement[] {
    return rowsOf(wrapper).map((row) => {
        const block = row.children[0] as HTMLElement
        const name = block.querySelector('span')
        expect(name, '色块里的层名节点应该在').toBeTruthy()
        return name as HTMLElement
    })
}

async function mountPage() {
    vi.stubGlobal('fetch', vi.fn(async () => PAGE_EMPTY))
    const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
    return mount(HanglaProto, {
        global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
    })
}

/** 改第一层的名字：进编辑模式 → 改色块里的输入框 → 退出编辑模式 */
async function renameFirstTier(wrapper: VueWrapper, name: string) {
    const editBtn = wrapper.findAll('button').find((b) => b.text().trim() === '层级编辑')
    expect(editBtn, '「层级编辑」应该在').toBeTruthy()
    await editBtn!.trigger('click')
    await waitFor(() => wrapper.findAll('input[type="color"]').length > 0)

    const row = rowsOf(wrapper)[0]
    const nameInput = [...row.querySelectorAll('input')].find((i) => i.getAttribute('type') !== 'color') as HTMLInputElement
    expect(nameInput, '编辑态下色块里应该有层名输入框').toBeTruthy()
    nameInput.value = name
    nameInput.dispatchEvent(new Event('change'))
    await sleep(50)

    await wrapper.findAll('button').find((b) => b.text().trim() === '层级编辑')!.trigger('click')
    await waitFor(() => wrapper.findAll('input[type="color"]').length === 0)
}

describe('/hangla 层级色块里的层名上界', () => {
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

    it('A. 源码层：层名 span 有宽度上界 + 折行 + 两行上限，字号字重行高未动', () => {
        const span = tierNameSpanSource()
        const cls = span.match(/class="([^"]+)"/)![1].split(/\s+/)

        expect(cls, '宽度必须有上界（否则无空格长名字会撑出 156px、压到虚线＋上）').toContain('max-w-full')
        expect(cls, '无空格的名字必须能折行').toContain('break-all')
        expect(cls, '行数必须钉死 2 行').toContain('line-clamp-2')

        // 字号 / 字重 / 行高 / 对齐一个字不许改（本轮只加边界）
        for (const keep of ['text-sm', 'font-black', 'tracking-wide', 'text-center', 'leading-tight']) {
            expect(cls, `「${keep}」不在层名 span 上了`).toContain(keep)
        }
        // 不能拿「单行截断」糊：那会把已经能显示的两行名字砍成一行
        expect(cls).not.toContain('truncate')
        expect(cls).not.toContain('whitespace-nowrap')
        // 编辑态的输入框（v-if 那支）不受影响
        expect(template, '编辑态的层名输入框仍是 v-if + min-h-10').toMatch(
            /<input\s+v-if="editMode"[\s\S]{0,200}?class="w-full min-h-10/,
        )
    })

    it('B. 渲染层：无空格的长名字仍在三件套里，文本一个字没丢，计数节点还在', async () => {
        wrapper = await mountPage()
        await waitFor(() => wrapper!.findAll('[data-role="tier-items"]').length > 0)

        const long = 'Supercalifragilistic'
        await renameFirstTier(wrapper, long)

        const nameNode = tierNameNodes(wrapper)[0]
        expect(nameNode.textContent, '裁的是视觉，不是数据：层名文本必须原样还在').toBe(long)
        expect(nameNode.className, '宽度上界丢了').toContain('max-w-full')
        expect(nameNode.className, '折行丢了（英文长名字会溢出）').toContain('break-all')
        expect(nameNode.className, '两行上限丢了（3 行会把行高撑到 73.5）').toContain('line-clamp-2')

        const block = rowsOf(wrapper)[0].children[0] as HTMLElement
        const count = block.querySelectorAll('span')[1]
        expect(count, '色块里的条目计数不该被这轮改动带走').toBeTruthy()
        expect(count!.className, '计数与层名之间的 mt-1（4px）不许动').toContain('mt-1')
    })

    it('C. 渲染层：五个默认层名逐个都带边界（不是只给某一行加）', async () => {
        wrapper = await mountPage()
        await waitFor(() => wrapper!.findAll('[data-role="tier-items"]').length > 0)

        const names = tierNameNodes(wrapper)
        expect(names.length, '默认五层').toBe(5)
        const sets = new Set(names.map((el) => el.className))
        expect(sets.size, `五层名字的 class 必须逐行一致，实际：${[...sets].join(' | ')}`).toBe(1)
        for (const cls of [...sets]) {
            expect(cls).toContain('max-w-full')
            expect(cls).toContain('line-clamp-2')
            expect(cls).toContain('break-all')
        }
    })

    it('D. 反向守卫：退回「没有上界」的旧写法就红', () => {
        expect(template, '层名退回了没有宽度/行数上界的旧写法').not.toMatch(
            /<span v-else class="text-sm font-black tracking-wide text-center leading-tight">\{\{ tier\.name \}\}<\/span>/,
        )
        // 一旦有人把上界挪到别的元素上（而不是层名自己），这条会红
        const block = template.slice(template.indexOf('w-[76px] shrink-0 flex flex-col'))
        const span = block.match(/<span v-else[^>]*>/)![0]
        expect(span, '上界必须写在层名 span 自己身上').toContain('line-clamp-2')
    })
})
