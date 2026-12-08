/**
 * 热榜的「2026 新番」维度（静态快照）
 *
 * ## 为什么是静态快照
 * 这份榜单来自 Bangumi `/v0/search/subjects`（`sort=heat`，2026-01-01~2026-12-31，
 * type=2 动画）。单页最多 20 条，100 条 = 5 次请求且会被限流；
 * 而它是「全站热度 Top 100」，一天内几乎不变。
 * 所以生产路径读 `src/data/bgm-2026-top.json`（零请求），
 * 由 `scripts/refresh-bgm-2026.mjs` 在能访问 api.bgm.tv 的机器上刷新。
 *
 * ## 顺序口径（勿改）
 * **顺序 = Bangumi 接口给出的顺序，绝不按 `collections` 重排。**
 * `sort=heat` 不等于收藏数排序（例：尼古喵喵 10,233 收藏排第 3，
 * 无职转生 10,477 排第 4）。一旦重排就与 Bangumi 页面不一致。
 *
 * ## 空快照
 * 快照缺失 / 为空 / 字段损坏时返回 `[]`（不抛错），由界面显示兜底文案并
 * 保留日 / 周 / 总三个 tab 可用 —— 一个维度坏了不能把整个热榜带走。
 */

/** 快照条目：只含页面要展示的字段 */
export interface YearTopItem {
   /** Bangumi subject id */
   id: number
   /** 原名 */
   name: string
   /** 中文名，可能为空串 */
   name_cn: string
   /** 首播日期 `YYYY-MM-DD`，可能为空串 */
   date: string
   /** Bangumi 评分（0 = 暂无） */
   score: number
   /** 收藏人数 */
   collections: number
   /** Bangumi 站内排名（0 = 暂无） */
   rank: number
   /** 平台（TV / WEB / OVA …） */
   platform: string
   /** 封面原图地址（`lain.bgm.tv`，展示时必须过 `proxyImage()`） */
   image: string
   /** 封面 2:3 缩略图（缺省时退回 `image`） */
   image_medium: string
   /** 封面小图（缺省时退回 `image`；注意 Bangumi 的 grid 是 75px 方形，别用它填 2:3 卡片） */
   image_grid: string
}

/** 快照文件的顶层结构：`{ count, items }`（兼容老版本的顶层数组） */
export interface YearTopSnapshot {
   count?: number
   items: unknown[]
}

/** 热榜周期 tab 的键 */
export type TrendingPeriod = '2026' | '24h' | 'week' | 'all'

/** tab 定义（顺序即展示顺序）：2026 新番在最前，作为默认 */
export const TRENDING_PERIODS: ReadonlyArray<{ key: TrendingPeriod; label: string }> = [
   { key: '2026', label: '2026 新番' },
   { key: '24h', label: '日榜' },
   { key: 'week', label: '周榜' },
   { key: 'all', label: '总榜' },
] as const

/** 默认周期：2026 新番 */
export const DEFAULT_TRENDING_PERIOD: TrendingPeriod = '2026'

/** 快照加载失败（缺失 / 空 / 损坏）时的兜底文案 */
export const YEAR_TOP_FALLBACK_TEXT = '2026 榜单加载失败'

/** 这个周期是否走静态快照（其余周期走 `/api/trending`） */
export function isYearTopPeriod(period: TrendingPeriod): period is '2026' {
   return period === '2026'
}

/** 展示用标题：有中文名用中文名，否则原名 */
export function yearTopTitle(item: YearTopItem): string {
   return item.name_cn.trim() || item.name.trim() || `#${item.id}`
}

/** 是否属于 2026 快照周期 */
function isRecord(value: unknown): value is Record<string, unknown> {
   return typeof value === 'object' && value !== null
}

function toFiniteNumber(value: unknown): number | null {
   return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 把原始快照（可能来自 JSON import，也可能是测试里的任意值）归一成 `YearTopItem[]`。
 *
 * 规则：
 * - `{ items: [...] }`（当前格式）或顶层数组（老格式）都接受
 * - 非数组 / null / 空数组 → `[]`
 * - 单条缺少 `id` 或 `name`（两者缺一就没法展示、没法填格子）→ 丢弃该条
 * - 数值字段缺失或非法 → 0（展示层再决定是否隐藏）
 * 不抛错是刻意的：这份数据是构建产物，坏一条不该白屏。
 */
export function normalizeYearTop(raw: unknown): YearTopItem[] {
   // 当前快照是 `{ count, items }`；老快照是顶层数组，两种都吃
   const list: unknown = Array.isArray(raw)
      ? raw
      : isRecord(raw) && Array.isArray(raw.items)
        ? raw.items
        : null
   if (!Array.isArray(list)) return []
   const raw$ = list

   const out: YearTopItem[] = []
   const seen = new Set<number>()

   for (const entry of raw$) {
      if (!isRecord(entry)) continue

      const id = toFiniteNumber(entry.id)
      const name = typeof entry.name === 'string' ? entry.name : ''
      if (id === null || id <= 0) continue
      if (!name && typeof entry.name_cn !== 'string') continue
      if (seen.has(id)) continue
      seen.add(id)

      const image = typeof entry.image === 'string' ? entry.image : ''

      out.push({
         id,
         name,
         name_cn: typeof entry.name_cn === 'string' ? entry.name_cn : '',
         date: typeof entry.date === 'string' ? entry.date : '',
         score: toFiniteNumber(entry.score) ?? 0,
         collections: toFiniteNumber(entry.collections) ?? 0,
         rank: toFiniteNumber(entry.rank) ?? 0,
         platform: typeof entry.platform === 'string' ? entry.platform : '',
         image,
         image_medium: typeof entry.image_medium === 'string' && entry.image_medium ? entry.image_medium : image,
         image_grid: typeof entry.image_grid === 'string' && entry.image_grid ? entry.image_grid : image,
      })
   }

   // 保持快照原顺序：这就是 Bangumi 的 heat 顺序，不得重排
   return out
}

/** Bangumi subject 页面地址（保留：条目外链的唯一来源） */
export function bangumiSubjectUrl(id: number): string {
   return `https://bgm.tv/subject/${id}`
}
