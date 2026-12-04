/**
 * /hangla 原型：去抖窗口内离开页面，也必须保住最新修改
 *
 * 榜单写入有 300ms 去抖（拖拽会高频改数组，localStorage 是同步 IO）。
 * 问题是最后一次修改会悬在内存里：拖拽 / 批量添加后马上刷新或关页面，
 * 读回来的就是上一版。这个用例检查 pagehide 和「页面变为 hidden」两个
 * 最后时机都会立刻落盘，同时确认日常去抖没被破坏（否则拖拽又会卡）。
 *
 * 只 mock fetch（搜索结果），VueDraggable 用透明组件，其余都是组件本身。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { STORE_KEYS, debounce } from '~/logic/protoMemory'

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

/** 打开第一层的添加面板，选中一个条目并提交 —— 走的是真实的批量添加路径 */
async function addOneItem(wrapper: VueWrapper) {
    const addEntry = findButton(wrapper, '＋添加')
    expect(addEntry, '第一层的虚线＋入口应该在').toBeTruthy()
    await addEntry!.trigger('click')
    await waitFor(() => wrapper.findAll('.grid button').length > 0)
    await wrapper.findAll('.grid button')[0].trigger('click')
    const commit = wrapper.findAll('button').find((b) => b.text().includes('添加到「夯」'))
    expect(commit, '底部提交按钮应该在').toBeTruthy()
    await commit!.trigger('click')
}

function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
}

describe('/hangla 离开页面前落盘最新修改', () => {
    let wrapper: VueWrapper | null = null

    beforeEach(() => {
        window.localStorage.clear()
        window.sessionStorage.clear()
        setVisibility('visible')
    })

    afterEach(() => {
        wrapper?.unmount()
        wrapper = null
        setVisibility('visible')
    })

    async function mountProto() {
        const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
        wrapper = mount(HanglaProto, {
            global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
        })
        return wrapper
    }

    it('添加后 300ms 内触发 pagehide，最新榜立刻写入存档', async () => {
        await mountProto()
        await addOneItem(wrapper!)

        // 去抖还在跑：此刻存档里还没有这一条（日常行为没变）
        expect(storedBoard(), '300ms 内本来不该写盘').toBeNull()

        window.dispatchEvent(new Event('pagehide'))

        const stored = storedBoard()
        expect(stored, 'pagehide 应该把待写入的快照立刻落地').not.toBeNull()
        expect(stored!.tiers[0].items).toHaveLength(1)
        expect(stored!.tiers[0].items[0].uid).toBeTruthy()
    })

    it('页面变为 hidden 时同样立刻写入', async () => {
        await mountProto()
        await addOneItem(wrapper!)
        expect(storedBoard()).toBeNull()

        setVisibility('hidden')
        document.dispatchEvent(new Event('visibilitychange'))

        expect(storedBoard(), 'hidden 是移动端更可靠的最后时机').not.toBeNull()
        expect(storedBoard()!.tiers[0].items).toHaveLength(1)
    })

    it('可见状态下切换标签不会提前写盘（去抖仍然有效）', async () => {
        await mountProto()
        await addOneItem(wrapper!)

        document.dispatchEvent(new Event('visibilitychange'))
        expect(storedBoard(), 'visible 时不该触发落盘').toBeNull()

        // 计时器到点后照旧写入 —— flush 没有把日常路径搞坏
        await waitFor(() => storedBoard() !== null)
        expect(storedBoard()!.tiers[0].items).toHaveLength(1)
    })

    it('flush 用最新参数执行一次，没有待执行的调用就是空操作', async () => {
        const calls: number[] = []
        const d = debounce((n: number) => calls.push(n), 10)
        expect(typeof d.flush).toBe('function')

        d.flush()
        expect(calls, '没有待执行调用时 flush 不该产生副作用').toEqual([])

        d(1)
        d(2)
        d(3)
        d.flush()
        expect(calls, '只执行最新一次，且只执行一次').toEqual([3])

        d.flush()
        await sleep(30)
        expect(calls).toEqual([3])
    })

    it('重新装载后能看到 flush 下来的内容（模拟刷新）', async () => {
        await mountProto()
        await addOneItem(wrapper!)
        window.dispatchEvent(new Event('pagehide'))
        const savedCount = storedBoard()!.tiers[0].items.length

        wrapper!.unmount()
        wrapper = null
        await mountProto()

        // 新实例从 localStorage 恢复：第一层已经有刚才加的那一项
        const restored = storedBoard()
        expect(restored!.tiers[0].items).toHaveLength(savedCount)
        expect(wrapper!.findAll('img').length).toBeGreaterThan(0)
    })
})
