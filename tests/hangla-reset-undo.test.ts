/**
 * /hangla 原型：误触「重置」必须可撤销
 *
 * 重置按钮紧挨撤销/重做，点一下就会把整张榜换成默认层级、清掉历史。
 * 这个用例走完整的用户路径：先排好带条目的榜 → 点重置 → 点提示条上的「撤销」，
 * 断言层名、颜色、条目和顺序全部回到重置前，并且刷新（重新读 localStorage）后仍在。
 *
 * 只 mock fetch（搜索结果）和 VueDraggable（不需要真实拖拽库），其余都是组件本身。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { STORE_KEYS } from '~/logic/protoMemory'

const SEARCH_ITEM = {
    id: 90001,
    name: '测试角色',
    images: { large: 'https://example.invalid/cover.jpg' },
}

vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ data: [SEARCH_ITEM], total: 1 }),
    })),
)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 等到某个条件成立（最长 3 秒），用于等去抖写入 / 搜索返回 */
async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

interface StoredBoard {
    tiers: { key: number; name: string; color: string; items: { uid: string }[] }[]
    seq: number
}

function storedBoard(): StoredBoard | null {
    const raw = window.localStorage.getItem(STORE_KEYS.board)
    return raw ? (JSON.parse(raw) as StoredBoard) : null
}

function findButton(wrapper: VueWrapper, text: string) {
    return wrapper.findAll('button').find((b) => b.text().trim() === text)
}

describe('/hangla 重置可撤销', () => {
    let wrapper: VueWrapper | null = null

    beforeEach(() => {
        window.localStorage.clear()
        window.sessionStorage.clear()
    })

    afterEach(() => {
        wrapper?.unmount()
        wrapper = null
    })

    it('重置后从提示条撤销，层名/颜色/条目/顺序全部恢复并写回存档', async () => {
        const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(HanglaProto, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        // ---- 排一张非默认的榜：打开第一层的添加面板，选中一个条目加进去 ----
        const addEntry = findButton(wrapper, '＋添加')
        expect(addEntry, '第一层的虚线＋入口应该在').toBeTruthy()
        await addEntry!.trigger('click')
        await waitFor(() => wrapper!.findAll('.grid button').length > 0)
        await wrapper.findAll('.grid button')[0].trigger('click')
        const commit = wrapper.findAll('button').find((b) => b.text().includes('添加到「夯」'))
        expect(commit).toBeTruthy()
        await commit!.trigger('click')
        expect(wrapper.text()).not.toContain('加进榜里')

        // ---- 编辑：新增一层、改名、改色 ----
        await findButton(wrapper, '层级编辑')!.trigger('click')
        await findButton(wrapper, '＋ 加一层')!.trigger('click')
        const nameInput = wrapper
            .findAll('input')
            .find((i) => (i.element as HTMLInputElement).value === '新层级')
        expect(nameInput, '新增层级的名称输入框应该在').toBeTruthy()
        ;(nameInput!.element as HTMLInputElement).value = '我的自建层'
        await nameInput!.trigger('change')
        const colorInput = wrapper.find('input[type="color"]')
        ;(colorInput.element as HTMLInputElement).value = '#123456'
        await colorInput.trigger('input')

        // 等去抖存档落盘，拿到「重置前」的权威状态
        await waitFor(() => storedBoard()?.tiers.length === 6)
        await waitFor(() => storedBoard()?.tiers.some((t) => t.name === '我的自建层') ?? false)
        await waitFor(() => storedBoard()?.tiers.some((t) => t.color === '#123456') ?? false)
        await waitFor(() => storedBoard()?.tiers[0].items.length === 1)
        const before = structuredClone(storedBoard()!.tiers)

        // ---- 误触重置 ----
        await findButton(wrapper, '重置')!.trigger('click')
        expect(wrapper.text()).toContain('已重置为默认层级')
        expect(wrapper.text()).toContain('撤销')
        expect(wrapper.text()).not.toContain('我的自建层')
        // 默认层级会重新写回存档（去抖 300ms）
        await waitFor(() => storedBoard() !== null)
        expect(storedBoard()!.tiers.map((t) => t.name)).toEqual(['夯', '顶级', '人上人', 'NPC', '拉完了'])

        // ---- 从提示条撤销 ----
        const undoToast = wrapper.findAll('button').find((b) => b.text().trim() === '撤销')
        expect(undoToast, '提示条上应有可点的撤销按钮').toBeTruthy()
        await undoToast!.trigger('click')

        // 层名、颜色、条目、顺序全部一致
        await waitFor(() => storedBoard()?.tiers.length === 6)
        await waitFor(() => storedBoard()?.tiers.some((t) => t.name === '我的自建层') ?? false)
        expect(storedBoard()!.tiers).toEqual(before)
        // 退出编辑态：层名在编辑态是 input 的 value，不在文本里
        await findButton(wrapper, '层级编辑')!.trigger('click')
        expect(wrapper.text()).toContain('我的自建层')
        expect(wrapper.text()).toContain('已恢复重置前的榜单')

        // 「刷新后仍保留」= 重新从 localStorage 装载到同样的榜
        wrapper.unmount()
        wrapper = mount(HanglaProto, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        await waitFor(() => wrapper!.text().includes('我的自建层'))
        expect(wrapper.text()).toContain('我的自建层')
    })
})
