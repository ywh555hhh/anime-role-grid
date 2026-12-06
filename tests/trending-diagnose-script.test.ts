// @vitest-environment node
/**
 * `scripts/diagnose-trending.mjs` 的回归守卫
 *
 * 它要回答的是「热榜为什么空」，而线上三种状态（数据不足 / 口径不一致 / 正常）
 * 的处置完全不同：数据不足要等、口径不一致要部署、正常不要动。judgement 写错
 * 会让人去跑一次 2.73M rows_read 的 /refresh，或者反过来让真正的部署问题挂着。
 *
 * 这里钉住：
 *   1. 四种结论的判据（只有其他桶 / 有达标候选但快照没写 / 缺键 / 正常）
 *   2. SQL 的成本红线：从 v2 saves 侧 `CROSS JOIN` 驱动，绝不整表扫 `save_items`
 *   3. 超预算（200k rows_read）必须 exit 2，而不是默默跑完
 *   4. 输出里必须有那四个数与 rows_read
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

const counts = (over: Partial<Record<string, number>> = {}) => ({
    v2_saves: 48,
    v2_templates: 21,
    k3_templates: 1,
    k3_candidates: 0,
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
        countsRowsRead: over.countsRowsRead ?? 65_997,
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
    it('线上现状（k3 候选 0、只有「其他」桶）→ 数据不足，不是故障', () => {
        const verdict = diagnose(input({}), 2)

        expect(verdict.status).toBe('insufficient')
        expect(verdict.conclusion).toContain('48')
        expect(verdict.conclusion).toContain('21')
        expect(verdict.conclusion).toContain('只有「其他」合并桶')
        // 不能把人指去跑 /refresh（那会白烧 2.73M 行）
        expect(verdict.actions.join('\n')).not.toContain('/refresh')
    })

    it('有达标候选但快照里具名行为 0 → 口径不一致，指向 /refresh', () => {
        const verdict = diagnose(input({ counts: counts({ k3_candidates: 4 }) }), 2)

        expect(verdict.status).toBe('mismatch')
        expect(verdict.headline).toContain('没有具名行')
        expect(verdict.actions.join('\n')).toContain('/refresh')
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
            input({
                counts: counts({ k3_candidates: 2 }),
                snapshots: allSnapshots([{ name: '角色A', id: 1, count: 3 }]),
            }),
            2,
        )

        expect(verdict.status).toBe('ok')
        expect(verdict.headline).toBe('正常')
    })
})

describe('diagnose-trending 的成本红线与命令输出', () => {
    it('SQL 只从 v2 saves 驱动 save_items（CROSS JOIN 锁顺序），不整表扫', () => {
        expect(DIAGNOSE_COUNTS_SQL).toContain('s.hash_version = 2')
        expect(DIAGNOSE_COUNTS_SQL).toContain('FROM v2 CROSS JOIN save_items si')
        expect(DIAGNOSE_COUNTS_SQL).toContain('si.save_id = v2.id')
        // 反向：不允许出现「先扫 save_items 再 join saves」的写法
        expect(DIAGNOSE_COUNTS_SQL).not.toMatch(/FROM\s+save_items\s+si\s*\n?\s*JOIN\s+saves/)
        expect(DIAGNOSE_SNAPSHOTS_SQL).toContain('snapshot_cache')
        expect(DIAGNOSE_ROWS_BUDGET).toBe(200_000)
    })

    it('一条命令打印四个数与 rows_read（离线 fixture）', () => {
        const fixture = writeFixture({
            counts: { results: [counts()], meta: { rows_read: 65_997 } },
            snapshots: {
                results: allSnapshots([{ name: '其他', count: 43, other: true }]),
                meta: { rows_read: 8 },
            },
        })
        const result = run(['--from-json', fixture])

        expect(result.status, result.stderr).toBe(0)
        expect(result.stdout).toContain('v2 存档数')
        expect(result.stdout).toContain('达 k=3 的模板数')
        expect(result.stdout).toContain('达 k=3 且 bangumi_id > 0 的候选数')
        expect(result.stdout).toContain('rows_read')
        expect(result.stdout).toContain('66005')
        expect(result.stdout).toContain('数据不足')
    })

    it('rows_read 超 200k → exit 2（先别把免费额度烧穿）', () => {
        const fixture = writeFixture({
            counts: { results: [counts()], meta: { rows_read: 190_000 } },
            snapshots: {
                results: allSnapshots([]),
                meta: { rows_read: 20_000 },
            },
        })
        const result = run(['--from-json', fixture])

        expect(result.status).toBe(2)
        expect(result.stderr).toContain('超过单次诊断预算')
    })
})
