// @vitest-environment node
/**
 * `scripts/diagnose-trending.mjs` 的回归守卫（分队列 k 版）
 *
 * 它要回答的是「热榜为什么空」，而三种状态的处置完全不同：数据不足要等、
 * 口径不一致要部署、正常不要动。判错会让人白跑一次 2.73M rows_read 的
 * `/refresh`，或者让真正的部署问题挂着。
 *
 * 这里钉住：
 *   1. 五个数（候选总数 / v1 达标 / v2 达标 / max 发布线 / character 口径）来自
 *      同一条 SQL，且判据是 `max(u1,u2)`，**不是 u1+u2**
 *   2. 四种结论：只有其他桶 / 有达标候选但快照没写 / 缺键 / 正常
 *   3. SQL 从 saves 侧 `CROSS JOIN` 驱动（成本可解释），并打印 rows_read
 *   4. 超预算（2M）必须 exit 2
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
// @ts-expect-error -- 纯 JS 脚本，没有类型声明
import {
    DIAGNOSE_COUNTS_SQL,
    DIAGNOSE_ROWS_BUDGET,
    DIAGNOSE_SNAPSHOTS_SQL,
    diagnose,
} from '../scripts/diagnose-trending.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const SCRIPT = path.join(ROOT, 'scripts/diagnose-trending.mjs')

/** 2026-12-06 人工核对的那组数（1.42M rows_read 的查询） */
const counts = (over: Partial<Record<string, number>> = {}) => ({
    total_candidates: 29_778,
    v1_ok: 12_880,
    v2_ok: 0,
    max_ok: 12_880,
    char_max_ok: 12_880,
    ...over,
})

const snapshot = (period: string, items: Array<Record<string, unknown>>, version = 2) => ({
    key: `trending:v${version}:${period}`,
    data: JSON.stringify(items),
})

const allSnapshots = (items: Array<Record<string, unknown>>) =>
    (['24h', 'week', 'all'] as const).map((period) => snapshot(period, items))

function input(over: {
    counts?: ReturnType<typeof counts>
    snapshots?: Array<{ key: string; data: string }>
    countsRowsRead?: number
    snapshotsRowsRead?: number
}) {
    return {
        counts: over.counts ?? counts(),
        countsRowsRead: over.countsRowsRead ?? 1_420_000,
        snapshots: over.snapshots ?? allSnapshots([{ name: '其他', count: 43, other: true }]),
        snapshotsRowsRead: over.snapshotsRowsRead ?? 8,
    }
}

const tmpFiles: string[] = []
afterAll(() => {
    for (const file of tmpFiles) fs.rmSync(file, { force: true })
})

function writeFixture(payload: unknown): string {
    const file = path.join(
        fs.mkdtempSync(path.join(os.tmpdir(), 'oshigrid-diagnose-')),
        'diagnose.json',
    )
    fs.writeFileSync(file, JSON.stringify(payload))
    tmpFiles.push(file)
    return file
}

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

describe('diagnose-trending 的判据', () => {
    it('部署前的现状（12,880 达标，但快照只有「其他」）→ 口径不一致，指向部署 Worker', () => {
        const verdict = diagnose(input({}), 2)

        expect(verdict.status).toBe('mismatch')
        expect(verdict.headline).toContain('没有具名行')
        expect(verdict.actions.join('\n')).toContain('wrangler deploy')
    })

    it('分队列 max 也达不到 k（全 0）→ 数据不足，不是故障', () => {
        const verdict = diagnose(
            input({
                counts: counts({ total_candidates: 100, v1_ok: 0, v2_ok: 0, max_ok: 0, char_max_ok: 0 }),
            }),
            2,
        )

        expect(verdict.status).toBe('insufficient')
        expect(verdict.conclusion).toContain('只有「其他」合并桶')
        // 不能把人指去跑 /refresh（那会白烧 2.73M 行）
        expect(verdict.actions.join('\n')).not.toContain('/refresh')
    })

    it('v1 与 v2 各自不足 k、相加才够 → 仍判数据不足（不许把两列相加）', () => {
        const verdict = diagnose(
            input({
                counts: counts({ total_candidates: 100, v1_ok: 0, v2_ok: 0, max_ok: 0, char_max_ok: 0 }),
                snapshots: allSnapshots([]),
            }),
            2,
        )

        expect(verdict.status).toBe('insufficient')
    })

    it('缺 trending:v2:week → 口径不一致，点名缺的键', () => {
        const verdict = diagnose(
            input({
                snapshots: allSnapshots([]).filter((row) => row.key !== 'trending:v2:week'),
            }),
            2,
        )

        expect(verdict.status).toBe('mismatch')
        expect(verdict.conclusion).toContain('trending:v2:week')
    })

    it('快照前缀是别的版本 → 口径不一致', () => {
        const verdict = diagnose(
            input({ snapshots: (['24h', 'week', 'all'] as const).map((p) => snapshot(p, [], 1)) }),
            2,
        )

        expect(verdict.status).toBe('mismatch')
        expect(verdict.headline).toContain('版本前缀')
    })

    it('有具名行 → 正常', () => {
        const verdict = diagnose(
            input({ snapshots: allSnapshots([{ name: '角色A', id: 1, count: 3 }]) }),
            2,
        )

        expect(verdict.status).toBe('ok')
        expect(verdict.headline).toBe('正常')
    })
})

describe('diagnose-trending 的成本红线与命令输出', () => {
    it('SQL 分队列取 max、从 saves 侧 CROSS JOIN 驱动', () => {
        expect(DIAGNOSE_COUNTS_SQL).toContain('MAX(u1, u2) >= 3')
        // 反向：不允许出现「u1 + u2」这种跨队列相加
        expect(DIAGNOSE_COUNTS_SQL).not.toMatch(/u1\s*\+\s*u2|u2\s*\+\s*u1/)
        expect(DIAGNOSE_COUNTS_SQL).toContain('FROM saves s')
        expect(DIAGNOSE_COUNTS_SQL).toContain('CROSS JOIN save_items si')
        expect(DIAGNOSE_COUNTS_SQL).toContain("cat = 'character'")
        expect(DIAGNOSE_SNAPSHOTS_SQL).toContain('snapshot_cache')
        expect(DIAGNOSE_ROWS_BUDGET).toBe(2_000_000)
    })

    it('一条命令打印五个数与 rows_read（离线 fixture）', () => {
        const fixture = writeFixture({
            counts: { results: [counts()], meta: { rows_read: 1_420_000 } },
            snapshots: {
                results: allSnapshots([{ name: '其他', count: 43, other: true }]),
                meta: { rows_read: 8 },
            },
        })
        const result = run(['--from-json', fixture])

        expect(result.status, result.stderr).toBe(1)
        expect(result.stdout).toContain('有实体 id 的候选总数')
        expect(result.stdout).toContain('v1 独立用户 >= 3 的候选')
        expect(result.stdout).toContain('v2 独立用户 >= 3 的候选')
        expect(result.stdout).toContain('max(v1, v2) >= 3 的候选（发布线）')
        expect(result.stdout).toContain('character 口径')
        expect(result.stdout).toContain('其他桶票数')
        expect(result.stdout).toContain('rows_read')
        expect(result.stdout).toContain('1420008')
    })

    it('rows_read 超 2M → exit 2（自证命令也不许在循环里跑）', () => {
        const fixture = writeFixture({
            counts: { results: [counts()], meta: { rows_read: 1_900_000 } },
            snapshots: {
                results: allSnapshots([]),
                meta: { rows_read: 200_000 },
            },
        })
        const result = run(['--from-json', fixture])

        expect(result.status).toBe(2)
        expect(result.stderr).toContain('超过单次诊断预算')
    })
})
