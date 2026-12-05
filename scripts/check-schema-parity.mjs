#!/usr/bin/env node
/**
 * schema.sql 与 migrations/ 的一致性检查
 * =====================================
 *
 * 为什么需要独立脚本（已有 `tests/schema-migration-parity.test.ts`）：
 * 上一轮就是这里漏了一列 —— `0007` 给 `saves` 加了 `content_hash`，`schema.sql`
 * 没跟着改，于是按 README「新库只跑 schema.sql」建的库第一次 `/api/save` 就
 * `table saves has no column named content_hash`（500）。测试只能在 `vitest`
 * 里发现，`npm run check` 这类"提交前顺手跑一遍"的入口缺一条，改完迁移忘了同步
 * schema.sql 依然能一路走到部署。这个脚本给 CI/本地一个只依赖 Node 的入口。
 *
 * 做法（两条路，最终结构必须相等）：
 *   A. 新库路线：直接执行 `schema.sql`
 *   B. 老库路线：先把 `schema.sql` 反向去掉所有迁移新增物得到「基表」，再按文件名
 *      顺序回放 `migrations/*.sql`
 * 然后比对两张库的 `PRAGMA table_info`（列名/类型/NOT NULL）与索引集合。
 * 「基表」是在脚本里推导出来的，不在仓库里手抄一份旧 schema，所以不会腐化。
 *
 * 用法：
 *   node scripts/check-schema-parity.mjs            # 检查仓库根目录
 *   node scripts/check-schema-parity.mjs --root DIR # 检查 DIR 下的 schema.sql + migrations/
 *
 * 退出码：0 = 一致；1 = 不一致（打印缺哪张表/哪一列/哪个索引）；2 = 环境问题。
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

function parseArgs(argv) {
    const args = { root: DEFAULT_ROOT }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--root') {
            const value = argv[++i]
            if (!value) fail('--root 需要一个目录参数', 2)
            args.root = path.resolve(value)
        } else if (arg === '--help' || arg === '-h') {
            console.log('用法: node scripts/check-schema-parity.mjs [--root DIR]')
            process.exit(0)
        } else {
            fail(`未知参数: ${arg}`, 2)
        }
    }
    return args
}

function fail(message, code) {
    console.error(`✗ ${message}`)
    process.exit(code)
}

/** 去掉 `--` 行注释后按 `;` 切分（本项目 SQL 里没有含分号的字符串字面量）。 */
function statements(source) {
    return source
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/--.*$/, ''))
        .join('\n')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
}

function execAll(db, source) {
    for (const stmt of statements(source)) db.exec(stmt)
}

/**
 * 迁移文件里的 DDL 归约成「新增了什么」。
 * 本项目迁移只用这几种：CREATE TABLE / ALTER TABLE … ADD COLUMN / CREATE INDEX。
 * 出现别的 DDL（DROP、RENAME、ADD CONSTRAINT…）时直接报错，避免脚本默默漏看。
 */
function artifactsOf(source, name) {
    const clean = statements(source).join(';\n')
    const columns = [...clean.matchAll(/alter\s+table\s+(\w+)\s+add\s+column\s+(\w+)/gi)].map((m) => ({
        table: m[1],
        column: m[2],
    }))
    const tables = [...clean.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(\w+)/gi)].map((m) => m[1])
    const indexes = [...clean.matchAll(/create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?(\w+)/gi)].map(
        (m) => m[1],
    )

    // 归约的完备性：把所有已识别的片段抹掉，剩下的如果还有 ALTER/CREATE，
    // 说明出现了脚本不认识的 DDL，必须让它失败而不是当作没看见。
    let rest = clean
    rest = rest.replace(/alter\s+table\s+\w+\s+add\s+column\s+\w+\s+[^;]*/gi, '')
    rest = rest.replace(/create\s+table\s+(?:if\s+not\s+exists\s+)?\w+\s*\([^;]*\)/gi, '')
    rest = rest.replace(/create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?\w+\s+on\s+[^;]*/gi, '')
    if (/\b(alter|create|drop|rename)\b/i.test(rest)) {
        const leftover = rest.trim().slice(0, 200)
        fail(`migrations/${name} 里有 check-schema-parity.mjs 不认识的 DDL，请先扩展脚本:\n${leftover}`, 2)
    }

    return { name, columns, tables, indexes }
}

function tableNames(db) {
    return db
        .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all()
        .map((row) => String(row.name))
}

function indexNames(db) {
    return db
        .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all()
        .map((row) => String(row.name))
}

/** 列名 + 类型 + NOT NULL；比较前排序（列序不承载语义，DROP/ADD 会重排）。 */
function columnsOf(db, table) {
    return db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row) => `${String(row.name)}:${String(row.type)}:${Number(row.notnull)}`)
        .sort()
}

function shapeOf(db) {
    return Object.fromEntries(tableNames(db).map((table) => [table, columnsOf(db, table)]))
}

function main() {
    const { root } = parseArgs(process.argv.slice(2))
    const schemaPath = path.join(root, 'schema.sql')
    const migrationsDir = path.join(root, 'migrations')

    if (!fs.existsSync(schemaPath)) fail(`找不到 ${schemaPath}`, 2)
    if (!fs.existsSync(migrationsDir)) fail(`找不到 ${migrationsDir}`, 2)

    const schemaSql = fs.readFileSync(schemaPath, 'utf8')
    const migrations = fs
        .readdirSync(migrationsDir)
        .filter((name) => name.endsWith('.sql'))
        .sort()
    if (migrations.length === 0) fail(`${migrationsDir} 里没有 .sql 迁移`, 2)

    const artifacts = migrations.map((name) =>
        artifactsOf(fs.readFileSync(path.join(migrationsDir, name), 'utf8'), name),
    )

    // A. 新库路线：只跑 schema.sql
    const fromSchema = new DatabaseSync(':memory:')
    execAll(fromSchema, schemaSql)

    // 0) 精确报出「迁移新增了但 schema.sql 没有」的列（最有用的失败信息）
    const missingColumns = artifacts
        .flatMap((a) => a.columns)
        .filter(({ table, column }) => !columnsOf(fromSchema, table).some((c) => c.startsWith(`${column}:`)))
        .map(({ table, column }) => `${table}.${column}`)

    // B. 老库路线：schema.sql 反向去掉迁移新增物 = 基表，再回放全部迁移
    const replay = new DatabaseSync(':memory:')
    execAll(replay, schemaSql)
    for (const artifact of artifacts) {
        for (const index of artifact.indexes) replay.exec(`DROP INDEX IF EXISTS ${index}`)
        for (const table of artifact.tables) replay.exec(`DROP TABLE IF EXISTS ${table}`)
        for (const { table, column } of artifact.columns) {
            const has = columnsOf(replay, table).some((c) => c.startsWith(`${column}:`))
            if (has) replay.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`)
        }
    }
    for (const name of migrations) execAll(replay, fs.readFileSync(path.join(migrationsDir, name), 'utf8'))

    const schemaShape = shapeOf(fromSchema)
    const replayShape = shapeOf(replay)

    const problems = []
    if (missingColumns.length > 0) {
        problems.push(`schema.sql 缺少迁移新增的列（按 README 建的新库会直接运行时报错）:\n  - ${missingColumns.join('\n  - ')}`)
    }

    const allTables = [...new Set([...Object.keys(schemaShape), ...Object.keys(replayShape)])].sort()
    for (const table of allTables) {
        const a = schemaShape[table]
        const b = replayShape[table]
        if (!a) {
            problems.push(`schema.sql 缺少表 ${table}（迁移创建了它）`)
            continue
        }
        if (!b) {
            problems.push(`schema.sql 有表 ${table}，但「基表 + 全部迁移」里没有（迁移被删了？）`)
            continue
        }
        const onlySchema = a.filter((c) => !b.includes(c))
        const onlyReplay = b.filter((c) => !a.includes(c))
        for (const col of onlySchema) problems.push(`表 ${table} 多出列 ${col}（schema.sql 有，迁移没建）`)
        for (const col of onlyReplay) problems.push(`表 ${table} 缺少列 ${col}（迁移建了，schema.sql 没写）`)
    }

    const schemaIndexes = indexNames(fromSchema)
    const replayIndexes = indexNames(replay)
    for (const index of replayIndexes.filter((i) => !schemaIndexes.includes(i))) {
        problems.push(`schema.sql 缺少索引 ${index}（迁移创建了它）`)
    }
    for (const index of schemaIndexes.filter((i) => !replayIndexes.includes(i))) {
        problems.push(`schema.sql 多出索引 ${index}（迁移里没有）`)
    }

    if (problems.length > 0) {
        console.error(`✗ schema.sql 与 migrations/ 不一致（检查了 ${migrations.length} 个迁移）:\n`)
        for (const problem of problems) console.error(`  • ${problem}`)
        console.error('\n修法：把迁移里的最终结构同步进 schema.sql（它是「基表 + 全部迁移」的最终形态）。')
        process.exit(1)
    }

    const columnCount = Object.values(schemaShape).reduce((sum, cols) => sum + cols.length, 0)
    console.log(
        `✓ schema.sql 与 migrations/ 一致：${migrations.length} 个迁移、${allTables.length} 张表、${columnCount} 列、${schemaIndexes.length} 个索引`,
    )
}

try {
    main()
} catch (error) {
    console.error(error)
    fail(`检查失败: ${error instanceof Error ? error.message : String(error)}`, 2)
}
