// @vitest-environment node
/**
 * `scripts/check-deploy-consistency.mjs` 的回归守卫
 *
 * 事故背景（2026-12-06）：PR 合并只触发 Pages，快照 Worker 漏部署 →
 * Worker 写 `trending:<period>`、读端读 `trending:v2:<period>` → 热榜永久空。
 * 测试全绿、部署"成功"，只有用户看到空榜。这个脚本是唯一能在部署后
 * 一条命令发现它的入口，所以它的判据必须被钉住：
 *
 *   1. 新旧键并存 且旧键更新 → 判定「Worker 没升级」，点名 `wrangler deploy`
 *   2. 新旧键并存 但旧键更旧 → 判定「历史遗留」，给出删除命令（仍 exit 1）
 *   3. 只有当前版本键 → exit 0
 *   4. 只有别的版本键（v1）→ exit 1 并点出两侧版本不一致
 *   5. 缺某个周期 → exit 1（否则该周期 /api/trending 一定是空数组）
 *
 * 用 `--from-json` 喂 wrangler 的输出，测试**不联网、不碰 D1**。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const SCRIPT = path.join(ROOT, 'scripts/check-deploy-consistency.mjs')
const DOC = path.join(ROOT, 'docs/DEPLOY-ORDER.md')

interface Result {
    status: number
    stdout: string
    stderr: string
}

function run(args: string[]): Result {
    try {
        const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
            cwd: ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        })
        return { status: 0, stdout, stderr: '' }
    } catch (error) {
        const failure = error as { status?: number; stdout?: string; stderr?: string }
        return {
            status: failure.status ?? -1,
            stdout: String(failure.stdout ?? ''),
            stderr: String(failure.stderr ?? ''),
        }
    }
}

const tmpFiles: string[] = []
afterAll(() => {
    for (const file of tmpFiles) fs.rmSync(file, { force: true })
})

/** 写一份「wrangler d1 execute --json」形状的 fixture，返回路径 */
function fixture(rows: Array<{ key: string; updated_at: number }>): string {
    const file = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), 'oshigrid-deploy-')),
        'snapshot-keys.json',
    )
    fs.writeFileSync(
        file,
        JSON.stringify([{ results: rows, success: true, meta: { rows_read: rows.length } }]),
    )
    tmpFiles.push(file)
    return file
}

const NEW_KEYS = (updatedAt: number) =>
    (['24h', 'week', 'all'] as const).map((period) => ({
        key: `trending:v2:${period}`,
        updated_at: updatedAt,
    }))

describe('scripts/check-deploy-consistency.mjs', () => {
    it('当前线上库的形状（旧键 = 历史遗留）→ exit 1，并给出删除命令而不是误报空榜', () => {
        const result = run([
            '--from-json',
            fixture([
                ...NEW_KEYS(1796532021),
                { key: 'trending:24h', updated_at: 1796516105 },
                { key: 'trending:week', updated_at: 1796516105 },
                { key: 'trending:all', updated_at: 1796516105 },
            ]),
        ])

        expect(result.status, result.stderr).toBe(1)
        expect(result.stderr).toContain('历史遗留')
        expect(result.stderr).toContain('DELETE FROM snapshot_cache')
        expect(result.stderr).toContain("'trending:week'")
    })

    it('旧键比新键新 → 判定「Worker 没升级」，并点名 wrangler deploy（合并 ≠ 部署）', () => {
        const result = run([
            '--from-json',
            fixture([
                ...NEW_KEYS(1796000000),
                { key: 'trending:24h', updated_at: 1797000000 },
            ]),
        ])

        expect(result.status, result.stderr).toBe(1)
        expect(result.stderr).toContain('Worker 没升级')
        expect(result.stderr).toContain('wrangler deploy')
        expect(result.stderr).toContain('workers/snapshot-refresh')
    })

    it('只有当前版本键 → exit 0', () => {
        const result = run(['--from-json', fixture(NEW_KEYS(1796532021))])

        expect(result.status, result.stderr).toBe(0)
        expect(result.stdout).toContain('部署一致')
        expect(result.stdout).toContain('trending:v2:24h')
    })

    it('只有 v1 键（读写版本号没对齐）→ exit 1，点出两个版本号', () => {
        const result = run([
            '--from-json',
            fixture([
                { key: 'trending:v1:24h', updated_at: 1796000000 },
                { key: 'trending:v1:week', updated_at: 1796000000 },
                { key: 'trending:v1:all', updated_at: 1796000000 },
            ]),
        ])

        expect(result.status, result.stderr).toBe(1)
        expect(result.stderr).toContain('v1')
        expect(result.stderr).toContain('v2')
        expect(result.stderr).toContain('TRENDING_SNAPSHOT_VERSION')
    })

    it('漏写某个周期 → exit 1，并说明该周期会返回空数组', () => {
        const result = run([
            '--from-json',
            fixture(NEW_KEYS(1796532021).filter((row) => row.key !== 'trending:v2:week')),
        ])

        expect(result.status, result.stderr).toBe(1)
        expect(result.stderr).toContain('trending:v2:week')
        expect(result.stderr).toContain('空数组')
    })

    it('DEPLOY-ORDER.md 有一节「合并之后还要做什么」并引用本脚本', () => {
        const doc = fs.readFileSync(DOC, 'utf8')
        expect(doc).toContain('合并之后还要做什么')
        expect(doc).toContain('check-deploy-consistency.mjs')
        // 那句最容易漏的话必须在文档里
        expect(doc).toMatch(/Worker[^\n]*必须[^\n]*wrangler deploy|必须[^\n]*wrangler deploy[^\n]*Worker/)
        // 检查清单里也要有入口，否则文档写了也没人跑
        const checklist = doc.slice(doc.indexOf('## 5. 检查清单'))
        expect(checklist).toContain('check-deploy-consistency.mjs')
    })
})
