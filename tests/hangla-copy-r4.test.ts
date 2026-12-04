/**
 * /hangla 原型：R4 禁用句式必须从界面上消失
 *
 * 审计表（docs/copy-audit-hangla.md R4 轮）删掉了四类东西：
 *   - 「加载失败，点这里重试」→「加载失败，重试」（按钮本身就是可点区域）
 *   - 「结果很多 · 已加载 N 条，输入关键词能更快找到」→ 只留数量状态
 *   - 「清空筛选试试」→「清空筛选」（删语气词）
 *   - 导出浮层里那句 iOS/桌面端保存说明（同一屏已有「下载」按钮）
 *
 * 这里同时钉两件事：
 *   1) 挂载后的 DOM 文本里找不到这些句式（可以真正走到的状态，用交互打出来）；
 *   2) 组件源码里也找不到（导出浮层要等 canvas 合成才可见，jsdom 里打不到，
 *      用源码检查兜住，防止以后又被写回去）。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const SEARCH_ITEM = {
    id: 90001,
    name: '测试角色',
    images: { large: 'https://example.invalid/cover.jpg' },
}

/** R4 禁用句式的成分，以及本轮删掉的那几句的具体文本 */
const BANNED = [
    '这里可以',
    '你可以',
    '点击这里',
    '请注意',
    '提示：',
    '支持你',
    '点这里',
    '输入关键词能更快找到',
    '清空筛选试试',
    '桌面端可右键另存',
]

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

describe('/hangla R4 禁用句式', () => {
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

    it('挂载后 DOM 文本里没有禁用句式（含加载更多失败态）', async () => {
        // 第一页正常返回，且 total 大于本页 → 出现「加载更多」入口
        // （打开挑错器会请求两次：开面板一次、关键词初始化一次，两次都当第一页）
        const okPage = {
            ok: true,
            status: 200,
            json: async () => ({ data: [SEARCH_ITEM], total: 5 }),
        }
        vi.stubGlobal('fetch', vi.fn(async () => okPage))

        const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(HanglaProto, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })

        const assertNoBanned = (where: string) => {
            const text = wrapper!.text()
            for (const s of BANNED) expect(text, `${where}：不应出现「${s}」`).not.toContain(s)
        }
        assertNoBanned('首屏')

        // 打开挑错器，把结果区和列表末尾那一行也渲染出来
        const addEntry = findButton(wrapper, '＋添加')
        expect(addEntry, '第一层的虚线＋入口应该在').toBeTruthy()
        await addEntry!.trigger('click')
        await waitFor(() => wrapper!.findAll('.grid button').length > 0)
        assertNoBanned('挑错器结果区')

        // 推一次「加载更多」，让它失败 → 列表末尾换成「加载失败，重试」
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 502, json: async () => ({}) })))
        const more = findButton(wrapper, '加载更多')
        expect(more, 'total 大于本页时应有「加载更多」').toBeTruthy()
        await more!.trigger('click')
        await waitFor(() => wrapper!.text().includes('加载失败'))
        assertNoBanned('加载更多失败态')

        // 改写后的文案在，且没有把信息量一起删掉
        expect(wrapper.text()).toContain('加载失败，重试')
        expect(wrapper.text()).toContain('已加载')
    })

    it('组件源码里不再残留这些句子（含 jsdom 打不到的导出浮层）', () => {
        const source = readFileSync(path.resolve(process.cwd(), 'src/pages/HanglaProto.vue'), 'utf8')
        for (const s of BANNED) expect(source, `源码里不应出现「${s}」`).not.toContain(s)
    })
})
