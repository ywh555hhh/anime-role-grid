#!/usr/bin/env node
/**
 * 部署一致性检查：热榜快照键的「版本前缀」是否只有一个口径
 * ======================================================
 *
 * 为什么需要这个脚本（2026-12-06 的事故）：
 *   PR 合并进 master 只会触发 Pages（前端 + Functions）。快照 Worker
 *   （`workers/snapshot-refresh`）是**独立部署**的，合并之后必须再跑一次
 *   `wrangler deploy`（或触发 Workers 的部署流程）并 `POST /refresh`。
 *   昨天漏了这一步，于是：
 *
 *     Worker（旧代码）  → 写 `trending:24h` / `trending:week` / `trending:all`
 *     读端（新代码）    → 读 `trending:v2:<period>`
 *
 *   两边都"成功"，结果热榜永久空。这类错**不会让任何测试变红**，只会让用户
 *   看到一个空榜，所以需要一个能在部署后一条命令回答「两边版本对上了吗」的入口。
 *
 * 判据（只看 `snapshot_cache` 里的键，不读业务表，rows_read ≤ 10）：
 *   - 每个 period 都必须有当前读端版本的键 `trending:v<EXPECTED>:<period>`；
 *   - 不允许出现无版本的旧键 `trending:<period>`（旧 Worker 的产物）；
 *   - 不允许出现别的版本前缀（版本不一致）；
 *   - 新旧并存时，用 `updated_at` 判断**是哪一侧还没部署**：
 *       旧键更新  → Worker 还是旧代码 → 部署 Worker；
 *       旧键更旧  → 只是历史遗留 → 确认 Worker 已升级后删掉旧键。
 *
 * 用法：
 *   node scripts/check-deploy-consistency.mjs                 # 查远程库（默认）
 *   node scripts/check-deploy-consistency.mjs --local          # 查本地 wrangler 库
 *   node scripts/check-deploy-consistency.mjs --from-json f.json  # 离线（测试用）
 *   node scripts/check-deploy-consistency.mjs --expected-version 2
 *
 * 退出码：0 = 一致；1 = 不一致（打印是哪一侧没部署、该跑什么命令）；2 = 环境/参数问题。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
export const TRENDING_PERIODS = ['24h', 'week', 'all']
const DB_NAME = 'anime-grid-db'

/** 快照键前缀（无版本）与带版本两种形态 */
export const LEGACY_TRENDING_KEY = /^trending:(24h|week|all)$/
export const VERSIONED_TRENDING_KEY = /^trending:v(\d+):(24h|week|all)$/

/**
 * 从 `shared/stats-publish.ts` 读当前读端期望的版本号。
 * 不 import TS 是为了让脚本只依赖 Node（`npm run check` 一类入口不会额外要求 tsx）。
 */
export function readExpectedVersion(root = ROOT) {
    const file = path.join(root, 'shared/stats-publish.ts')
    const source = fs.readFileSync(file, 'utf8')
    const match = source.match(/export\s+const\s+TRENDING_SNAPSHOT_VERSION\s*=\s*(\d+)/)
    if (!match) {
        throw new Error(`没能从 ${file} 里读到 TRENDING_SNAPSHOT_VERSION（常量被改名了？）`)
    }
    return Number(match[1])
}

/**
 * 纯函数：根据 `snapshot_cache` 的行判断部署是否一致。
 *
 * @param {Array<{ key: string, updated_at?: number }>} rows
 * @param {number} expectedVersion
 * @returns {{ ok: boolean, errors: string[], details: string[], advice: string[] }}
 */
export function analyzeSnapshotKeys(rows, expectedVersion) {
    const errors = []
    const details = []
    const advice = []

    const keys = (rows || [])
        .map((row) => ({
            key: String(row.key ?? ''),
            updatedAt: Number(row.updated_at ?? 0),
        }))
        .filter((row) => row.key)

    const legacy = []
    const current = new Map() // period -> { key, updatedAt }
    const staleVersions = []

    for (const entry of keys) {
        const legacyMatch = entry.key.match(LEGACY_TRENDING_KEY)
        if (legacyMatch) {
            legacy.push({ ...entry, period: legacyMatch[1] })
            continue
        }
        const versionedMatch = entry.key.match(VERSIONED_TRENDING_KEY)
        if (versionedMatch) {
            const version = Number(versionedMatch[1])
            const period = versionedMatch[2]
            if (version === expectedVersion) {
                current.set(period, entry)
            } else {
                staleVersions.push({ ...entry, version, period })
            }
        }
    }

    // 1) 无版本旧键：旧 Worker（或旧读端）的产物。新旧并存就是"有一侧没部署"。
    const legacyBothOld = []
    const legacyNewer = []
    const legacyResidue = []
    for (const entry of legacy) {
        const fresh = current.get(entry.period)
        if (!fresh) {
            legacyBothOld.push(entry)
            errors.push(
                `旧键 ${entry.key} 仍在，且没有对应的 trending:v${expectedVersion}:${entry.period} —— ` +
                    `读端与 Worker 都还是旧版本`,
            )
            continue
        }
        if (entry.updatedAt > fresh.updatedAt) {
            legacyNewer.push(entry)
            errors.push(
                `旧键 ${entry.key} 比新键 ${fresh.key} 更新（${entry.updatedAt} > ${fresh.updatedAt}）—— ` +
                    `Worker 仍在写旧版本键（写端没升级）`,
            )
        } else {
            legacyResidue.push(entry)
            errors.push(
                `旧键 ${entry.key} 是新键 ${fresh.key} 的历史遗留（${entry.updatedAt} < ${fresh.updatedAt}）—— ` +
                    `读端不会读它，但它会一直骗过"键存在"的检查`,
            )
        }
    }

    if (legacyBothOld.length > 0) {
        advice.push(
            `读端与 Worker 都还是旧版本 —— 先部署 Worker，再跑 /refresh：\n` +
                `    npx wrangler deploy --config workers/snapshot-refresh/wrangler.toml\n` +
                `    curl -X POST https://oshigrid.me/api/refresh`,
        )
    }
    if (legacyNewer.length > 0) {
        advice.push(
            `Worker 没升级（合并 ≠ 部署 Worker）：\n` +
                `    npx wrangler deploy --config workers/snapshot-refresh/wrangler.toml\n` +
                `    curl -X POST https://oshigrid.me/api/refresh`,
        )
    }
    if (legacyResidue.length > 0) {
        const list = legacyResidue.map((entry) => `'${entry.key}'`).join(', ')
        advice.push(
            `确认 Worker 已经是 v${expectedVersion}（上面的新键更新即可证明）后删掉遗留旧键：\n` +
                `    npx wrangler d1 execute ${DB_NAME} --remote --command ` +
                `"DELETE FROM snapshot_cache WHERE key IN (${list})"`,
        )
    }

    // 2) 版本前缀不是读端期望的那个：读写两侧版本号没对齐。
    for (const entry of staleVersions) {
        errors.push(
            `存在 ${entry.key}（v${entry.version}），但当前读端期望 v${expectedVersion} —— ` +
                `Worker 与 Pages 的快照版本号不是同一个`,
        )
        advice.push(
            `对齐两侧后重新部署再跑一次 Worker：\n` +
                `  读端版本：shared/stats-publish.ts 的 TRENDING_SNAPSHOT_VERSION = ${expectedVersion}\n` +
                `  npx wrangler deploy --config workers/snapshot-refresh/wrangler.toml\n` +
                `  curl -X POST https://oshigrid.me/api/refresh`,
        )
    }

    // 3) 当前版本缺周期：该周期的 /api/trending 会直接返回空数组（200）。
    for (const period of TRENDING_PERIODS) {
        const entry = current.get(period)
        if (!entry) {
            errors.push(
                `缺少 trending:v${expectedVersion}:${period} —— /api/trending?period=${period} 会返回空数组`,
            )
            advice.push(
                `先让 Worker 写齐三个周期（部署后 POST /refresh）：\n` +
                    `    npx wrangler deploy --config workers/snapshot-refresh/wrangler.toml\n` +
                    `    curl -X POST https://oshigrid.me/api/refresh`,
            )
        } else {
            details.push(
                `✓ ${entry.key}  updated_at=${entry.updatedAt}` +
                    (entry.updatedAt > 0
                        ? `（${new Date(entry.updatedAt * 1000).toISOString()}）`
                        : ''),
            )
        }
    }

    return {
        ok: errors.length === 0,
        errors,
        details,
        // 去重：同一侧没部署时上面的建议会重复，只留一遍
        advice: [...new Set(advice)],
    }
}

/** 从 wrangler JSON 输出里取出结果行（宽松解析，允许前后有噪声）。 */
export function parseWranglerJson(raw) {
    const text = String(raw).trim()
    try {
        return JSON.parse(text)
    } catch {
        const start = text.indexOf('[')
        const end = text.lastIndexOf(']')
        if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1))
        throw new Error(`无法解析 wrangler 输出（不是 JSON）：${text.slice(0, 200)}`)
    }
}

function wranglerBase() {
    return path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
}

/** 跑一条只读查询，返回 { rows, rowsRead }。 */
export function querySnapshotKeys({ local = false, db = DB_NAME } = {}) {
    const sql = `SELECT key, updated_at FROM snapshot_cache WHERE key LIKE 'trending%'`
    const args = [wranglerBase(), 'd1', 'execute', db, local ? '--local' : '--remote', '--json', '--command', sql]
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
    const args = { local: false, fromJson: null, expectedVersion: null, db: DB_NAME }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--local') args.local = true
        else if (arg === '--remote') args.local = false
        else if (arg === '--db') args.db = argv[++i] ?? args.db
        else if (arg === '--from-json') args.fromJson = argv[++i]
        else if (arg === '--expected-version') args.expectedVersion = Number(argv[++i])
        else if (arg === '--help' || arg === '-h') {
            console.log(
                '用法: node scripts/check-deploy-consistency.mjs [--local|--remote] [--db NAME]\n' +
                    '       [--from-json FILE] [--expected-version N]',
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
    const expectedVersion = Number.isFinite(args.expectedVersion) ? args.expectedVersion : null

    let rows
    let rowsRead = 0
    if (args.fromJson) {
        const parsed = parseWranglerJson(fs.readFileSync(path.resolve(args.fromJson), 'utf8'))
        const first = Array.isArray(parsed) ? parsed[0] : parsed
        rows = Array.isArray(first?.results) ? first.results : []
        rowsRead = Number(first?.meta?.rows_read ?? 0)
    } else {
        const result = querySnapshotKeys({ local: args.local, db: args.db })
        rows = result.rows
        rowsRead = result.rowsRead
    }

    const expected = expectedVersion ?? readExpectedVersion()
    const report = analyzeSnapshotKeys(rows, expected)

    console.log(`热榜快照键检查（期望 v${expected}，读取 ${rows.length} 行，rows_read=${rowsRead}）`)
    for (const line of report.details) console.log(`  ${line}`)

    if (report.ok) {
        console.log('✓ 部署一致：三个周期都只有当前版本键')
        process.exit(0)
    }

    console.error('✗ 部署不一致（合并 ≠ 部署 Worker）：')
    for (const message of report.errors) console.error(`  • ${message}`)
    console.error('\n该怎么做：')
    for (const item of report.advice) console.error(`  ${item}\n`)
    process.exit(1)
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
    try {
        main()
    } catch (error) {
        console.error(error instanceof Error ? error.stack : error)
        console.error(`✗ 检查失败: ${error instanceof Error ? error.message : String(error)}`)
        process.exit(2)
    }
}
