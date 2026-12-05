/**
 * /hangla 挑错器结果卡：元信息行（评分 / 年份 / 平台）空着就不占位
 *
 * 缘起（headless chrome 实测，390×844）：
 *   结果卡说明区是「名字 + 元信息行」，元信息行带 `mt-1`（4px），三个 `v-if` 字段全没有时
 *   它是**一个 0 子节点的空行**，但那 4px 外边距照样占着 ——
 *   本地回落池（`PROTO_POOL`，28 个角色，没有 score/date/platform）实测：
 *     说明区 24.5px = 名字 12.5 + 空行 0 + mt-1 4 + 上下内边距 8
 *     名字上方 4px、下方 8px → 卡片标题**偏上 4px**，整卡 202.5px
 *   有元信息时是 35.8px（名字 12.5 + 4 + 11.3 + 8），这个 4px 才是它该有的作用。
 *
 * 钉住三件事：
 *   1) 三个字段全没有时整行不渲染（不留 0 高但带外边距的空盒子）；
 *   2) 有字段时照旧渲染，内容与 `mt-1` 的间距一个字没动；
 *   3) 源码层守住这个 `v-if`，被人摘掉就红。
 *
 * 文案：本轮不涉及增删（元信息是数值/单位，属必需信息）。
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeout = 3000) {
    const started = Date.now()
    while (!cond()) {
        if (Date.now() - started > timeout) throw new Error('waitFor 超时')
        await sleep(20)
    }
}

const PAGE_WITH_META = {
    ok: true,
    status: 200,
    json: async () => ({
        data: [
            {
                id: 91001,
                name: '带元信息的角色',
                date: '2011-08-14',
                platform: 'TV',
                images: { large: 'https://example.invalid/cover.jpg' },
                rating: { score: 8.1 },
            },
        ],
        total: 1,
    }),
}

/** 挂载 + 打开挑错器（用第一层的「虚线＋」，会带一次空关键词搜索） */
async function mountAndOpenPicker() {
    const HanglaProto = (await import('~/pages/HanglaProto.vue')).default
    const wrapper = mount(HanglaProto, {
        global: { stubs: { teleport: true, VueDraggable: { template: '<div><slot /></div>' } } },
    })
    const addEntry = wrapper.findAll('button').find((b) => b.attributes('aria-label') === '添加')
    expect(addEntry, '第一层的虚线＋入口应该在').toBeTruthy()
    await addEntry!.trigger('click')
    await waitFor(() => wrapper.text().includes('加进榜里'))
    await waitFor(() => !wrapper.text().includes('搜索中…'))
    return wrapper
}

/** 结果网格里的卡片，以及每张卡的说明区（`.p-1`）子节点 */
function cardsOf(wrapper: VueWrapper) {
    const results = wrapper.find('[data-block="picker-results"]')
    const cards = results.findAll('.grid > button')
    return cards.map((card) => {
        const cap = card.find('.p-1')
        return {
            text: card.text(),
            caption: cap,
            captionKids: [...(cap.element as HTMLElement).children] as HTMLElement[],
        }
    })
}

describe('/hangla 结果卡的元信息行', () => {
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

    it('本地回落池：没有评分/年份/平台时，元信息行整行不渲染', async () => {
        // 网络失败 → usedFallback，结果来自 PROTO_POOL（三个字段都没有）
        vi.stubGlobal('fetch', vi.fn(async () => {
            throw new Error('probe-offline')
        }))
        wrapper = await mountAndOpenPicker()

        const cards = cardsOf(wrapper)
        expect(cards.length, '回落池应该有卡').toBeGreaterThan(0)

        for (const card of cards) {
            expect(card.captionKids.length, `说明区只该有名字一行：${card.text}`).toBe(1)
            expect(
                card.caption.element.querySelector('[class*="mt-1"]'),
                '说明区里不许留 0 高但带 mt-1 的空行',
            ).toBeNull()
        }
    })

    it('有评分/年份/平台时照旧渲染，且间距仍是 mt-1', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => PAGE_WITH_META))
        wrapper = await mountAndOpenPicker()

        const cards = cardsOf(wrapper)
        expect(cards.length).toBe(1)

        const meta = cards[0].captionKids[1] as HTMLElement | undefined
        expect(meta, '有字段时元信息行必须在').toBeTruthy()
        expect(meta!.className).toContain('mt-1')
        expect(meta!.textContent?.trim()).toBe('8.12011TV')
        expect(meta!.querySelectorAll('span')).toHaveLength(3)
    })

    it('源码层：元信息行必须是条件渲染，防止被人改回常驻空行', () => {
        const source = readFileSync(path.resolve(process.cwd(), 'src/pages/HanglaProto.vue'), 'utf8')

        // 必须带覆盖三个字段的 v-if，且 v-if 与 class 在同一个 div 上
        expect(source, '元信息行必须按 score/date/platform 条件渲染').toMatch(
            /<div v-if="it\.score \|\| it\.date \|\| it\.platform"[^>]*class="text-\[9px\] text-gray-400 leading-tight mt-1 flex gap-1"/,
        )

        // 反向：不许再出现「无条件 + mt-1」的那一版
        expect(source, '元信息行不许退回无条件渲染').not.toMatch(
            /<div class="text-\[9px\] text-gray-400 leading-tight mt-1 flex gap-1">/,
        )
    })
})
