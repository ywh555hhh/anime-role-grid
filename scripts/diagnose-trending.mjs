#!/usr/bin/env node
/**
 * 热榜诊断：一条命令回答「榜为什么是空的」
 * =====================================
 *
 * 2026-12-06 的现场：`/api/trending` 返回 200，但内容是空数组（或只有 `其他`）。
 * 原因可能完全不同，处置也完全不同：
 *
 *   1. 数据不足     —— 新口径（hash_version = 2）的票还没攒够 3 个独立参与者；
 *   2. 口径不一致   —— 有达标候选，但 Worker 没跑 / 键版本不对 / 读端读的是另一版；
 *   3. 正常         —— 快照里已经有具名候选。
 *
 * 这个脚本把三种情况压成四个数：
 *
 *   v2 存档数 / v2 覆盖模板数 / 达 k=3 的模板数 / 达 k=3 且 bangumi_id > 0 的候选数
 *
 * **成本红线（不许破）**：`save_items` 有 82 万行，绝不能全表扫描。
 * 诊断 SQL 只从几十条 v2 `saves` 侧驱动，`CROSS JOIN` 强制连接顺序
 * （SQLite 里 `CROSS JOIN` 禁止优化器重排），再经 `idx_items_save_id` 取条目。
 * 实测单条 SQL 约 6.6 万 rows_read；本脚本总计 < 20 万，且会把每个查询的
 * `rows_read` 打印出来，超预算直接失败。
 *
 * 用法：
 *   node scripts/diagnose-trending.mjs                 # 查远程库（默认）
 *   node scripts/diagnose-trending.mjs --local
 *   node scripts/diagnose-trending.mjs --from-json f.json   # 离线（测试用）
 *
 * 退出码：0 = 数据不足或正常；1 = 口径不一致（需要部署/刷新）；2 = 环境或预算问题。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT, parseWranglerJson, readExpectedVersion } from './check-deploy-consistency.mjs'

const DB_NAME = 'anime-grid-db'
/** 单次诊断的 rows_read 上限（硬约束：D1 免费额度 5M/天，一次 /refresh 已占 2.73M） */
export const DIAGNOSE_ROWS_BUDGET = 200_000

/**
 * 四个数一条 SQL 出（只扫一遍 `saves`，且只从 v2 存档侧驱动 `save_items`）。
 *
 * 每个数字与线上口径的对应关系：
 *   v2_saves      ← `saves WHERE hash_version = 2`（含 user_hash 为空的历史行）
 *   v2_templates  ← 同上，`COUNT(DISTINCT template_id)`
 *   k3_templates  ← 与 `STATS_CONTRIBUTOR_PREDICATE` 同义：贡献者至少有一条
 *                    `bangumi_id > 0` 的条目；再按模板数 ≥ 3 个不同 user_hash
 *   k3_candidates ← 与 `TRENDING_SQL` 的具名候选同义：`item_category = 'character'`
 *                    且 `bangumi_id > 0`，按候选数 ≥ 3 个不同 user_hash
 *
 * `CROSS JOIN` 不是笔误：它锁死「v2 存档在外层、save_items 在内层」的连接顺序，
 * 否则 SQLite 会为了 GROUP BY 改成扫 `idx_items_save_id` 全索引（实测 89 万行）。
 */
export const DIAGNOSE_COUNTS_SQL = `
WITH v2 AS MATERIALIZED (
    SELECT s.id, s.template_id, s.user_hash
    FROM saves s
    WHERE s.hash_version = 2
),
contrib AS MATERIALIZED (
    SELECT v2.template_id, v2.user_hash, si.bangumi_id, si.item_category
    FROM v2 CROSS JOIN save_items si ON si.save_id = v2.id
    WHERE v2.user_hash IS NOT NULL
      AND si.bangumi_id IS NOT NULL AND si.bangumi_id > 0
)
SELECT
    (SELECT COUNT(*) FROM v2) AS v2_saves,
    (SELECT COUNT(DISTINCT template_id) FROM v2) AS v2_templates,
    (SELECT COUNT(*) FROM (
        SELECT template_id FROM contrib
        GROUP BY template_id
        HAVING COUNT(DISTINCT user_hash) >= 3
    )) AS k3_templates,
    (SELECT COUNT(*) FROM (
        SELECT bangumi_id FROM contrib
        WHERE item_category = 'character'
        GROUP BY bangumi_id
        HAVING COUNT(DISTINCT user_hash) >= 3
    )) AS k3_candidates
`

/** 当前热榜快照（读 ≤ 8 行）：用来区分「数据不足」与「有数据但没写进去」。 */
export const DIAGNOSE_SNAPSHOTS_SQL = `
SELECT key, data FROM snapshot_cache
WHERE key LIKE 'trending:v%' AND key NOT LIKE 'trending-templates%'
`

/** 解析快照 JSON：数出具名行与 `其他` 桶。坏 JSON 计为「坏快照」。 */
function parseSnapshots(rows, expectedVersion) {
    const expectedPrefix = `trending:v${expectedVersion}:`
    const parsed = rows.map((row) => {
        let items = []
        let broken = false
        try {
            const value = JSON.parse(row.data)
            if (Array.isArray(value)) items = value
            else broken = true
        } catch {
            broken = true
        }
        return {
            key: row.key,
            broken,
            versionOk: row.key.startsWith(expectedPrefix),
            named: items.filter((item) => item && item.other !== true).length,
            bucketVotes: items
                .filter((item) => item && item.other === true)
                .reduce((sum, item) => sum + (Number(item.count) || 0), 0),
        }
    })
    const periods = ['24h', 'week', 'all']
    const missing = periods.filter(
        (period) => !parsed.some((row) => row.key === `${expectedPrefix}${period}`),
    )
    return { parsed, missing }
}

/**
 * 纯函数：把查询结果翻译成结论。
 *
 * @param {{ counts: {v2_saves:number,v2_templates:number,k3_templates:number,k3_candidates:number}, countsRowsRead:number, snapshots: Array<{key:string,data:string}>, snapshotsRowsRead:number }} input
 * @param {number} expectedVersion 读端期望的 TRENDING_SNAPSHOT_VERSION
 * @returns {{status: 'insufficient'|'mismatch'|'ok', headline: string, conclusion: string, actions: string[]}}
 */
export function diagnose(input, expectedVersion) {
    const { counts } = input
    const { parsed, missing } = parseSnapshots(input.snapshots, expectedVersion)
    const namedTotal = parsed.reduce((sum, row) => sum + row.named, 0)
    const bucketVotes = Math.max(0, ...parsed.map((row) => row.bucketVotes))
    const wrongVersion = parsed.filter((row) => !row.versionOk)
    const broken = parsed.filter((row) => row.broken)

    // 1) 键/版本/结构问题：这是"口径不一致"，与数据量无关。
    if (parsed.length === 0) {
        return {
            status: 'mismatch',
            headline: '口径不一致：快照键缺失',
            conclusion: '`snapshot_cache` 里没有任何 trending:v 快照 —— 读端会返回空数组。',
            actions: [
                '先确认 Worker 已部署（合并 ≠ 部署）：',
                '    node scripts/check-deploy-consistency.mjs',
                '    npx wrangler deploy --config workers/snapshot-refresh/wrangler.toml',
                '    curl -X POST https://oshigrid.me/api/refresh',
            ],
        }
    }
    if (wrongVersion.length > 0) {
        return {
            status: 'mismatch',
            headline: '口径不一致：快照版本前缀与读端不同',
            conclusion: `快照里有 ${wrongVersion.map((r) => r.key).join('、')}，但读端期望 v${expectedVersion}。`,
            actions: [
                '对齐 shared/stats-publish.ts 的 TRENDING_SNAPSHOT_VERSION 后重新部署两侧，再跑一次 /refresh。',
            ],
        }
    }
    if (missing.length > 0) {
        return {
            status: 'mismatch',
            headline: '口径不一致：快照键缺失',
            conclusion: `缺少 ${missing.map((p) => `trending:v${expectedVersion}:${p}`).join('、')} —— 对应周期会返回空数组。`,
            actions: [
                '先确认 Worker 已部署（合并 ≠ 部署）：',
                '    node scripts/check-deploy-consistency.mjs',
                '    npx wrangler deploy --config workers/snapshot-refresh/wrangler.toml',
                '    curl -X POST https://oshigrid.me/api/refresh',
            ],
        }
    }
    if (broken.length > 0) {
        return {
            status: 'mismatch',
            headline: '口径不一致：快照不是合法 JSON 数组',
            conclusion: `坏快照：${broken.map((r) => r.key).join('、')}。`,
            actions: ['部署 Worker 后重新 POST /refresh（写入端会用 INSERT OR REPLACE 覆盖）。'],
        }
    }

    // 2) 有达标候选却没有具名行 → 数据够了但没写进快照。
    if (counts.k3_candidates > 0 && namedTotal === 0) {
        return {
            status: 'mismatch',
            headline: '口径不一致：有达标候选，但快照里没有具名行',
            conclusion:
                `按当前口径有 ${counts.k3_candidates} 个候选达到 k=3，` +
                `但三个周期的快照里具名候选共 ${namedTotal} 行 —— Worker 没跑或写的是另一版口径。`,
            actions: [
                '跑一次刷新（一天最多一次，≈2.73M rows_read）：',
                '    curl -X POST https://oshigrid.me/api/refresh',
                '    node scripts/check-deploy-consistency.mjs',
            ],
        }
    }

    // 3) 数据不足：还没攒够 k=3 的具名候选。
    if (counts.k3_candidates === 0) {
        const bucketNote =
            bucketVotes > 0
                ? `榜单当前只有「其他」合并桶（最高 ${bucketVotes} 票），没有任何达到 3 位独立参与者的具名候选。`
                : '三个周期都没有可发布内容（既无具名候选，也没有达到门槛的「其他」桶）。'
        return {
            status: 'insufficient',
            headline: '数据不足（不是故障）',
            conclusion:
                `v2 存档 ${counts.v2_saves} 条，覆盖 ${counts.v2_templates} 个模板；` +
                `达到 k=3 的模板 ${counts.k3_templates} 个，达到 k=3 且 bangumi_id > 0 的候选 ` +
                `${counts.k3_candidates} 个。${bucketNote}`,
            actions: [
                '这不是部署问题：继续积累新版本（hash_version = 2）的票即可。',
                '存量 v1 行在 0008 迁移后永远进不了新口径，不用再等它们。',
            ],
        }
    }

    // 4) 有具名候选 → 正常。
    return {
        status: 'ok',
        headline: '正常',
        conclusion:
            `达到 k=3 的候选 ${counts.k3_candidates} 个，快照里具名行共 ${namedTotal} 行` +
            (bucketVotes > 0 ? `，「其他」桶最高 ${bucketVotes} 票。` : '。'),
        actions: [],
    }
}

function wranglerBase() {
    return path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
}

/** 跑一条只读查询，返回 { rows, rowsRead }（与 check-deploy-consistency 同一种调法）。 */
export function runQuery(sql, { local = false, db = DB_NAME } = {}) {
    const args = [
        wranglerBase(),
        'd1',
        'execute',
        db,
        local ? '--local' : '--remote',
        '--json',
        '--command',
        sql,
    ]
    const raw = execFileSync(process.execPath, args, {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    const parsed = parseWranglerJson(raw)
    const first = Array.isArray(parsed) ? parsed[0] : parsed
    const rows = Array.isArray(first?.results) ? first.results : []
    return { rows, rowsRead: Number(first?.meta?.rows_read ?? 0) }
}

function parseArgs(argv) {
    const args = { local: false, fromJson: null, db: DB_NAME }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--local') args.local = true
        else if (arg === '--remote') args.local = false
        else if (arg === '--db') args.db = argv[++i] ?? args.db
        else if (arg === '--from-json') args.fromJson = argv[++i]
        else if (arg === '--help' || arg === '-h') {
            console.log(
                '用法: node scripts/diagnose-trending.mjs [--local|--remote] [--db NAME] [--from-json FILE]',
            )
            process.exit(0)
        } else {
            console.error(`✗ 未知参数: ${arg}`)
            process.exit(2)
        }
    }
    return args
}

function main() {
    const args = parseArgs(process.argv.slice(2))
    const expectedVersion = readExpectedVersion()

    let input
    if (args.fromJson) {
        const fixture = JSON.parse(fs.readFileSync(path.resolve(args.fromJson), 'utf8'))
        input = {
            counts: fixture.counts.results[0],
            countsRowsRead: Number(fixture.counts.meta?.rows_read ?? 0),
            snapshots: fixture.snapshots.results,
            snapshotsRowsRead: Number(fixture.snapshots.meta?.rows_read ?? 0),
        }
    } else {
        const counts = runQuery(DIAGNOSE_COUNTS_SQL, args)
        const snapshots = runQuery(DIAGNOSE_SNAPSHOTS_SQL, args)
        input = {
            counts: counts.rows[0],
            countsRowsRead: counts.rowsRead,
            snapshots: snapshots.rows,
            snapshotsRowsRead: snapshots.rowsRead,
        }
    }

    const totalRowsRead = input.countsRowsRead + input.snapshotsRowsRead
    const verdict = diagnose(input, expectedVersion)

    console.log(`热榜诊断（口径 v${expectedVersion}）`)
    console.log(`  v2 存档数                         ${input.counts.v2_saves}`)
    console.log(`  v2 覆盖模板数                     ${input.counts.v2_templates}`)
    console.log(`  达 k=3 的模板数                   ${input.counts.k3_templates}`)
    console.log(`  达 k=3 且 bangumi_id > 0 的候选数 ${input.counts.k3_candidates}`)
    console.log(
        `  rows_read                         计数 ${input.countsRowsRead} + 快照 ${input.snapshotsRowsRead} = ${totalRowsRead}`,
    )
    console.log('')
    console.log(`${verdict.status === 'mismatch' ? '✗' : '✓'} ${verdict.headline}`)
    console.log(`  ${verdict.conclusion}`)
    for (const action of verdict.actions) console.log(`  ${action}`)

    if (totalRowsRead > DIAGNOSE_ROWS_BUDGET) {
        console.error(
            `\n✗ rows_read ${totalRowsRead} 超过单次诊断预算 ${DIAGNOSE_ROWS_BUDGET} ` +
                `（D1 免费额度 5M/天，先别重复跑）`,
        )
        process.exit(2)
    }
    process.exit(verdict.status === 'mismatch' ? 1 : 0)
}

const isDirectRun =
    process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
    try {
        main()
    } catch (error) {
        console.error(error instanceof Error ? error.stack : error)
        console.error(`✗ 诊断失败: ${error instanceof Error ? error.message : String(error)}`)
        process.exit(2)
    }
}
