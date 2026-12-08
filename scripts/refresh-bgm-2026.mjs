#!/usr/bin/env node
/**
 * 刷新 `src/data/bgm-2026-top.json`（2026 年 Top 100 番剧静态快照）
 *
 * 为什么是静态快照，而不是页面实时拉：
 *   Bangumi `/v0/search/subjects` 单页最多 20 条，100 条 = 5 次请求 + 会被限流，
 *   而这份榜单是「全站热度 Top 100」，一天内几乎不变。
 *   静态快照 = 零请求、秒开、离线页面也能出图。
 *
 * 为什么必须在能访问 api.bgm.tv 的机器上跑：
 *   中国大陆直连 `api.bgm.tv` 超时（TLS SNI 阻断），本机跑不了就请在 VPS 上跑：
 *     ssh <vps> 'node /tmp/refresh-bgm-2026.mjs' && scp <vps>:/path/bgm-2026-top.json .
 *   这个脚本**不**在页码加载路径上执行，只是数据的生产者。
 *
 * 关键口径（勿改）：
 *   - `sort=heat`，**不是**按收藏数排序。Bangumi 的 heat 有自己的权重，
 *     例：尼古喵喵 10,233 收藏排第 3，无职转生 10,477 收藏排第 4。
 *     所以顺序 = 接口给出的顺序，**绝不**按 collections 重排，
 *     否则与 Bangumi 页面不一致。
 *   - 去重按 id，保留首次出现的位置（翻页期间有新条目涌入时可能重复）。
 *
 * 用法：
 *   node scripts/refresh-bgm-2026.mjs [输出路径]
 *   默认输出 src/data/bgm-2026-top.json
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_PATH = resolve(ROOT, process.argv[2] ?? 'src/data/bgm-2026-top.json')

const API = 'https://api.bgm.tv/v0/search/subjects'
const PAGE_SIZE = 20
const PAGES = 5 // 20 * 5 = 100
const UA = 'ywh555hhh/oshigrid-probe (+https://oshigrid.me)'

/** 2026-01-01 ~ 2026-12-31 的 type=2（动画） */
const QUERY = {
  keyword: '',
  sort: 'heat',
  filter: { type: [2], air_date: ['>=2026-01-01', '<2027-01-01'] },
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function fetchPage(offset) {
  const res = await fetch(`${API}?limit=${PAGE_SIZE}&offset=${offset}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify(QUERY),
    signal: AbortSignal.timeout(40_000),
  })
  if (!res.ok) throw new Error(`offset=${offset} HTTP ${res.status}`)
  const json = await res.json()
  return Array.isArray(json?.data) ? json.data : []
}

/** Bangumi subject → 快照条目（只留页面要用的字段，别把 summary 塞进产物） */
function toEntry(s) {
  const rating = s?.rating ?? {}
  const image = s?.images?.large ?? s?.image ?? ''
  return {
    id: s?.id,
    name: s?.name ?? '',
    name_cn: s?.name_cn ?? '',
    date: s?.date ?? '',
    image,
    // 卡片是 2:3 的竖图：medium（400px）够用；grid 是 75px 方形，只做兜底
    image_medium: s?.images?.medium ?? image,
    image_grid: s?.images?.grid ?? image,
    score: typeof rating.score === 'number' ? rating.score : 0,
    collections: typeof rating.total === 'number' ? rating.total : 0,
    rank: typeof rating.rank === 'number' ? rating.rank : 0,
    platform: s?.platform ?? '',
  }
}

async function main() {
  const seen = new Set()
  const entries = []

  for (let page = 0; page < PAGES; page++) {
    const offset = page * PAGE_SIZE
    const items = await fetchPage(offset)
    for (const s of items) {
      if (!s?.id || seen.has(s.id)) continue
      seen.add(s.id)
      entries.push(toEntry(s))
    }
    if (items.length < PAGE_SIZE) break // 拿不满就不必再翻
    await sleep(1000) // 礼貌限速，别把 api.bgm.tv 打急
  }

  mkdirSync(dirname(OUT_PATH), { recursive: true })
  // 2 空格缩进：这个文件要进 git、会被 review，可读性优先于体积
  // 顶层是 `{ count, items }`（不是裸数组）：消费方 `normalizeYearTop()` 认这个形状
  const payload = {
    _note: 'Bangumi 2026 年动画 sort=heat Top100（快照，勿手改）',
    generatedAt: new Date().toISOString(),
    count: entries.length,
    items: entries,
  }
  writeFileSync(OUT_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  console.log(`wrote ${entries.length} entries -> ${OUT_PATH}`)
}

main().catch((error) => {
  console.error('refresh failed:', error)
  process.exit(1)
})
