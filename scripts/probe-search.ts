/**
 * scripts/probe-search.ts — 唯一的 Bangumi 搜索手工探针
 *
 * 取代了原来 6 个各测一类的临时脚本（test-all-search / test-person-search /
 * test-subject-search / test-book-search / test-game-search / test-year-filter）：
 * 它们共用同一段 fetch、同样的头、同样的「打印结果」逻辑，只是关键词与
 * filter.type 不同，改一处就要改六份。
 *
 * 这里把「换关键词」收敛成一张 CASES 表，新增一类搜索只加一行。
 * 注意：这是**手工**探针（打真实 api.bgm.tv，需要 token 与网络），
 * 不参与 CI；能 mock 的逻辑都在 tests/ 里用 vitest 覆盖。
 *
 * 用法：
 *   npx tsx scripts/probe-search.ts                 # 跑全部用例
 *   npx tsx scripts/probe-search.ts --case anime    # 只跑某个用例（子串匹配）
 *   npx tsx scripts/probe-search.ts --limit 5       # 每个用例取几条（默认 3）
 *   npx tsx scripts/probe-search.ts --json out.json # 另存缩进 JSON
 *
 * 退出码：全部用例 ok → 0；任意用例 HTTP 失败 / 0 命中 → 1（方便串在 shell 里）
 * token 读取顺序：BANGUMI_TOKEN → VITE_BANGUMI_ACCESS_TOKEN（.dev.vars / .env 都认）
 */
import 'dotenv/config'
import fs from 'node:fs'

/** Bangumi subject 类型（POST /v0/search/subjects 的 filter.type） */
const SUBJECT_TYPE = {
    book: 1,
    anime: 2,
    music: 3,
    game: 4,
    real: 6,
} as const

type Case = {
    /** 用例名，也是 --case 的匹配串 */
    name: string
    /** 关键词 */
    keyword: string
    /** 端点：persons / characters / subjects */
    endpoint: 'persons' | 'characters' | 'subjects'
    /** 仅 subjects 需要 */
    subjectType?: number
    /** 说明这一行为什么值得探（类型过滤有没有生效） */
    why: string
}

/** 覆盖率对齐 src/logic/search.ts 支持的 searchType：角色 / 人物 / 作品 5 类 + 年份 */
const CASES: Case[] = [
    { name: 'person-voice-actor', keyword: '花泽香菜', endpoint: 'persons', why: '人物搜索（声优）' },
    { name: 'person-director', keyword: '新海诚', endpoint: 'persons', why: '人物搜索（监督）' },
    { name: 'character', keyword: '鲁路修', endpoint: 'characters', why: '角色搜索' },
    { name: 'subject-anime', keyword: '进击的巨人', endpoint: 'subjects', subjectType: SUBJECT_TYPE.anime, why: '动画' },
    { name: 'subject-game', keyword: '原神', endpoint: 'subjects', subjectType: SUBJECT_TYPE.game, why: '游戏' },
    { name: 'subject-book-manga', keyword: '海贼王', endpoint: 'subjects', subjectType: SUBJECT_TYPE.book, why: '漫画（book 类型）' },
    { name: 'subject-book-novel', keyword: '刀剑神域', endpoint: 'subjects', subjectType: SUBJECT_TYPE.book, why: '轻小说（book 类型）' },
    { name: 'subject-music', keyword: 'YOASOBI', endpoint: 'subjects', subjectType: SUBJECT_TYPE.music, why: '音乐' },
    { name: 'subject-real', keyword: '假面骑士', endpoint: 'subjects', subjectType: SUBJECT_TYPE.real, why: '三次元 / 特摄' },
    {
        name: 'year-filter',
        keyword: 'Gundam 2022',
        endpoint: 'subjects',
        subjectType: SUBJECT_TYPE.anime,
        why: '年份过滤（把年份写进关键词，前端就是这么做的）',
    },
]

const argv = process.argv.slice(2)
const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`)
    return i === -1 ? undefined : argv[i + 1]
}

const limit = Number(flag('limit') ?? 3)
const only = flag('case')
const jsonOut = flag('json')

const token = process.env.BANGUMI_TOKEN || process.env.VITE_BANGUMI_ACCESS_TOKEN
const userAgent = process.env.BANGUMI_USER_AGENT || process.env.VITE_BANGUMI_USER_AGENT || 'oshigrid-probe/1.0'

interface Hit {
    id: number
    name: string
    name_cn?: string
    date?: string
    score?: number
    type?: number
    platform?: string
}

interface Result {
    case: Case
    status: number
    ok: boolean
    hits: Hit[]
    error?: string
}

async function probe(c: Case): Promise<Result> {
    const body: Record<string, unknown> = { keyword: c.keyword, limit }
    if (c.endpoint === 'subjects') body.filter = { type: [c.subjectType] }

    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': userAgent,
    }
    if (token) headers.Authorization = `Bearer ${token}`

    try {
        const res = await fetch(`https://api.bgm.tv/v0/search/${c.endpoint}`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        })
        if (!res.ok) {
            return { case: c, status: res.status, ok: false, hits: [], error: (await res.text()).slice(0, 300) }
        }
        const data = (await res.json()) as { data?: Hit[] }
        const hits = data.data ?? []
        return { case: c, status: res.status, ok: hits.length > 0, hits, error: hits.length ? undefined : '0 命中' }
    } catch (e) {
        return { case: c, status: 0, ok: false, hits: [], error: e instanceof Error ? e.message : String(e) }
    }
}

function print(r: Result): void {
    const mark = r.ok ? '✅' : '❌'
    console.log(`${mark} ${r.case.name.padEnd(20)} ${r.case.keyword}  (${r.case.why})  HTTP ${r.status}  ${r.hits.length} 条`)
    for (const h of r.hits) {
        const label = [h.name_cn, h.name].filter(Boolean).join(' / ')
        const extra = [h.date, h.type != null ? `type=${h.type}` : '', h.platform ? `platform=${h.platform}` : '']
            .filter(Boolean)
            .join(' | ')
        console.log(`   [${h.id}] ${label}${extra ? `  —  ${extra}` : ''}`)
    }
    if (r.error) console.log(`   错误: ${r.error}`)
}

async function main(): Promise<void> {
    if (!token) {
        console.error('缺少 token：设置 BANGUMI_TOKEN（或 VITE_BANGUMI_ACCESS_TOKEN）。不给 token 也能跑，但会被限流。')
    }

    const selected = only ? CASES.filter((c) => c.name.includes(only)) : CASES
    if (selected.length === 0) {
        console.error(`--case "${only}" 没有匹配的用例。可用：${CASES.map((c) => c.name).join(', ')}`)
        process.exit(2)
    }

    console.log(`Bangumi 搜索探针：${selected.length} 个用例，limit=${limit}，UA=${userAgent}`)
    const results: Result[] = []
    for (const c of selected) {
        const r = await probe(c)
        results.push(r)
        print(r)
    }

    if (jsonOut) {
        fs.writeFileSync(jsonOut, JSON.stringify(results.map((r) => ({ case: r.case, status: r.status, hits: r.hits })), null, 2))
        console.log(`\n结果已写入 ${jsonOut}`)
    }

    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} 通过${failed.length ? `，失败：${failed.map((r) => r.case.name).join(', ')}` : ''}`)
    process.exit(failed.length ? 1 : 0)
}

void main()
