/**
 * /hangla 轻提示的 z 层（B 阶段·美化「层级 + 状态」，第 22 轮）
 *
 * 缘起：提示条写的是 `z-[70]`，比挑错器弹框（`z-50`）和导出结果浮层（`z-[60]`）都高。
 * 「重置」后那段 6 秒提示是**非阻塞**的，它不会因为打开了弹框就消失，于是
 * 390×844 headless chrome 实测（改前）：
 *
 *   - 弹框打开、提示条仍在 DOM 里 → 108×56 的深色浮层浮在搜索结果网格上，压住第二行卡片的
 *     名字区（y 576–632，正落在 543–769 那一行卡片中间）；
 *   - 它的「撤销」按钮带 `pointer-events-auto`（提示条本体是 `pointer-events-none`），
 *     所以同一点 `document.elementFromPoint()` 返回的是 `BUTTON|撤销`，
 *     把提示条临时隐藏后同一点才是 `IMG|卡片封面` —— 手指想点卡片，命中的却是撤销。
 *
 * 修法：提示条的 z 收到**模态层之下**（`z-[70]` → `z-40`）。提示条仍盖住主界面内容
 * （页面内容没有 z 层），只是不再越过弹框/浮层。改后同一点返回 `IMG`，主界面上提示条照常显示。
 *
 * 钉四件事：
 *   A. 源码层：提示条的 z 严格小于弹框 / 导出浮层 / 筛选面板的 z；
 *   B. 渲染层：重置后打开弹框，两条都在 DOM 里，且提示条的 z 仍低于弹框；
 *   C. 守卫层：整份模板的 z 台账 —— 只有那三个模态层允许 ≥ 50，其它节点一律在 50 以下；
 *   D. 反向守卫：提示条里那个「撤销」按钮必须仍是可点的（`pointer-events-auto`），
 *      否则把层修对之后，提示条在主界面上也点不了了。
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

/** 一个 class 串里的 z 值（`z-40` / `z-[70]` 两种写法都认） */
function zOfClass(cls: string): number | null {
    for (const token of cls.split(/\s+/)) {
        const m = token.match(/^z-\[(\d+)\]$/) ?? token.match(/^z-(\d+)$/)
        if (m) return Number(m[1])
    }
    return null
}

/** 把整份模板里所有写死了 z 的开标签登记下来（用于「谁比谁高」的台账断言） */
function zLedger(): Array<{ tag: string; z: number }> {
    const out: Array<{ tag: string; z: number }> = []
    for (const m of template.matchAll(/<[a-zA-Z][^>]*>/g)) {
        const cls = m[0].match(/class="([^"]*)"/)
        if (!cls) continue
        const z = zOfClass(cls[1])
        if (z === null) continue
        out.push({ tag: m[0], z })
    }
    return out
}

function zOfTag(predicate: (tag: string) => boolean, what: string): number {
    const hit = zLedger().filter((e) => predicate(e.tag))
    expect(hit, `模板里没找到 ${what} 的 z 值`).toHaveLength(1)
    return hit[0].z
}

const dialogZ = () =>
    zOfTag((t) => t.includes('v-if="dialogOpen"') && t.includes('fixed left-0 top-0'), '挑错器弹框')
const exportOverlayZ = () => zOfTag((t) => t.includes('v-if="exportedUrl"'), '导出结果浮层')
const sheetZ = () => zOfTag((t) => t.includes('filterSheetOpen'), '筛选面板')
const toastZ = () => zOfTag((t) => t.includes('data-role="toast"'), '提示条')

describe('/hangla 轻提示的 z 层', () => {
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

    it('A. 源码层：提示条的 z 严格低于三个模态层', () => {
        const toast = toastZ()
        expect(toast, '提示条必须有 z 层，否则会被主界面内容盖住').toBeGreaterThan(0)
        expect(toast, '提示条不该越过挑错器弹框').toBeLessThan(dialogZ())
        expect(toast, '提示条不该越过导出结果浮层').toBeLessThan(exportOverlayZ())
        expect(toast, '提示条不该越过筛选面板').toBeLessThan(sheetZ())
        // 就是这一处把「已重置 撤销」压到搜索结果网格上的
        expect(toast, '`z-[70]`（高过所有模态层）是这一轮的病，不许回来').not.toBe(70)
    })

    it('B. 渲染层：提示条还在的时候打开弹框，两条都在，层次没反', async () => {
        const w = await mountPage()
        await w.findAll('button').find((b) => b.text().trim() === '重置')!.trigger('click')
        await sleep(30)
        const root = w.element as Element
        const toast = root.querySelector('[data-role="toast"]')
        expect(toast, '重置后提示条没出现').toBeTruthy()

        await w.findAll('button').find((b) => b.text().trim() === '＋')!.trigger('click')
        await waitFor(() => !!root.querySelector('[data-block="picker-head"]'))

        // 提示条是非阻塞的，打开弹框不会把它收掉 —— 这正是它必须待在模态层下面的原因
        const toastAfter = root.querySelector('[data-role="toast"]')
        expect(toastAfter, '提示条不该因为弹框打开就消失（它是非阻塞提示）').toBeTruthy()

        // 弹框根节点是那个 `fixed left-0 top-0` 的 div；从头部往上找
        let node: Element | null = root.querySelector('[data-block="picker-head"]')
        while (node && !(node as HTMLElement).className.includes('fixed')) node = node.parentElement
        expect(node, '没找到弹框根节点').toBeTruthy()

        const tz = zOfClass((toastAfter as HTMLElement).className)
        const dz = zOfClass((node as HTMLElement).className)
        expect(tz, '提示条的 z 解析不到').not.toBeNull()
        expect(dz, '弹框的 z 解析不到').not.toBeNull()
        expect(tz!, '提示条盖在弹框上了').toBeLessThan(dz!)
    })

    it('C. 守卫层：整份模板的 z 台账 —— 只有三个模态层允许 ≥ 50', () => {
        const modalTags = new Set<string>()
        for (const e of zLedger()) {
            const t = e.tag
            if (
                (t.includes('v-if="dialogOpen"') && t.includes('fixed left-0 top-0')) ||
                t.includes('v-if="exportedUrl"') ||
                t.includes('filterSheetOpen')
            ) {
                modalTags.add(t)
                expect(e.z, '模态层至少要盖住页面层').toBeGreaterThanOrEqual(50)
            }
        }
        expect(modalTags.size, '三个模态层没都登记上').toBe(3)

        const offenders = zLedger()
            .filter((e) => e.z >= 50 && !modalTags.has(e.tag))
            .map((e) => `${e.z} :: ${e.tag.slice(0, 90)}`)
        expect(offenders, '这些页面层节点挂在了模态层之上（提示条曾就是这么压在弹框上的）').toEqual([])
    })

    it('D. 反向守卫：提示条里的动作键仍然可点（pointer-events-auto）', () => {
        const start = template.indexOf('data-role="toast"')
        expect(start).toBeGreaterThan(-1)
        const markup = template.slice(start, template.indexOf('</div>', template.indexOf('runToastAction')))
        expect(markup, '动作键丢了 pointer-events-auto，提示条在主界面上就点不动了').toContain(
            'pointer-events-auto',
        )
        expect(markup, '提示条本体应保持 pointer-events-none（它只是浮在上面看一眼）').toContain(
            'pointer-events-none',
        )
    })
})
