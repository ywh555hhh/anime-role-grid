// @vitest-environment node
/**
 * 热榜「2026 新番」tab 守卫
 *
 * 这个 tab 的数据是静态快照 `src/data/bgm-2026-top.json`（生产路径零请求），
 * 所以最容易被无声破坏的三件事是：
 *   1. 快照被截断/字段被改名 —— 页面还渲染，但卡片空了一半
 *   2. 有人「顺手」按 collections 重排 —— 榜单与 Bangumi 不一致
 *   3. 快照缺失时白屏 —— 连带把好好的日/周/总也一起干掉
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
    DEFAULT_TRENDING_PERIOD,
    TRENDING_PERIODS,
    YEAR_TOP_FALLBACK_TEXT,
    bangumiSubjectUrl,
    isYearTopPeriod,
    normalizeYearTop,
    yearTopTitle,
    type YearTopItem,
} from '../src/logic/yearTop'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const SNAPSHOT_PATH = path.join(ROOT, 'src/data/bgm-2026-top.json')
const SEARCH_VUE = path.join(ROOT, 'src/components/Search.vue')

const rawSnapshot: unknown = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8'))
const snapshot = normalizeYearTop(rawSnapshot)
const searchSource = fs.readFileSync(SEARCH_VUE, 'utf8')

describe('2026 快照数据', () => {
    it('是 100 条', () => {
        expect(Array.isArray(rawSnapshot)).toBe(true)
        expect(snapshot).toHaveLength(100)
    })

    it('每条都有 id / name / date / score / collections 且类型正确', () => {
        for (const item of snapshot) {
            expect(typeof item.id).toBe('number')
            expect(item.id).toBeGreaterThan(0)
            expect(typeof item.name).toBe('string')
            expect(item.name.length).toBeGreaterThan(0)
            expect(typeof item.date).toBe('string')
            expect(item.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
            expect(typeof item.score).toBe('number')
            expect(Number.isFinite(item.score)).toBe(true)
            expect(typeof item.collections).toBe('number')
            expect(Number.isFinite(item.collections)).toBe(true)
        }
    })

    it('全部属于 2026 年（air_date 口径的落地检查）', () => {
        for (const item of snapshot) {
            expect(item.date.startsWith('2026-')).toBe(true)
        }
    })

    it('每张封面都在 Bangumi 图床（lain.bgm.tv，展示时走 /api/img 代理）', () => {
        for (const item of snapshot) {
            expect(item.image.startsWith('https://lain.bgm.tv/')).toBe(true)
        }
    })

    it('id 不重复', () => {
        expect(new Set(snapshot.map((i) => i.id)).size).toBe(snapshot.length)
    })

    /**
     * 顺序必须是 Bangumi `sort=heat` 的顺序，**不是** collections 降序。
     * 这组具体数字就是反例证据（尼古喵喵 10,233 排第 3，无职转生 10,477 排第 4）。
     * 一旦有人按收藏数重排，下面的断言立刻红。
     */
    it('保持 heat 顺序，没有被按收藏数重排', () => {
        const third = snapshot[2] as YearTopItem
        const fourth = snapshot[3] as YearTopItem
        expect(third.name_cn).toBe('尼古喵喵')
        expect(third.collections).toBe(10233)
        expect(fourth.collections).toBeGreaterThan(third.collections)

        // 若整体降序，则不会出现 collections 上升的相邻对
        const strictlyDescending = snapshot.every(
            (item, i) => i === 0 || (snapshot[i - 1] as YearTopItem).collections >= item.collections,
        )
        expect(strictlyDescending).toBe(false)
    })
})

describe('tab 配置与默认值', () => {
    it('默认周期是 2026', () => {
        expect(DEFAULT_TRENDING_PERIOD).toBe('2026')
        expect(isYearTopPeriod(DEFAULT_TRENDING_PERIOD)).toBe(true)
    })

    it('四个 tab，顺序为 2026 / 日 / 周 / 总', () => {
        expect(TRENDING_PERIODS.map((p) => p.key)).toEqual(['2026', '24h', 'week', 'all'])
        expect(TRENDING_PERIODS.map((p) => p.label)).toEqual([
            '2026 新番',
            '日榜',
            '周榜',
            '总榜',
        ])
    })

    it('Search.vue 用同一个默认值，且不再写死旧的 week', () => {
        expect(searchSource).toContain(
            "useStorage<TrendingPeriod>('anime-grid-trending-period', DEFAULT_TRENDING_PERIOD)",
        )
        expect(searchSource).not.toContain("'anime-grid-trending-period', 'week'")
        // tab 由配置驱动，不再手写三个 key 的数组
        expect(searchSource).toContain('v-for="p in TRENDING_PERIODS"')
        expect(searchSource).not.toContain("v-for=\"p in ['week', '24h', 'all']\"")
    })

    it('2026 tab 不发 /api/trending 请求（静态快照）', () => {
        expect(searchSource).toContain('isYearTopPeriod(activePeriod.value)')
        expect(searchSource).toContain('yearTopSnapshot')
    })
})

describe('空快照兜底', () => {
    it('缺失 / 空 / 脏数据都归一到 []，不抛错', () => {
        expect(normalizeYearTop(null)).toEqual([])
        expect(normalizeYearTop(undefined)).toEqual([])
        expect(normalizeYearTop([])).toEqual([])
        expect(normalizeYearTop('nope')).toEqual([])
        expect(normalizeYearTop({ data: [] })).toEqual([])
        expect(normalizeYearTop([null, 1, 'x', {}])).toEqual([])
        // 缺 id 或 name 的条目被丢弃，好条目留下
        expect(
            normalizeYearTop([
                { id: 1, name: 'ok' },
                { name: 'no id' },
                { id: 2 },
            ]).map((i) => i.id),
        ).toEqual([1])
    })

    it('兜底文案说清是 2026 榜单失败，且不承诺「马上就好」', () => {
        expect(YEAR_TOP_FALLBACK_TEXT).toContain('2026')
        expect(YEAR_TOP_FALLBACK_TEXT).toContain('失败')
        expect(YEAR_TOP_FALLBACK_TEXT).not.toContain('马上')
    })

    it('Search.vue 在空快照时渲染兜底文案并保留其它 tab', () => {
        expect(searchSource).toContain('YEAR_TOP_FALLBACK_TEXT')
        expect(searchSource).toContain('日榜 / 周榜 / 总榜不受影响')
        // 兜底不能让日/周/总的请求分支消失
        expect(searchSource).toContain('trendingLoading')
        expect(searchSource).toContain('rankedTrending')
    })
})

describe('展示与跳转', () => {
    it('有中文名用中文名，否则原名', () => {
        const base: YearTopItem = {
            id: 1,
            name: 'Original',
            name_cn: '',
            date: '2026-01-01',
            score: 8,
            collections: 100,
            rank: 1,
            platform: 'TV',
            image: '',
        }
        expect(yearTopTitle(base)).toBe('Original')
        expect(yearTopTitle({ ...base, name_cn: '中文名' })).toBe('中文名')
        expect(yearTopTitle({ ...base, name_cn: '  ' })).toBe('Original')
    })

    it('点击打开 bgm.tv/subject/<id>，新窗口', () => {
        expect(bangumiSubjectUrl(604826)).toBe('https://bgm.tv/subject/604826')
        expect(searchSource).toContain('bangumiSubjectUrl(item.id)')
        expect(searchSource).toContain('target="_blank"')
    })

    it('封面过同源代理（lain.bgm.tv 在白名单里，不能直连）', () => {
        expect(searchSource).toContain('proxyImage(bgmThumb(item.image, 100))')
    })
})
