<script setup lang="ts">
/**
 * /hangla 原型 v2 —— PROTOTYPE，验证完即删
 * ========================================
 *
 * 本版要验证的是**主操作模型**：
 *
 *   预览区（层级行）里每层末尾有一个「虚线 + 空位」
 *          ↓ 点它
 *   弹框打开，作用域 = 你刚点的那一层
 *          ↓
 *   搜索 + 筛选 + 排序 作品 → 多选 → 点「添加」
 *          ↓
 *   选中的物品直接落进那一层
 *
 * 为什么取代了 v1 的 A/B/C 托盘方案：
 *   v1 是「先选物品 → 再找放哪层」，中间有个托盘中间态；
 *   本模型把顺序倒过来 —— **目的地在点击的瞬间就确定了**，
 *   于是不需要托盘、不需要拖拽门槛、也不需要候选池。
 *
 * 仍然保留：
 *   - 层内/跨层拖动（长按拾起）—— 排完之后微调
 *   - 层级编辑（改名/改色/增删/上下移）、撤销重做
 *   - 品牌头 紧凑/完整 切换（PRD §7.2 的取舍）
 *
 * 刻意不做：导出图片、短链、落地页、做同款、账号。
 *
 * 数据来源：经 vite 的 dev proxy 调用 /api/search（服务端代理，带鉴权与缓存）。
 * 网络失败时回落到硬编码的 28 个真实角色，保证原型永远能用。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { VueDraggable } from 'vue-draggable-plus'
import { PROTO_POOL } from '~/pages/hangla-proto-items'
import { bgmThumb, proxyImage } from '~/logic/imageUrl'
import { drawHanglaBoard } from '~/logic/hanglaDraw'
import {
    STORE_KEYS,
    createQueryCache,
    debounce,
    isBoolean,
    isNumber,
    isOptionalNumber,
    isOptionalString,
    isString,
    loadStored,
    removeStored,
    saveStored,
} from '~/logic/protoMemory'

// ---------------------------------------------------------------- 常量

/**
 * 用**相对路径**而不是写死生产域名：
 *   - 将来 /hangla 上线在 oshigrid.me 上时，同源调用本来就是这个路径
 *   - 本地开发时由 vite 的 dev proxy（见 vite.config.ts）转给生产，
 *     浏览器看来是同源请求 —— 既不触发 CORS 预检，也不需要 CORS 头
 */
const SEARCH_API = '/api/search'

/**
 * 图片一律走同源代理。缩略图派生统一由 imageUrl.ts 的 bgmThumb 负责。
 *
 * 这里必须是**相对路径**，不能写死 `https://oshigrid.me/api/img`：
 *   - 绝对地址在本地（localhost）和预览站上都变成跨域请求
 *   - 而 /api/img 刻意不返回 CORS 头（见 functions/api/img.ts 的设计说明）
 *   - 导出时 hanglaDraw 会设 crossOrigin='anonymous'，跨域且无 CORS → 图片加载失败
 *     → 画布上只剩透明占位图（<img> 看着正常，导出的图里却是空的）
 * 相对路径在两边都成立：本地由 vite 的 dev proxy 转发，线上本来同源。
 */
const imgSrc = (u: string, width?: number) => proxyImage(width ? bgmThumb(u, width) : u)

/** PRD §11.1 的默认层级配色 */
const DEFAULT_TIERS = [
    { name: '夯', color: '#e4007f' },
    { name: '顶级', color: '#ec4899' },
    { name: '人上人', color: '#f472b6' },
    { name: 'NPC', color: '#9ca3af' },
    { name: '拉完了', color: '#6b7280' },
]

const HISTORY_LIMIT = 20
/** 每页取多少条。上游对 limit 的上限是 20（实测 limit=25 只回 20 条）。 */
const PAGE_SIZE = 20

/** 可搜索的类型。type 数值是 Bangumi 的 subject type */
type Kind = 'character' | 'anime' | 'manga' | 'novel' | 'game' | 'music' | 'all'

const KIND_TABS: Array<{ key: Kind; label: string }> = [
    { key: 'anime', label: '动画' },
    { key: 'character', label: '角色' },
    { key: 'manga', label: '漫画' },
    { key: 'novel', label: '书籍' },
    { key: 'game', label: '游戏' },
    { key: 'music', label: '音乐' },
    { key: 'all', label: '全部作品' },
]

/** 类型 → Bangumi 请求参数 */
const KIND_QUERY: Record<Kind, { searchMode: 'character' | 'subject'; types: number[]; platformOnly?: string }> = {
    character: { searchMode: 'character', types: [1] },
    anime: { searchMode: 'subject', types: [2] },
    // 漫画与书籍在 Bangumi 里同属 type=1（书籍），靠 platform 区分
    manga: { searchMode: 'subject', types: [1], platformOnly: '漫画' },
    novel: { searchMode: 'subject', types: [1], platformOnly: '小说' },
    game: { searchMode: 'subject', types: [4] },
    music: { searchMode: 'subject', types: [3] },
    all: { searchMode: 'subject', types: [1, 2, 3, 4] },
}

/** 排序：match/score/heat 服务端支持（已实测）；collects 只能客户端排（角色没有 rating） */
type SortKey = 'match' | 'score' | 'heat' | 'collects'

const SORTS_BY_KIND: Record<'character' | 'subject', Array<{ key: SortKey; label: string }>> = {
    subject: [
        { key: 'match', label: '相关度' },
        { key: 'score', label: '评分' },
        { key: 'heat', label: '热度' },
    ],
    character: [
        { key: 'match', label: '相关度' },
        { key: 'collects', label: '收藏数' },
    ],
}

/** 年份筛选 → Bangumi 的 air_date 过滤器（已实测服务端生效） */
type YearKey = 'all' | '2020s' | '2010s' | '2000s' | 'older'

const YEAR_FILTERS: Array<{ key: YearKey; label: string; range?: string[] }> = [
    { key: 'all', label: '全部年份' },
    { key: '2020s', label: '2020后', range: ['>=2020-01-01'] },
    { key: '2010s', label: '2010s', range: ['>=2010-01-01', '<2020-01-01'] },
    { key: '2000s', label: '2000s', range: ['>=2000-01-01', '<2010-01-01'] },
    { key: 'older', label: '更早', range: ['<2000-01-01'] },
]

// ---------------------------------------------------------------- 类型

/** 榜上的一个物品。可选字段来自 Bangumi 返回，展示评分/年份与排序都会读到 */
interface BoardItem {
    /**
     * 真正唯一的键。
     * Bangumi 的角色 id 与作品 id 是两个独立空间（实测角色返回 1 2 3 4 5…，
     * 作品返回 10380 328609 …），数值会撞。只用 id 做去重和 v-for key 会丢东西。
     */
    uid: string
    id: number
    name: string
    image: string
    score?: number
    date?: string
    platform?: string
    collects?: number
}

interface Tier {
    key: number
    name: string
    color: string
    items: BoardItem[]
}

let tierSeq = 0
const buildTiers = (): Tier[] =>
    DEFAULT_TIERS.map((t) => ({ key: ++tierSeq, name: t.name, color: t.color, items: [] }))

// ---------------------------------------------------------------- 记忆：形状校验
//
// localStorage 是**外部输入**：可能是旧版本写的，也可能被用户手改过。
// 所以每个字段都校验；不过就当「没记忆」→ 用默认层级，绝不能因为脏数据白屏。

function isBoardItemShape(v: unknown): v is BoardItem {
    if (typeof v !== 'object' || v === null) return false
    const r = v as Record<string, unknown>
    return (
        isString(r.uid) &&
        isNumber(r.id) &&
        isString(r.name) &&
        isString(r.image) &&
        isOptionalNumber(r.score) &&
        isOptionalString(r.date) &&
        isOptionalString(r.platform) &&
        isOptionalNumber(r.collects)
    )
}

function isTierShape(v: unknown): v is Tier {
    if (typeof v !== 'object' || v === null) return false
    const r = v as Record<string, unknown>
    return (
        isNumber(r.key) &&
        isString(r.name) &&
        isString(r.color) &&
        Array.isArray(r.items) &&
        r.items.every(isBoardItemShape)
    )
}

interface BoardState {
    tiers: Tier[]
    seq: number
}

function isBoardState(v: unknown): v is BoardState {
    if (typeof v !== 'object' || v === null) return false
    const r = v as Record<string, unknown>
    return isNumber(r.seq) && Array.isArray(r.tiers) && r.tiers.length > 0 && r.tiers.every(isTierShape)
}

interface Prefs {
    title: string
    author: string
    showNames: boolean
    showQr: boolean
    headerMode: 'full' | 'compact'
    kind: Kind
    keyword: string
    sort: SortKey
    yearKey: YearKey
}

function isPrefsShape(v: unknown): v is Prefs {
    if (typeof v !== 'object' || v === null) return false
    const r = v as Record<string, unknown>
    return (
        isString(r.title) &&
        isString(r.author) &&
        isBoolean(r.showNames) &&
        isBoolean(r.showQr) &&
        (r.headerMode === 'full' || r.headerMode === 'compact') &&
        KIND_TABS.some((t) => t.key === r.kind) &&
        isString(r.keyword) &&
        typeof r.sort === 'string' &&
        typeof r.yearKey === 'string'
    )
}

const prefs = loadStored<Prefs>(STORE_KEYS.prefs, isPrefsShape)

// ---------------------------------------------------------------- 榜状态

const restoredBoard = loadStored<BoardState>(STORE_KEYS.board, isBoardState)
if (restoredBoard) {
    // tierSeq 既要尊重存下的值，也不能低于已有的最大 key，否则新建层级会撞 key
    tierSeq = Math.max(restoredBoard.seq, 0, ...restoredBoard.tiers.map((t) => t.key))
}

const tiers = ref<Tier[]>(restoredBoard ? restoredBoard.tiers : buildTiers())
const editMode = ref(false)
const showState = ref(false)
const headerMode = ref<'full' | 'compact'>(prefs?.headerMode ?? 'compact')
const flashTier = ref<number | null>(null)

/**
 * 首次进入的一次性引导。
 *
 * 原型提示条那句话（「点任意层里的虚线 ＋ → …」）原来常驻在页面最后一条横条上 ——
 * 它只在第一次有用，之后每次进页面都在讲同一件事。现在只显示一次：
 * 点关闭就写一个标记，之后永不再现（backlog「整页是否只留 1 处引导」的拍板结论）。
 * 标记写不进去（无痕 / 配额满）只会让下次再显示一遍，不影响任何功能。
 */
const isSeenShape = (v: unknown): v is true => v === true
const hintSeen = ref(loadStored<true>(STORE_KEYS.firstRunHint, isSeenShape) === true)
function dismissHint() {
    hintSeen.value = true
    saveStored(STORE_KEYS.firstRunHint, true)
}

/**
 * 轻量提示。
 *
 * 刻意不用 window.alert：它会**阻塞整个页面**（连 CDP 的输入事件都发不进去），
 * 在手机上也很难看。toast 是非阻塞的，不影响接着操作。
 */
interface ToastAction {
    label: string
    run: () => void
}

const toast = ref('')
/** 提示条上的可选动作（如"撤销"）。toast 消失时一并清掉，避免点到已过期的动作 */
const toastAction = ref<ToastAction | null>(null)
let toastTimer: number | undefined
function showToast(msg: string, ms = 2600, action: ToastAction | null = null) {
    toast.value = msg
    toastAction.value = action
    if (toastTimer !== undefined) window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
        toast.value = ''
        toastAction.value = null
    }, ms)
}
function clearToast() {
    if (toastTimer !== undefined) window.clearTimeout(toastTimer)
    toast.value = ''
    toastAction.value = null
}
function runToastAction() {
    const action = toastAction.value
    if (!action) return
    clearToast()
    action.run()
}

interface Snapshot { tiers: Tier[] }
const undoStack = ref<Snapshot[]>([])
const redoStack = ref<Snapshot[]>([])

const snapshot = (): Snapshot => ({ tiers: JSON.parse(JSON.stringify(tiers.value)) })
function pushHistory() {
    undoStack.value.push(snapshot())
    if (undoStack.value.length > HISTORY_LIMIT) undoStack.value.shift()
    redoStack.value = []
}
function undo() {
    const s = undoStack.value.pop()
    if (!s) return
    redoStack.value.push(snapshot())
    tiers.value = s.tiers
}
function redo() {
    const s = redoStack.value.pop()
    if (!s) return
    undoStack.value.push(snapshot())
    tiers.value = s.tiers
}
function resetAll() {
    // 重置是破坏性操作，必须先存一份快照：否则点错一次就找不回整张榜。
    // 撤销栈刻意**不清空** —— 重置前的删除/排序也仍然可以继续撤销。
    pushHistory()
    tiers.value = buildTiers()
    // 连记忆一起清：否则刷新一下旧榜又回来了，比不重置更困惑。
    // 撤销时 watch(tiers) 会把恢复后的榜单重新写回，所以刷新也还在。
    removeStored(STORE_KEYS.board)
    showToast('已重置', 6000, {
        label: '撤销',
        run: () => {
            undo()
            showToast('已恢复')
        },
    })
}

// ---------------------------------------------------------------- 记忆：写回榜
//
// 去抖 300ms：拖拽会高频改数组，而 localStorage 是同步 IO，
// 每次 push 都写一遍会直接造成拖拽卡顿。
const persistBoard = debounce(
    () => saveStored(STORE_KEYS.board, { tiers: tiers.value, seq: tierSeq }),
    300,
)
watch(tiers, persistBoard, { deep: true })

/**
 * 页面要走了就别再等去抖 —— 立刻把待写入的快照落地。
 *
 * 300ms 去抖是为了拖拽不卡（localStorage 是同步 IO），代价是最后一次修改
 * 还悬在内存里。用户在窗口期内刷新 / 关标签 / 切后台，读到的就是上一次的版本，
 * 拖拽和批量添加最容易中招。
 *
 *   pagehide          刷新、关页面、跳链时触发（bfcache 也算），比 beforeunload
 *                     可靠：手机上 beforeunload 常被直接跳过。
 *   visibilitychange  切后台/切标签时更早触发，移动端尤其重要（可能不等到 pagehide
 *                     就因内存被回收）。只处理 hidden，显示出来时不必写。
 */
function flushBoardNow() { persistBoard.flush() }
function onVisibilityChange() {
    if (document.visibilityState === 'hidden') flushBoardNow()
}
window.addEventListener('pagehide', flushBoardNow)
document.addEventListener('visibilitychange', onVisibilityChange)
onBeforeUnmount(() => {
    window.removeEventListener('pagehide', flushBoardNow)
    document.removeEventListener('visibilitychange', onVisibilityChange)
})

// ---------------------------------------------------------------- 层级编辑

function renameTier(tier: Tier, name: string) { pushHistory(); tier.name = name }
function recolorTier(tier: Tier, color: string) { pushHistory(); tier.color = color }
function addTier() {
    pushHistory()
    tiers.value.push({ key: ++tierSeq, name: '新层级', color: '#a78bfa', items: [] })
}
function removeTier(tier: Tier) {
    pushHistory()
    tiers.value = tiers.value.filter((t) => t.key !== tier.key)
}
function moveTier(index: number, dir: -1 | 1) {
    const to = index + dir
    const arr = tiers.value
    const a = arr[index], b = arr[to]
    if (!a || !b) return
    pushHistory()
    arr[index] = b
    arr[to] = a
}
function removeItem(tier: Tier, uid: string) {
    pushHistory()
    tier.items = tier.items.filter((i) => i.uid !== uid)
}

/** 拖动开始前存快照（SortableJS 直接改数组，没有更早的钩子） */
function onDragStart() { pushHistory() }

// ---------------------------------------------------------------- 弹框与搜索

const dialogOpen = ref(false)
const dialogTierKey = ref<number | null>(null)
const dialogTier = computed(() => tiers.value.find((t) => t.key === dialogTierKey.value) ?? null)

const kind = ref<Kind>(prefs?.kind ?? 'anime')
const keyword = ref(prefs?.keyword ?? '')
const sort = ref<SortKey>(prefs?.sort ?? 'heat')
const yearKey = ref<YearKey>(prefs?.yearKey ?? 'all')
const rankedOnly = ref(false)
const platformFilter = ref('')          // 客户端过滤（Bangumi 的 filter 不支持 platform）

/**
 * 搜索结果缓存：按查询指纹索引，LRU + sessionStorage 镜像。
 *
 * 命中就瞬间出结果、不转圈；条目旧了仍然先给旧的，后台再换新。
 * limit 40 是有意的：一个用户实际会用的查询组合就那么多，多了只是白占内存。
 */
/**
 * 一页搜索结果。
 *
 * 带 total 才能**准确**判断「到底了」—— 上游确实会返回 total（实测 total=53），
 * 比「返回条数 < limit」这种猜法可靠得多。
 */
interface SearchPage {
    items: BoardItem[]
    total: number
}

const isSearchPage = (v: unknown): v is SearchPage => {
    if (typeof v !== 'object' || v === null) return false
    const r = v as Record<string, unknown>
    return isNumber(r.total) && Array.isArray(r.items) && r.items.every(isBoardItemShape)
}

/**
 * 搜索结果缓存：按「查询指纹 + 页码」索引，LRU + sessionStorage 镜像。
 *
 * 每页单独做键（而不是整个查询只存一条），这样翻回去过的页不用重新请求，
 * 命中粒度也更细。
 */
const searchCache = createQueryCache<SearchPage>({
    limit: 60,
    ttlMs: 10 * 60_000,
    mirrorKey: STORE_KEYS.searchCache,
    mirrorValidate: isSearchPage,
})
const revalidating = ref(false)
const cacheHits = ref(0)

// ---------------------------------------------------------------- 翻页状态

/**
 * 已经取回的原始条数（= 下一页的 offset）。
 *
 * 不能用 rawResults.length：跨页会按 uid 去重（上游分页确实会给重复项），
 * 用去重后的长度推进 offset 会卡在同一条上反复请求。
 */
const nextOffset = ref(0)
const totalCount = ref(0)
const loadingMore = ref(false)
const loadMoreError = ref('')
const scrollEl = ref<HTMLElement | null>(null)

/**
 * 竞态守卫。
 *
 * 每次请求领一个序号；回来时序号对不上，说明用户已经改了条件 ——
 * 直接丢弃，否则旧请求会覆盖新结果（这个 bug 很难复现但一旦发生就很难解释）。
 */
let requestSeq = 0

/**
 * 无限滚动也不能真的无限。
 *
 * 空关键词的默认榜是「整个库按热度排」，总数能到四位数 ——
 * 一路滚下去既费流量、也没意义（人在几百条里根本挑不出东西）。
 * 停在一个合理位置、并**明确引导用关键词缩小范围**，比无限加载有用得多。
 */
const MAX_ITEMS = 200

/** 到底没有。用「已消费 < 总数」判断，并受上限约束 */
const hasMore = computed(
    () =>
        totalCount.value > 0 &&
        nextOffset.value > 0 &&
        nextOffset.value < totalCount.value &&
        nextOffset.value < MAX_ITEMS,
)

/** 是因为到了上限而停（而不是真的没有更多） */
const reachedCap = computed(
    () => nextOffset.value >= MAX_ITEMS && totalCount.value > nextOffset.value,
)

/** 网络返回的原始一批：只有它需要联网 */
const rawResults = ref<BoardItem[]>([])
/**
 * 真正展示的结果 = 原始结果 + 客户端过滤/排序。
 *
 * 做成 computed 之后，「平台」筛选和角色的「收藏数」排序都是**瞬间**生效，
 * 不再需要重新联网 —— 之前这两项是先改状态、但结果要等下一次 runSearch 才变，
 * 点了像没反应。
 */
const results = computed(() => {
    const q = KIND_QUERY[kind.value]
    let list = rawResults.value
    if (q.platformOnly) list = list.filter((i) => i.platform === q.platformOnly)
    if (platformFilter.value) list = list.filter((i) => i.platform === platformFilter.value)
    if (q.searchMode === 'character' && sort.value === 'collects') {
        list = [...list].sort((a, b) => (b.collects || 0) - (a.collects || 0))
    }
    return list
})

/**
 * 选中的是**物品本体**，而不是只存 id。
 *
 * 之前只存 id、添加时再回 results 里反查，于是「选中后一旦重新搜索」，
 * results 被整批替换 → 反查落空 → 物品被静默丢弃，而底部还显示「已选 N」。
 */
const selectedItems = ref<BoardItem[]>([])
const isSelected = (it: BoardItem) => selectedItems.value.some((s) => s.uid === it.uid)
const loading = ref(false)
const searchError = ref('')
const usedFallback = ref(false)

const availableSorts = computed(() => SORTS_BY_KIND[KIND_QUERY[kind.value].searchMode])
const isSubject = computed(() => KIND_QUERY[kind.value].searchMode === 'subject')

/** 结果里出现过的平台（据此生成平台筛选项，不必写死） */
const platformOptions = computed(() => {
    const set = new Set<string>()
    // 必须用 rawResults：用过滤后的 results 的话，
    // 一选中某个平台，其他平台选项就会消失，等于选不回来了
    for (const r of rawResults.value) if (r.platform) set.add(r.platform)
    // ★ 已选但当前这批结果里没有的平台也要列出来。
    // 否则换关键词后选项会变，而 platformFilter 仍在生效 ——
    // 结果为空却看不出原因，也没地方取消。
    if (platformFilter.value) set.add(platformFilter.value)
    return [...set].slice(0, 10)
})

// ---------------------------------------------------------------- 筛选（收进面板）

/** 筛选面板开关。排序/年份/名次/平台都收进去，不再固定占 4 行高 */
const filterSheetOpen = ref(false)

/** 生效中的筛选数量，显示在「筛选」按钮上 */
const activeFilterCount = computed(() => {
    let n = 0
    if (isSubject.value) {
        if (sort.value !== 'heat') n++
        if (yearKey.value !== 'all') n++
        if (rankedOnly.value) n++
    } else if (sort.value !== 'match') {
        n++
    }
    if (platformFilter.value) n++
    return n
})

/** 折叠时把生效的条件写出来，一眼知道自己在看哪个子集 */
const activeFilterSummary = computed(() => {
    const parts: string[] = []
    const sortLabel = availableSorts.value.find((s) => s.key === sort.value)?.label
    const sortIsDefault = isSubject.value ? sort.value === 'heat' : sort.value === 'match'
    if (sortLabel && !sortIsDefault) parts.push(sortLabel)
    if (isSubject.value && yearKey.value !== 'all') {
        parts.push(YEAR_FILTERS.find((y) => y.key === yearKey.value)?.label ?? '')
    }
    if (isSubject.value && rankedOnly.value) parts.push('只要有名次')
    if (platformFilter.value) parts.push(platformFilter.value)
    return parts.filter(Boolean).join(' · ')
})

/**
 * uid → 它现在在哪一层。
 * 用来在结果卡上直接标出「已经在榜上了」—— 之前完全看不出来，
 * 于是只能选完点添加、再被 toast 告知"已经在里了"，白操作一次。
 */
const placedByUid = computed(() => {
    const m = new Map<string, Tier>()
    for (const t of tiers.value) for (const it of t.items) m.set(it.uid, t)
    return m
})

function clearFilters() {
    const allowed = SORTS_BY_KIND[KIND_QUERY[kind.value].searchMode].map((s) => s.key)
    sort.value = allowed.includes('heat') ? 'heat' : allowed[0] ?? 'match'
    yearKey.value = 'all'
    rankedOnly.value = false
    platformFilter.value = ''
    void runSearch()
}

/**
 * 滚动到「距底部还有 600px」就取下一页 —— 就是「提前预取」。
 *
 * 这里刻意用 @scroll 算距离，而不是 IntersectionObserver：
 *   - 它直接对应「用户真的在滚」这个动作，不依赖 observer 的 root 算对没有
 *   - 少一个需要挂载/卸载的生命周期，也就少一类「ref 为空所以从来不触发」的隐患
 *   - 预取阈值就是一行减法，行为完全可预测
 *
 * 注意：自动加载只是「顺手」，真正保底的入口是底部那条常驻的「加载更多」——
 * 无论自动触发有没有生效，用户总能手动点。
 */
function onResultsScroll(e: Event) {
    const el = e.target as HTMLElement | null
    if (!el) return
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    if (distanceToBottom < 600) void loadMore()
}

function openDialog(tierKey: number) {
    dialogTierKey.value = tierKey
    // 刻意不在里清空选择：误触关闭再打开不该丢掉已选的（用户反馈「没有记忆」）
    dialogOpen.value = true
    void runSearch()
}

function closeDialog() {
    // 也不重置 platformFilter：筛选项属于「记忆」的一部分，面板里看得到
    dialogOpen.value = false
    filterSheetOpen.value = false
}

/** 切换类型时把排序收敛到该类型支持的范围 */
function setKind(k: Kind) {
    kind.value = k
    platformFilter.value = ''
    rankedOnly.value = false
    const allowed = SORTS_BY_KIND[KIND_QUERY[k].searchMode].map((s) => s.key)
    // 收敛到该类型**支持**的排序。之前固定回落到 'heat'，
    // 但角色只有 相关度/收藏数，'heat' 对角色不合法 →
    // 结果是一个 chip 都不高亮、而且查询参数也是错的。
    if (!allowed.includes(sort.value)) sort.value = allowed[0] ?? 'match'
    void runSearch()
}

/** Bangumi 搜索接口返回的最小字段集（只声明我们真正用到的，避免 any） */
interface RawBgmItem {
    id: number
    name?: string
    name_cn?: string
    date?: string | null
    platform?: string
    images?: Record<string, string>
    rating?: { score?: number }
    collection?: { wish?: number; collect?: number; doing?: number }
    stat?: { collects?: number }
}

/** 把 Bangumi 的返回映射成 BoardItem —— 字段名在实测中确认过 */
function toBoardItem(raw: RawBgmItem, isCharacter: boolean): BoardItem {
    const images = raw.images || {}
    const rating = raw.rating || {}
    const collection = raw.collection || {}
    const stat = raw.stat || {}
    return {
        uid: `${isCharacter ? 'c' : 's'}:${raw.id}`,
        id: raw.id,
        // 作品优先用中文名，角色用原名
        name: (isCharacter ? raw.name : raw.name_cn || raw.name) || raw.name || `#${raw.id}`,
        // 用 large 档位当源：grid 只有 75×75 且是方的，显示时必然糊
        image: images.large || images.medium || images.grid || images.common || '',
        score: typeof rating.score === 'number' && rating.score > 0 ? rating.score : undefined,
        date: raw.date || undefined,
        platform: raw.platform || undefined,
        collects: isCharacter
            ? typeof stat.collects === 'number'
                ? stat.collects
                : undefined
            : (collection.wish || 0) + (collection.collect || 0) + (collection.doing || 0),
    }
}

/**
 * 只有这些条件需要重新联网。
 * 平台过滤和角色排序是纯客户端的（见 results computed），故意不进来。
 */
function serverQueryKey(): string {
    const q = KIND_QUERY[kind.value]
    return JSON.stringify([
        q.searchMode,
        // types 必须进 key！各 tab 的服务端 filter 不一样（动画 [2]、游戏 [4]、全部 [1,2,3,4]…），
        // 漏掉它会让「动画 ↔ 漫画」命中同一份缓存，直接显示错的结果。
        q.types.join(','),
        keyword.value.trim(),
        q.searchMode === 'subject' ? sort.value : '',
        yearKey.value,
        rankedOnly.value,
    ])
}

/** 真正联网取一页，成功后写进缓存 */
async function fetchPage(cacheKey: string, offset: number): Promise<SearchPage> {
    const q = KIND_QUERY[kind.value]
    const isChar = q.searchMode === 'character'

    const filter: Record<string, unknown> = { type: q.types }
    const yearRange = YEAR_FILTERS.find((y) => y.key === yearKey.value)?.range
    if (yearRange && !isChar) filter.air_date = yearRange
    // rank 过滤只对 subject 有效（已实测：rank=[">0","<=500"] 生效）
    if (rankedOnly.value && !isChar) filter.rank = ['>0', '<=500']

    const body: Record<string, unknown> = {
        keyword: keyword.value.trim(),
        filter,
        offset,
        limit: PAGE_SIZE,
        searchMode: q.searchMode,
    }
    // 服务端 sort 只对 subject 生效；角色靠客户端按收藏数排
    if (!isChar && sort.value !== 'match' && sort.value !== 'collects') body.sort = sort.value

    const res = await fetch(SEARCH_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = (await res.json()) as { data?: RawBgmItem[]; total?: number }
    // 客户端过滤/排序都放在 results computed 里，这里只存原始结果
    const items = (data.data || []).map((raw) => toBoardItem(raw, isChar)).filter((i) => i.image)
    // total 缺失时用「offset + 本页条数」兜底 → hasMore 会自然变 false，不会无限请求
    const total = typeof data.total === 'number' ? data.total : offset + items.length
    const page: SearchPage = { items, total }
    searchCache.set(cacheKey, page)
    return page
}

/** 网络不可用时的本地回落，保证原型永远可测 */
function fallbackResults(): BoardItem[] {
    const kw = keyword.value.trim()
    return PROTO_POOL.filter((p) => !kw || p.name.includes(kw)).map((p) => ({
        uid: `c:${p.id}`,
        id: p.id,
        name: p.name,
        image: p.image,
    }))
}

/**
 * 把一页合并进结果。
 *
 * 跨页按 uid 去重 —— 上游分页确实会给出重复项（改过排序/筛选之后更容易出现）。
 */
function applyPage(page: SearchPage, offset: number, isReset: boolean) {
    if (isReset) {
        rawResults.value = page.items
        // 回到顶部：换了条件却还停在半中间最让人迷失
        if (scrollEl.value) scrollEl.value.scrollTop = 0
    } else {
        const seen = new Set(rawResults.value.map((i) => i.uid))
        rawResults.value = [...rawResults.value, ...page.items.filter((i) => !seen.has(i.uid))]
    }
    // 用「已消费的原始条数」推进 offset，而不是去重后的长度
    nextOffset.value = isReset ? page.items.length : offset + page.items.length
    totalCount.value = page.total
}

/**
 * 取一页。offset=0 表示重新开始（筛选/关键词变了），否则是接着往下加载。
 */
async function loadPage(offset: number, opts: { force?: boolean } = {}) {
    const baseKey = serverQueryKey()
    const cacheKey = `${baseKey}|${offset}`
    const isReset = offset === 0
    const seq = ++requestSeq

    // ---- 缓存命中：立刻出结果，绝不转圈 ----
    const hit = opts.force ? null : searchCache.get(cacheKey)
    if (hit) {
        cacheHits.value++
        applyPage(hit.value, offset, isReset)
        // 旧了就在后台悄悄换新，界面仍然是「秒开」
        if (!hit.fresh) void revalidatePage(cacheKey, baseKey, offset)
        return
    }

    if (isReset) {
        loading.value = true
        searchError.value = ''
        usedFallback.value = false
    } else {
        loadingMore.value = true
        loadMoreError.value = ''
    }

    try {
        const page = await fetchPage(cacheKey, offset)
        if (seq !== requestSeq) return
        applyPage(page, offset, isReset)
    } catch (e) {
        if (seq !== requestSeq) return
        if (isReset) {
            // 网络不可用时回落，保证原型永远可测
            usedFallback.value = true
            searchError.value = String(e)
            const items = fallbackResults()
            applyPage({ items, total: items.length }, offset, true)
        } else {
            // 加载更多失败**不能**破坏已经看到的结果，只在底部提示并可重试
            loadMoreError.value = String(e)
        }
    } finally {
        if (seq === requestSeq) {
            loading.value = false
            loadingMore.value = false
        }
    }
}

async function runSearch(opts: { force?: boolean } = {}) {
    await loadPage(0, opts)
}

/** 滚到底部附近自动加载下一页 */
async function loadMore() {
    if (loading.value || loadingMore.value || !hasMore.value) return
    await loadPage(nextOffset.value)
}

/**
 * 后台换新一页（stale-while-revalidate 里的 revalidate）。
 *
 * 三条约束：不转圈、不清空、失败静默。
 * 只在用户还停在这个查询上时才覆盖界面，否则会把用户已经切过去的那批结果冲掉。
 */
async function revalidatePage(cacheKey: string, baseKey: string, offset: number) {
    if (revalidating.value) return
    revalidating.value = true
    try {
        const fresh = await fetchPage(cacheKey, offset)
        if (serverQueryKey() === baseKey) applyPage(fresh, offset, offset === 0)
    } catch {
        /* 后台失败静默：界面上的旧数据继续用 */
    } finally {
        revalidating.value = false
    }
}

/**
 * 关键词即时搜（去抖 350ms）。
 *
 * 原来改关键词必须按「搜索」才生效，而改筛选是立即生效 ——
 * 同一区域里两种交互模式混着，用起来最恼人。现在统一成即时。
 */
watch(
    keyword,
    debounce(() => {
        void runSearch()
    }, 350),
)

function toggleSelect(it: BoardItem) {
    const i = selectedItems.value.findIndex((s) => s.uid === it.uid)
    if (i >= 0) selectedItems.value.splice(i, 1)
    else selectedItems.value.push(it)
}

/**
 * 添加：把**选中的物品本体**追加进目标层。
 *
 * 两条规则：
 *  1. 不再回 results 里反查 —— 之前是 `results.value.find(id)`，
 *     只要选中后重新搜过一次，results 被整批替换，反查就落空、
 *     物品被静默丢弃，而底部仍显示「已选 N」。现在选择本身就是完整数据。
 *  2. **一个物品只占一层**：如果它已经在别的层里，就**移过来**而不是复制一份。
 *     之前允许同一个作品同时出现在「夯」和「顶级」—— 对排行来说这是没有意义的，
 *     而且真到导出时会变成两格重复的图。
 */
function commitToTier() {
    const tier = dialogTier.value
    if (!tier || !selectedItems.value.length) return
    let added = 0
    let moved = 0
    let skipped = 0
    pushHistory()
    for (const item of selectedItems.value) {
        const from = tiers.value.find((t) => t.items.some((i) => i.uid === item.uid))
        if (from && from.key === tier.key) {
            skipped++
            continue
        }
        if (from) {
            from.items = from.items.filter((i) => i.uid !== item.uid)
            moved++
        } else {
            added++
        }
        tier.items.push({ ...item })
    }
    // 加完就清空选择：这批已经落层了，不该在下次打开时还勾着
    selectedItems.value = []
    flashTier.value = tier.key
    window.setTimeout(() => (flashTier.value = null), 300)
    if (navigator.vibrate) navigator.vibrate(10)
    closeDialog()
    // 结果说清楚，别让用户自己猜「点了 5 个怎么只多了 3 个」
    const parts: string[] = []
    if (added) parts.push(`新增 ${added} 个`)
    if (moved) parts.push(`移到本层 ${moved} 个`)
    if (skipped) parts.push(`已在「${tier.name}」跳过 ${skipped} 个`)
    showToast(`「${tier.name}」：${parts.join(' · ') || '没有变化'}`)
}

onMounted(() => {
    // 打开页面先把第一层的第一屏铺出来，便于直接体验
    void runSearch()
})

// ---------------------------------------------------------------- 导出

const DEFAULT_TITLE = '我的夯拉榜'
const boardTitle = ref(prefs?.title || DEFAULT_TITLE)
const boardAuthor = ref(prefs?.author ?? '')
const showItemNames = ref(prefs?.showNames ?? true)
const showQrCode = ref(prefs?.showQr ?? true)
const showExportOpts = ref(false)
const exporting = ref(false)
const exportedUrl = ref('')

/** 折叠状态下的设置摘要：不展开也知道会导出成什么样 */
const exportSummary = computed(() =>
    [
        boardAuthor.value.trim() || '未填排表人',
        showItemNames.value ? '显示名字' : '不显示名字',
        showQrCode.value ? '有二维码' : '无二维码',
    ].join(' · '),
)

async function exportBoard() {
    if (exporting.value) return
    exporting.value = true
    try {
        exportedUrl.value = await drawHanglaBoard({
            tiers: tiers.value.map((t) => ({ name: t.name, color: t.color, items: t.items })),
            title: boardTitle.value.trim() || DEFAULT_TITLE,
            author: boardAuthor.value,
            showNames: showItemNames.value,
            showQr: showQrCode.value,
            // 原型阶段还没有短链，二维码先指向 /hangla；
            // 正式版应指向该榜的短链（/h/:id），因为微信/QQ 里链接可能被拦、图片能过。
            qrUrl: `${window.location.origin}/hangla`,
        })
    } catch (e) {
        console.error('[hangla] 导出失败', e)
        showToast(`导出失败：${String(e)}`, 4000)
    } finally {
        exporting.value = false
    }
}

// ---------------------------------------------------------------- 记忆：写回偏好

const persistPrefs = debounce(
    () =>
        saveStored(STORE_KEYS.prefs, {
            title: boardTitle.value,
            author: boardAuthor.value,
            showNames: showItemNames.value,
            showQr: showQrCode.value,
            headerMode: headerMode.value,
            kind: kind.value,
            keyword: keyword.value,
            sort: sort.value,
            yearKey: yearKey.value,
        }),
    200,
)
watch(
    [boardTitle, boardAuthor, showItemNames, showQrCode, headerMode, kind, keyword, sort, yearKey],
    persistPrefs,
)

/** 真的清掉全部记忆：调试和「我不想它记得」时有用 */
function forgetEverything() {
    removeStored(STORE_KEYS.board)
    removeStored(STORE_KEYS.prefs)
    searchCache.clear()
    undoStack.value = []
    redoStack.value = []
    tiers.value = buildTiers()
}

// ---------------------------------------------------------------- 状态面板

const stateSummary = computed(() => ({
    tiers: tiers.value.map((t) => `${t.name}[${t.items.length}]`).join(' '),
    total: tiers.value.reduce((s, t) => s + t.items.length, 0),
    history: `可撤销 ${undoStack.value.length} / 可重做 ${redoStack.value.length}`,
    search: `${kind.value} kw="${keyword.value}" sort=${sort.value} year=${yearKey.value} → ${results.value.length} 条${usedFallback.value ? ' (离线回落)' : ''}`,
    cache: `已记住 ${searchCache.size} 条查询 · 内存命中 ${cacheHits.value} 次${revalidating.value ? ' · 后台换新中' : ''}`,
}))
</script>

<template>
  <div class="h-[100dvh] flex flex-col bg-gray-50 text-gray-900 overflow-hidden select-none">

    <!-- ===== PART 1 · 品牌主视图 ===== -->
    <header class="shrink-0 bg-white border-b border-gray-100 px-2 hg-shell" data-block="header" :class="headerMode === 'full' ? 'pt-5 pb-3' : 'py-2'">
      <div v-if="headerMode === 'full'" class="flex flex-col items-center gap-2">
        <img src="/logo.png" alt="我推的格子" class="w-14 h-14 object-contain" />
        <h1 class="font-bold tracking-widest text-2xl" style="font-family: 'Noto Serif SC', serif;">
          【我推<span class="text-primary">的</span>格子】
        </h1>
        <div class="bg-primary rounded-full w-full max-w-xs h-[3px]" />
        <p class="text-[11px] text-gray-400 tracking-wider">从夯到拉的排序头脑战</p>
      </div>
      <div v-else class="flex items-center gap-2">
        <img src="/logo.png" alt="我推的格子" class="w-7 h-7 object-contain" />
        <div class="min-w-0">
          <div class="font-bold tracking-widest text-sm leading-tight" style="font-family: 'Noto Serif SC', serif;">
            【我推<span class="text-primary">的</span>格子】
          </div>
          <div class="text-[10px] text-gray-400 tracking-wide leading-tight truncate">从夯到拉的排序头脑战</div>
        </div>
      </div>
    </header>

    <!-- ===== PART 2 · 预览区 = 操作区（层级行） ===== -->
    <main class="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-2 hg-shell" data-block="preview" style="overscroll-behavior: none;">
      <!--
        `shrink-0`：层级行的高度由内容决定（色板 20 + 间距 4 + 三件套 40 = 64 内容高，
        加上下 1px 边框 = 66），`min-height: 64px` 只是下限。原来的行是默认的
        `flex-shrink: 1`，当预览区装不下（8 层以上、或展开导出设置 + 看状态）时，
        flex 会先把每一行从 66 压到 64 —— 内容盒 64 → 62，物品区的 8px 上下内边距
        被压成 6/6 而 overflow-hidden 再吃掉 1px，编辑态里 24×20 的色板被压成 24×18
        （三件套因 min-height:40 顶住不缩）。行高因此随「装不装得下」在 64/66 之间跳。
        行该多高由内容说了算，装不下就让预览区滚 —— 和正常态一模一样。 -->
      <div
        v-for="(tier, ti) in tiers"
        :key="tier.key"
        class="shrink-0 flex rounded-lg overflow-hidden border border-gray-200 bg-white"
        :class="flashTier === tier.key ? 'ring-4 ring-primary/40 shadow-lg' : ''"
        style="min-height: 64px;"
      >
        <!-- 层级色块 + 名称 -->
        <div class="w-[76px] shrink-0 flex flex-col items-center justify-center text-white px-1" :style="{ backgroundColor: tier.color }">
          <input
            v-if="editMode"
            :value="tier.name"
            class="w-full min-h-10 bg-white/25 rounded text-center text-xs font-bold outline-none focus:ring-2 focus:ring-white/70"
            @change="renameTier(tier, ($event.target as HTMLInputElement).value)"
          />
          <!-- 层名是用户数据，长度没有上限，必须给它一个上界，否则它会自己改写这一行的几何：
               `max-w-full` 把宽度钉在色块内容盒（68px）以内、但**不撑满** —— 原来没有宽度约束，
               一个不含空格的长名字（Supercalifragilistic）会把名字盒撑到 156px，左边溢出 39.91px
               被行的 `overflow-hidden` 切掉（开头几个字母直接看不见），右边溢出 39.91px 压到
               物品区的虚线 ＋ 上（实测名字右沿 124.91 > 色块右沿 85）；用 `max-w-full` 而不是
               `w-full`，是为了让短名字的盒子仍是 fit-content —— 默认那五个层名逐像素零变化；
               `break-all` 让无空格的名字能在 68px 里折行（中文本来就折，英文/拼音原来不折）；
               `line-clamp-2` 把行数钉死在 2 行 —— 3 行名字曾把行高从 66 撑到 73.5、色块上下
               留白从 13.75/13.75 压到 0/0，4 行撑到 91，且这份坏布局跟着 localStorage 持久化。
               两行上限与结果卡名字同一个决定（`line-clamp-2`，卡上从第 21 轮起就有这个 class），
               2 行名字实测仍在 66 的行高里（色块留白 5/5），1 行名字逐像素未变。 -->
          <span v-else class="max-w-full text-sm font-black tracking-wide text-center leading-tight line-clamp-2 break-all">{{ tier.name }}</span>
          <span class="text-[10px] opacity-90 mt-1">{{ tier.items.length }}</span>
        </div>

        <!-- 已有的物品 + 末尾的「虚线 + 空位」 -->
        <VueDraggable
          v-model="tier.items"
          :group="{ name: 'hangla', pull: true, put: true }"
          :animation="150"
          :delay="250"
          :delay-on-touch-only="true"
          :force-fallback="true"
          :fallback-on-body="true"
          class="flex-1 min-w-0 flex items-center gap-1 px-2 py-2 overflow-x-auto overflow-y-hidden"
          style="overscroll-behavior: contain; min-height: 48px;"
          data-role="tier-items"
          @start="onDragStart"
        >
          <div
            v-for="it in tier.items"
            :key="it.uid"
            class="shrink-0 relative group cursor-grab active:cursor-grabbing"
          >
            <img
              :src="imgSrc(it.image, 200)"
              class="w-12 h-12 rounded object-cover object-top border border-gray-200 group-hover:border-gray-400 pointer-events-none"
              :title="it.name"
              loading="lazy"
              draggable="false"
            />
            <button
              v-if="editMode"
              class="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-red-500 text-white text-[9px] leading-none flex items-center justify-center hg-ctl hover:bg-red-600"
              aria-label="移除物品"
              @click.stop="removeItem(tier, it.uid)"
            >✕</button>
          </div>

          <!-- ★ 主操作入口：虚线加号。
               它是列表最后一项（跟着列表滚）：长层级里要滑到 item 区末尾才出现 ——
               item 区 296px / 满行 792px，滑到末尾时它整体可见（tests 里有位置断言）。
               刻意没做成 sticky：390 下 item 区在编辑模式只剩 164px，
               钉在右边会长期盖住一个 48px 的物品位。 -->
          <button
            class="shrink-0 w-12 h-12 rounded border-2 border-dashed flex flex-col items-center justify-center hg-ctl"
            :class="editMode ? 'border-gray-200 text-gray-300 hover:border-gray-300 hover:text-gray-400' : 'border-gray-400 text-gray-500 hover:border-primary hover:text-primary active:bg-pink-50 active:border-primary active:text-primary'"
            aria-label="添加"
            @click.stop="openDialog(tier.key)"
          >
            <span class="text-lg leading-none font-bold">＋</span>
          </button>
        </VueDraggable>

        <!-- 编辑控件 -->
        <!--
          这一列的四个控件都带 `focus:ring-inset`：聚焦环画在**控件内侧**，不是外侧。

          为什么：列的内容高正好是 20（色板）+ 4（间距）+ 40（三件套）= 64，也就是整行的内容盒
          高度 —— 色板贴着行的内容顶、三件套贴着内容底，一点余量都没有；而聚焦环是 2px、画在
          border box **外侧**，于是被行的 `overflow-hidden` 按边切掉：色板的环上沿整条看不见，
          ▲▼✕ 的环下沿整条看不见（390×844 headless chrome 逐像素数：色板外上 0 / 外下 576 /
          外左 448 / 外右 448 个粉像素，✕ 外上 1088 / 外下 0 / 外左 1087 / 外右 1087）。
          环改画在内侧后四边都在控件自己的盒子里，裁不到；宽度 2px、颜色 primary/50、圆角、
          尺寸、行高、间距**一个都没变** —— 这是唯一不改几何的修法（把行撑高会动布局，
          那属于另一个决定）。

          `pr-2`（8px）与物品区的 `px-2`（8px）对称：✕ 距控制列右边缘、＋ 距物品区左边缘
          都是 8px（原来是 `pr-1`，左侧 8 / 右侧 4，同一行两条边差一档）。代价是控制列
          132 → 136、物品区 164 → 160 —— 一行少看到的是一条 48px 物品位的 4px。
        -->
        <div v-if="editMode" class="shrink-0 flex flex-col items-center justify-center gap-1 pr-2" data-role="tier-editor">
          <input
            type="color"
            :value="tier.color"
            class="w-6 h-5 p-0 border-0 bg-transparent hg-ctl focus:ring-inset"
            aria-label="层级颜色"
            @input="recolorTier(tier, ($event.target as HTMLInputElement).value)"
          />
          <div class="flex items-center gap-1">
            <!-- 三件套 16×16 → 40×40：390 下手指够不着 16px 的键；40 是这个 64px 行里
                 一行放三个的上限（色板 20 + 间距 4 + 40 = 64，正好等于行内容高）。 -->
            <button class="w-10 h-10 flex items-center justify-center text-[10px] leading-none bg-gray-100 rounded hg-ctl focus:ring-inset hover:bg-gray-200" :disabled="ti === 0" aria-label="上移层级" @click="moveTier(ti, -1)">▲</button>
            <button class="w-10 h-10 flex items-center justify-center text-[10px] leading-none bg-gray-100 rounded hg-ctl focus:ring-inset hover:bg-gray-200" :disabled="ti === tiers.length - 1" aria-label="下移层级" @click="moveTier(ti, 1)">▼</button>
            <button class="w-10 h-10 flex items-center justify-center text-[10px] leading-none bg-red-50 text-red-500 rounded hg-ctl focus:ring-inset hover:bg-red-100" aria-label="删除层级" @click="removeTier(tier)">✕</button>
          </div>
        </div>
      </div>

      <button v-if="editMode" class="text-xs font-bold text-gray-500 border border-dashed border-gray-300 rounded-lg py-2 min-h-10 hg-ctl hover:border-gray-400 hover:text-gray-600 hover:bg-gray-50" @click="addTier">
        ＋ 加一层
      </button>

      <div v-if="showState" class="p-2 rounded-lg bg-gray-900 text-gray-100 text-[10px] font-mono leading-relaxed">
        <div>tiers: {{ stateSummary.tiers }}</div>
        <div>total: {{ stateSummary.total }} &nbsp; {{ stateSummary.history }}</div>
        <div>search: {{ stateSummary.search }}</div>
        <div>cache: {{ stateSummary.cache }}</div>
        <button class="mt-1 px-2 py-1 min-h-10 rounded bg-gray-700 text-gray-100 hg-ctl hover:bg-gray-600" @click="forgetEverything">
          忘掉全部（不可撤销）
        </button>
      </div>
    </main>

    <!-- ===== PART 3 · 按钮区（导出是第一大按钮，PRD §3） ===== -->
    <!-- `relative` 是给底部轻提示当锚点的：提示条挂在 `bottom-full` 上，跟着这条按钮区走 ——
         它原来是 `fixed bottom-32`（距视口底 128px），而这条按钮区在 390 屏上是 157~319px 高，
         于是提示条落在按钮区**内部**，把「导出图片」这个主按钮的上半截盖住（实测 44px 盖住 20px）。 -->
    <div class="relative shrink-0 bg-white border-t border-gray-200 px-2 pt-2 pb-2 flex flex-col gap-2 hg-shell" data-block="actions">
      <!-- 导出设置：折叠时只占一行，并直接把当前的导出效果写在摘要里 -->
      <button
        class="w-full flex items-center gap-2 px-2 py-2 min-h-10 rounded-lg bg-gray-50 border border-gray-200 text-left hg-ctl hover:border-gray-300"
        @click="showExportOpts = !showExportOpts"
      >
        <span class="i-carbon-settings text-gray-500 shrink-0" />
        <span class="text-[11px] text-gray-600 truncate flex-1">
          {{ boardTitle || DEFAULT_TITLE }}<span class="text-gray-400"> · {{ exportSummary }}</span>
        </span>
        <span
          class="shrink-0 text-gray-400"
          :class="showExportOpts ? 'i-carbon-chevron-up' : 'i-carbon-chevron-down'"
        />
      </button>

      <div v-if="showExportOpts" class="flex flex-col gap-2 p-2 rounded-lg bg-gray-50 border border-gray-200">
        <input
          v-model="boardTitle"
          class="w-full px-3 py-2 min-h-10 rounded-md border border-gray-300 bg-white text-xs text-black outline-none focus:border-primary focus:ring-2 focus:ring-primary/50 transition-colors"
          placeholder="榜单标题"
          type="text"
        />
        <input
          v-model="boardAuthor"
          class="w-full px-3 py-2 min-h-10 rounded-md border border-gray-300 bg-white text-xs text-black outline-none focus:border-primary focus:ring-2 focus:ring-primary/50 transition-colors"
          placeholder="排表人"
          type="text"
        />
        <div class="flex items-center gap-2">
          <button
            class="flex-1 flex items-center justify-center gap-1 text-xs px-3 py-2 min-h-10 rounded-md border bg-white hg-ctl"
            :class="showItemNames ? 'border-primary text-primary hover:bg-primary-light' : 'border-gray-300 text-gray-500 hover:bg-gray-50 hover:text-gray-600'"
            @click="showItemNames = !showItemNames"
          >
            <span :class="showItemNames ? 'i-carbon-checkbox-checked' : 'i-carbon-checkbox'" />
            显示名字
          </button>
          <button
            class="flex-1 flex items-center justify-center gap-1 text-xs px-3 py-2 min-h-10 rounded-md border bg-white hg-ctl"
            :class="showQrCode ? 'border-primary text-primary hover:bg-primary-light' : 'border-gray-300 text-gray-500 hover:bg-gray-50 hover:text-gray-600'"
            @click="showQrCode = !showQrCode"
          >
            <span :class="showQrCode ? 'i-carbon-checkbox-checked' : 'i-carbon-checkbox'" />
            二维码
          </button>
        </div>
      </div>

      <button class="btn-primary w-full py-3 min-h-10 text-sm" :disabled="exporting" @click="exportBoard">
        <span :class="exporting ? 'i-carbon-circle-dash animate-spin' : 'i-carbon-download'" />
        {{ exporting ? '正在合成图片…' : '导出图片' }}
      </button>
      <div class="flex items-center gap-2">
        <button class="btn-outline-gray text-xs px-2 py-2 min-h-10" :class="editMode ? 'ring-2 ring-primary' : ''" @click="editMode = !editMode">层级编辑</button>
        <button class="btn-outline-gray text-xs px-2 py-2 min-h-10" :disabled="!undoStack.length" @click="undo">撤销{{ undoStack.length ? ` ${undoStack.length}` : '' }}</button>
        <button class="btn-outline-gray text-xs px-2 py-2 min-h-10" :disabled="!redoStack.length" @click="redo">重做{{ redoStack.length ? ` ${redoStack.length}` : '' }}</button>
        <button class="btn-outline-gray text-xs px-2 py-2 min-h-10" @click="resetAll">重置</button>
        <button class="btn-outline-gray text-xs px-2 py-2 min-h-10 ml-auto" @click="showState = !showState">{{ showState ? '藏状态' : '看状态' }}</button>
      </div>

      <!-- ===== 轻提示（非阻塞） =====
           挂在按钮区上而不是视口上：`bottom-full + mb-2` 永远落在按钮区上方 8px，
           按钮区因「导出设置」展开而长高时提示条自己跟着上移，不需要再维护一个魔数。

           z 层：`z-40` —— 页面层的顶，**模态层之下**。提示条原来写的是 `z-[70]`，比挑错器弹框
           （`z-50`）和导出结果浮层（`z-[60]`）都高，于是「重置」后 6 秒里打开挑错器，那条
           「已重置 撤销」会浮在搜索结果网格上（实测 108×56 的浮层压住第二行卡片的名字区），
           而且它的「撤销」按钮带 `pointer-events-auto` —— 手指本来要点卡片，命中的却是撤销，
           在挑错器里静默地把上一个动作撤了（390×844 headless chrome 实测：该点 elementFromPoint
           返回的是 BUTTON|撤销，把提示条临时隐藏后同一点是 IMG|卡片封面）。 -->
      <div
        v-if="toast"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-role="toast"
        class="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-40 px-3 py-2 rounded-lg bg-gray-900/90 text-white text-xs shadow-lg pointer-events-none max-w-[86vw] flex items-center gap-2"
      >
        <span class="text-center">{{ toast }}</span>
        <button
          v-if="toastAction"
          class="pointer-events-auto shrink-0 inline-flex items-center justify-center px-2 min-h-10 font-bold text-primary underline rounded hg-ctl hover:text-primary-hover"
          @click="runToastAction"
        >{{ toastAction.label }}</button>
      </div>
    </div>

    <!-- ===== PART 4 · 原型提示条 ===== -->
    <!-- 引导只出现一次：`hintSeen` 标记写进 localStorage（STORE_KEYS.firstRunHint）后永不再现。
         横条本身留着 —— 右边的「头部:完整/紧凑」是原型开关，不是引导，关掉引导不该顺带关掉它。 -->
    <div class="shrink-0 bg-gray-900 px-2 py-1 hg-shell" data-block="tipbar">
      <div class="flex items-center gap-2">
        <template v-if="!hintSeen">
          <p class="text-[10px] text-gray-300 leading-tight flex-1">
            点任意层里的 <span class="text-primary font-bold">虚线 ＋</span> → 弹框搜索/筛选/排序 → 多选 → 「添加」
          </p>
          <button class="shrink-0 w-10 h-10 flex items-center justify-center text-gray-300 text-base leading-none rounded hg-ctl hover:text-white" aria-label="关闭提示" @click="dismissHint">×</button>
        </template>
        <button class="ml-auto text-[10px] font-bold rounded px-2 py-1 min-h-10 flex items-center justify-center bg-white/10 text-gray-300 shrink-0 hg-ctl hover:bg-white/20 hover:text-white" @click="headerMode = headerMode === 'full' ? 'compact' : 'full'">
          头部:{{ headerMode === 'full' ? '完整' : '紧凑' }}
        </button>
      </div>
    </div>

    <!-- ===== 导出结果 ===== -->
    <Teleport to="body">
      <div v-if="exportedUrl" class="fixed inset-0 z-[60] bg-black/85 flex flex-col" @click="exportedUrl = ''">
        <div class="flex-1 min-h-0 overflow-auto p-3 flex items-start justify-center hg-shell" @click.stop>
          <img :src="exportedUrl" class="max-w-full h-auto rounded shadow-2xl bg-white" />
        </div>
        <div class="shrink-0 bg-black/90 px-3 py-3 flex items-center gap-2 hg-shell" @click.stop>
          <a :href="exportedUrl" download="hangla.png" class="btn-primary px-3 py-2 min-h-10 text-xs ml-auto">下载</a>
          <button class="text-gray-300 text-xs px-2 py-2 min-h-10 rounded hg-ctl hover:text-white" @click="exportedUrl = ''">关闭</button>
        </div>
      </div>
    </Teleport>

    <!-- ===== 弹框：搜索 / 筛选 / 排序 → 添加 ===== -->
    <Teleport to="body">
      <div
        v-if="dialogOpen"
        class="fixed left-0 top-0 z-50 w-full flex flex-col bg-gray-50"
        style="height: 100vh; height: 100dvh"
      >
        <!-- 顶栏 -->
        <!-- 上下都留 8：弹框内其余五个区块都是 py-2（8 + 1px 分隔线 + 8 = 16-17 的块间距），
             顶栏原来只有 pt-2，标题行与目标层胶囊之间就只剩 8px，是全弹框唯一一条半档的缝。

             还要有那条 1px 分隔线：弹框里每一条「白 → 白」的块缝都有 `border-gray-100`
             （目标层 / 类型 tab / 搜索 / 常驻条 / 底栏），只有顶栏下面是裸的 —— 标题行
             于是跟目标层漂在一起，缝也比别处矮 1px（16 vs 17，实测）。 -->
        <div class="shrink-0 bg-white px-2 py-2 flex items-center gap-2 border-b border-gray-100 hg-shell" data-block="picker-head">
          <span class="text-sm font-black">加进榜里</span>
          <button class="ml-auto w-10 h-10 flex items-center justify-center text-gray-400 text-xl leading-none rounded hg-ctl hover:text-gray-600" aria-label="关闭" @click="closeDialog">×</button>
        </div>

        <!--
          目标层：可以直接在这里切换。
          之前要换层必须关掉弹框 → 点另一层的虚线＋ → 再搜一遍，
          同一个词要搜两次才能放进两层 —— 这是「操作逻辑不对」最直观的地方。
        -->
        <div class="shrink-0 bg-white px-2 py-2 flex items-center gap-2 overflow-x-auto border-b border-gray-100 hg-shell" data-block="picker-targets">
          <span class="text-[10px] text-gray-400 shrink-0">加到</span>
          <button
            v-for="t in tiers"
            :key="t.key"
            class="shrink-0 min-w-10 text-[11px] font-bold rounded-full px-3 py-1 min-h-10 border hg-ctl"
            :class="dialogTierKey === t.key ? 'text-white border-transparent hover:opacity-90' : 'text-gray-600 border-gray-200 bg-gray-50 hover:border-gray-300 hover:bg-white'"
            :style="dialogTierKey === t.key ? { backgroundColor: t.color } : undefined"
            @click="dialogTierKey = t.key"
          >{{ t.name }}</button>
        </div>

        <!-- 类型 tab -->
        <div class="shrink-0 bg-white px-2 py-2 flex gap-2 overflow-x-auto border-b border-gray-100 hg-shell">
          <button
            v-for="t in KIND_TABS"
            :key="t.key"
            class="shrink-0 text-xs font-bold rounded-full px-3 py-2 min-h-10 hg-ctl"
            :class="kind === t.key ? 'hg-chip-on' : 'hg-chip-off'"
            @click="setKind(t.key)"
          >{{ t.label }}</button>
        </div>

        <!-- 搜索 + 筛选入口（筛选条件收进面板，结果区不再被压掉一半） -->
        <!--
          搜索框的纵向内边距从 `py-2` 收到 `py-1`：`input-std` 不声明字号，浏览器默认 16px →
          行高 24，加 8+8 内边距 + 2px 边框 = 42，比紧邻的筛选行（`min-h-10` = 40）高 2px ——
          弹框里唯一一对同宽同行的控件对不齐。字号不动（改字号要么越过「不动字号阶梯」的边界，
          要么与 `src/style.css` 里把表单控件顶回 16px 防 iOS 放大那条媒体查询打架）。
          现在 4+24+4+2 = 34 已低于 `min-h-10`，高度由 `min-h-10` 的 40 决定，文字在 40 里居中。
        -->
        <div class="shrink-0 bg-white px-2 py-2 flex flex-col gap-2 border-b border-gray-100 hg-shell" data-block="picker-search">
          <div class="flex gap-2">
            <input
              v-model="keyword"
              class="input-std flex-1 py-1 min-h-10 focus:ring-2 focus:ring-primary/50"
              :placeholder="isSubject ? '搜作品名' : '搜角色名'"
              @keyup.enter="runSearch({ force: true })"
            />
            <button class="btn-primary text-xs px-3 min-h-10" @click="runSearch({ force: true })">搜索</button>
          </div>

          <div class="flex items-center gap-2 min-w-0">
            <button
              class="shrink-0 flex items-center gap-1 text-[11px] font-bold rounded px-3 py-1 min-h-10 border hg-ctl"
              :class="activeFilterCount ? 'border-primary text-primary bg-white hover:bg-primary-light' : 'border-gray-200 text-gray-600 bg-gray-50 hover:border-gray-300 hover:bg-white'"
              @click="filterSheetOpen = true"
            ><span class="i-carbon-filter" /><span>筛选<span v-if="activeFilterCount">（{{ activeFilterCount }}）</span></span></button>
            <span class="text-[11px] text-gray-400 truncate">{{ activeFilterSummary }}</span>
            <button
              v-if="activeFilterCount"
              class="ml-auto shrink-0 inline-flex items-center justify-center px-3 min-h-10 text-[11px] text-gray-400 underline rounded hg-ctl hover:text-gray-600"
              @click="clearFilters"
            >清空</button>
          </div>
        </div>

        <!-- 结果网格（多选） -->
        <!--
          取数走 /api/search。注：limit/offset 原先在服务端被完全忽略（恒 10 条、恒第 0 页），
          已在分支 fix/search-pagination 修好并在预览验证通过；
          在它合入生产之前，本地这里仍只会显示 10 条。
          picker 目前只取第一页，翻页留给正式实现。
        -->
        <div
          ref="scrollEl"
          class="flex-1 min-h-0 overflow-y-auto p-2 hg-shell"
          data-block="picker-results"
          style="-webkit-overflow-scrolling: touch; overscroll-behavior: contain"
          @scroll.passive="onResultsScroll"
        >
          <!-- 计数行与下方卡片之间留 8（原来是 4，`pb-1`）：
               它上方是容器给的 8，下方只给 4 就成了全页唯一一处半档内边距；
               更实在的代价是选中卡片的 2px 选中环画在边框盒**外**，4px 的缝里塞掉 2px，
               环的上沿正好压在这行文字的留白里（实测 300 的行盒底 / 302 的环顶）。 -->
          <div v-if="!loading && rawResults.length" class="text-[10px] text-gray-400 pb-2">
            已加载 {{ rawResults.length }} 条<span v-if="totalCount"> / 共 {{ totalCount }} 条</span>
            <span v-if="rawResults.length !== results.length" class="text-gray-300">
              （筛选后显示 {{ results.length }} 条）
            </span>
          </div>
          <div v-if="loading" class="text-center py-10 text-sm text-gray-400">搜索中…</div>
          <div v-else-if="!results.length" class="text-center py-10 text-sm text-gray-400" data-block="picker-empty">
            <div>没搜到</div>
            <!-- 筛选把结果滤空时，直接给出路，而不是只告诉用户「没搜到」 -->
            <button v-if="activeFilterCount" class="mt-2 inline-flex items-center justify-center px-3 min-h-10 text-primary text-xs underline rounded hg-ctl hover:text-primary-hover" @click="clearFilters">
              清空筛选
            </button>
          </div>
          <div v-else class="grid grid-cols-3 xl:grid-cols-5 gap-2">
            <button
              v-for="it in results"
              :key="it.uid"
              class="flex flex-col relative rounded-lg overflow-hidden bg-white border text-left hg-ctl hover:border-gray-300"
              :class="isSelected(it) ? 'border-primary ring-2 ring-primary' : 'border-gray-200'"
              @click="toggleSelect(it)"
            >
              <img :src="imgSrc(it.image, 400)" class="w-full aspect-[2/3] object-cover object-top bg-gray-100" loading="lazy" />
              <!-- 卡片是 `flex flex-col`（顶对齐）而不是默认的 button：Chrome 默认把 button 的内容块
                   **垂直居中**，同一行里只要有一张卡少了元信息行（说明区短 15.2px），它就被居中
                   往下推 7.6px —— 实测三列封面顶 309 / 309 / 316.61。改成顶对齐后内容从卡片上沿
                   开始排，空出来的那截留在卡片底部，封面顶 309 / 309 / 309。
                   名字区的两行高（`min-h-[2.5em]`）仍然保留：它保证卡片**内部**名字与元信息行逐行对齐。 -->
              <div class="p-1">
                <!-- 名字区固定两行高（`leading-tight` 1.25 × 2 = 2.5em）：卡片本身是个 button 元素，
                     Chrome 会把它的内容块**垂直居中** —— 同一行里名字一行的卡内容短 12.5px，
                     于是整块被居中下移，3 列之间的封面顶差 6.25px、评分行差 6.25px（实测
                     309 / 315.25 / 315.23）。把名字区钉成两行后每张卡的说明区等高、居中变成
                     空操作，封面顶、名字顶、评分行三条基线全对齐。 -->
                <div class="text-[10px] font-bold leading-tight line-clamp-2 min-h-[2.5em]">{{ it.name }}</div>
                <!-- 元信息行（评分/年份/平台）：三个字段一个都没有时就整行不渲染。
                     本地回落池没有 score/date/platform，原来这一行是 0 高但仍带 mt-1，
                     卡片说明区变成「上 4 下 8」，名字看着偏上 4px。 -->
                <div v-if="it.score || it.date || it.platform" class="text-[9px] text-gray-400 leading-tight mt-1 flex gap-1">
                  <span v-if="it.score" class="text-amber-600 font-bold">{{ it.score.toFixed(1) }}</span>
                  <span v-if="it.date">{{ it.date.slice(0, 4) }}</span>
                  <span v-if="it.platform">{{ it.platform }}</span>
                </div>
              </div>
              <div v-if="isSelected(it)" class="absolute top-1 right-1 w-5 h-5 rounded-full bg-primary text-white text-[11px] leading-none flex items-center justify-center font-bold">✓</div>
              <!-- 已经在榜上的，直接标出在哪一层：不然只能选完点添加、再被 toast 告知「已经在里了」，白操作一次 -->
              <div
                v-if="placedByUid.get(it.uid)"
                class="absolute top-1 left-1 max-w-[74px] truncate rounded px-1 py-1 text-[9px] font-bold text-white"
                :style="{ backgroundColor: placedByUid.get(it.uid)?.color }"
              >{{ placedByUid.get(it.uid)?.name }}</div>
            </button>
          </div>
          <!-- 列表末尾的状态。加载中的入口在下方那条常驻栏里（保证任何情况下都能手动点）。
               这一行只在真的有话说时才占位：三种状态都不成立（= 还有下一页、正在自动加载）时
               它原本是个 32px 的空盒子，把结果区底部白留了一截。
               高度也从固定 32 改成「至少 32」——里面的「加载失败，重试」是 40px 的键，
               固定在 32 的行里要塞进去只能上下各溢 4px，压到上一行卡片。 -->
          <div
            v-if="loadMoreError || (!hasMore && (reachedCap || results.length))"
            class="min-h-8 flex items-center justify-center text-[10px] text-gray-400"
            data-role="results-tail"
          >
            <template v-if="loadMoreError">
              <button class="inline-flex items-center justify-center px-3 min-h-10 underline text-amber-600 rounded hg-ctl hover:text-amber-700" @click="loadMore">加载失败，重试</button>
            </template>
            <template v-else-if="!hasMore && reachedCap">
              结果很多 · 已加载 {{ rawResults.length }} 条
            </template>
            <template v-else-if="!hasMore && results.length">没有更多了</template>
          </div>

          <p v-if="usedFallback" class="text-[10px] text-amber-600 mt-2">
            网络请求失败，已回落到本地 28 个角色（{{ searchError }}）
          </p>
        </div>

        <!-- 筛选面板：底出面板，条件按维度分组，不再和主界面挤在一行 -->
        <div
          v-if="filterSheetOpen"
          class="absolute inset-0 z-[60] flex flex-col justify-end bg-black/40"
          @click="filterSheetOpen = false"
        >
          <div class="bg-white rounded-t-2xl max-h-[78%] flex flex-col hg-shell" data-block="filter-sheet" @click.stop>
            <div class="shrink-0 px-3 py-2 border-b border-gray-100 flex items-center">
              <span class="text-sm font-bold">筛选</span>
              <button class="ml-auto w-10 h-10 flex items-center justify-center text-gray-400 text-xl leading-none rounded hg-ctl hover:text-gray-600" aria-label="关闭" @click="filterSheetOpen = false">×</button>
            </div>

            <div class="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-3">
              <div>
                <div class="text-[10px] text-gray-400 mb-1">排序</div>
                <div class="flex flex-wrap gap-2">
                  <button
                    v-for="s in availableSorts"
                    :key="s.key"
                    class="text-[11px] font-bold rounded px-3 py-2 min-h-10 hg-ctl"
                    :class="sort === s.key ? 'hg-chip-dark-on' : 'hg-chip-off'"
                    @click="sort = s.key; runSearch()"
                  >{{ s.label }}</button>
                </div>
              </div>

              <div v-if="isSubject">
                <div class="text-[10px] text-gray-400 mb-1">年份</div>
                <div class="flex flex-wrap gap-2">
                  <button
                    v-for="y in YEAR_FILTERS"
                    :key="y.key"
                    class="text-[11px] font-bold rounded px-3 py-2 min-h-10 hg-ctl"
                    :class="yearKey === y.key ? 'hg-chip-dark-on' : 'hg-chip-off'"
                    @click="yearKey = y.key; runSearch()"
                  >{{ y.label }}</button>
                </div>
              </div>

              <!-- 「名次」单独一组：它和年份是两个维度，之前挤在同一行很容易看错 -->
              <div v-if="isSubject">
                <div class="text-[10px] text-gray-400 mb-1">名次</div>
                <button
                  class="text-[11px] font-bold rounded px-3 py-2 min-h-10 hg-ctl"
                  :class="rankedOnly ? 'hg-chip-dark-on' : 'hg-chip-off'"
                  @click="rankedOnly = !rankedOnly; runSearch()"
                >只要有名次</button>
              </div>

              <!--
                平台选项来自当前这批结果。若已选的平台不在结果里也照样列出来，
                否则换关键词后这一组会整组消失，而筛选仍在生效 —— 结果为空却说不出原因。
              -->
              <div v-if="platformOptions.length > 1 || platformFilter">
                <div class="text-[10px] text-gray-400 mb-1">平台</div>
                <div class="flex flex-wrap gap-2">
                  <button
                    class="text-[11px] font-bold rounded px-3 py-2 min-h-10 hg-ctl"
                    :class="!platformFilter ? 'hg-chip-dark-on' : 'hg-chip-off'"
                    @click="platformFilter = ''"
                  >全部</button>
                  <button
                    v-for="p in platformOptions"
                    :key="p"
                    class="text-[11px] font-bold rounded px-3 py-2 min-h-10 hg-ctl"
                    :class="platformFilter === p ? 'hg-chip-dark-on' : 'hg-chip-off'"
                    @click="platformFilter = p"
                  >{{ p }}</button>
                </div>
              </div>
            </div>

            <div class="shrink-0 px-3 py-2 border-t border-gray-100 flex gap-2">
              <button class="btn-outline-gray flex-1 py-2 min-h-10 text-xs" @click="clearFilters">清空全部</button>
              <button class="btn-primary flex-1 py-2 min-h-10 text-xs" @click="filterSheetOpen = false">完成</button>
            </div>
          </div>
        </div>

        <!--
          常驻的「加载更多」条。

          为什么要在固定区域再放一个，而不只靠自动加载：
          用户报「挑错器滑不动、不加载」时，自动触发到底有没有生效是看不见的；
          把入口放在**不依赖列表滚动**的位置，无论自动加载行不行，用户总能手动推一下。
          顺手也把「已加载 N / 共 M」写在旁边，不再靠猜。
        -->
        <div
          v-if="hasMore || loadingMore"
          class="shrink-0 bg-white border-t border-gray-100 px-2 py-2 flex items-center gap-2 hg-shell"
        >
          <span class="text-[10px] text-gray-400 flex-1">
            已加载 {{ rawResults.length }} 条<span v-if="totalCount"> / 共 {{ totalCount }} 条</span>
          </span>
          <button
            class="text-[11px] font-bold text-primary px-2 py-1 min-h-10 hg-ctl hover:text-primary-hover disabled:opacity-50"
            :disabled="loadingMore"
            @click="loadMore"
          >{{ loadingMore ? '加载中…' : '加载更多' }}</button>
        </div>

        <!-- 底部：已选 N + 添加 -->
        <div class="shrink-0 bg-white border-t-2 border-primary/30 px-2 py-2 flex items-center gap-2 hg-shell" data-block="picker-footer">
          <span class="text-xs text-gray-500">
            已选 <b class="text-primary text-base">{{ selectedItems.length }}</b> 个
          </span>
          <button
            class="btn-primary flex-1 py-3 min-h-10 text-sm"
            :disabled="!selectedItems.length"
            @click="commitToTier"
          >添加到「{{ dialogTier?.name }}」</button>
        </div>
      </div>
    </Teleport>
  </div>
</template>
