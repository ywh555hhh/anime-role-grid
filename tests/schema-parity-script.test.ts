// @vitest-environment node
/**
 * `scripts/check-schema-parity.mjs` 的回归守卫
 *
 * 上一轮 `0007` 给 `saves` 加了 `content_hash` 却没同步 `schema.sql`，按 README
 * 「新库只跑 schema.sql」建的库第一次 `/api/save` 就 500。`tests/schema-migration-parity.test.ts`
 * 只在 vitest 里守，改完迁移忘了同步 schema.sql 依然能提交、能部署。
 * 这个脚本给 `npm run check` 一个只依赖 Node 的入口，这里守它的三条行为：
 *   1. 仓库当前是一致状态 → exit 0
 *   2. 故意删掉 schema.sql 里的一列 → exit 1 并**点名**缺哪一列
 *   3. 迁移里出现脚本不认识的 DDL → exit 2（不静默漏看，而不是假装一致）
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const SCRIPT = path.join(ROOT, 'scripts/check-schema-parity.mjs')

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

/** 复制一份仓库的 schema.sql + migrations/ 到临时目录，供「改坏它」用 */
function fixtureRoot(mutateSchema?: (sql: string) => string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oshigrid-schema-'))
    fs.cpSync(path.join(ROOT, 'migrations'), path.join(dir, 'migrations'), { recursive: true })
    const schema = fs.readFileSync(path.join(ROOT, 'schema.sql'), 'utf8')
    fs.writeFileSync(path.join(dir, 'schema.sql'), mutateSchema ? mutateSchema(schema) : schema)
    return dir
}

describe('scripts/check-schema-parity.mjs', () => {
    it('仓库当前一致 → exit 0 并打印统计', () => {
        const result = run([])

        expect(result.status, result.stderr).toBe(0)
        expect(result.stdout).toContain('✓ schema.sql 与 migrations/ 一致')
    })

    it('schema.sql 少一列 → exit 1 且点名缺失的列', () => {
        const dir = fixtureRoot((sql) =>
            // 注意 schema.sql 是 CRLF：`.` 不匹配 `\r`，所以用 `[^\n]*`
            sql.replace(/^\s*content_hash TEXT,[^\n]*\r?\n/m, ''),
        )
        try {
            const result = run(['--root', dir])

            expect(result.status).toBe(1)
            expect(result.stderr).toContain('saves.content_hash')
            expect(result.stderr).toContain('缺少迁移新增的列')
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })

    it('迁移里出现不认识的 DDL → exit 2（不静默跳过）', () => {
        const dir = fixtureRoot()
        fs.appendFileSync(
            path.join(dir, 'migrations', '9999_unknown_ddl.sql'),
            'ALTER TABLE saves RENAME COLUMN referer TO referrer;\n',
        )
        try {
            const result = run(['--root', dir])

            expect(result.status).toBe(2)
            expect(result.stderr).toContain('不认识的 DDL')
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })
})
