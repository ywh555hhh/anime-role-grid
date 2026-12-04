// @vitest-environment node
/**
 * schema.sql 必须等于「基表 + 全部 migrations」的最终形态
 *
 * 背景：`/api/save` 的 INSERT 有 8 列，其中 `content_hash` 是 0007 加的，但
 * schema.sql 一直没补。README 仍教新库先跑 `schema.sql`，于是刚建的库第一次保存就
 * `table saves has no column named content_hash`（500）。FakeDb 测试测不出缺列，
 * 因为 FakeDb 不校验真实表结构。
 *
 * 这个文件用 node:sqlite 内存库（不连真库）守住：
 *   1. 每条迁移 `ALTER TABLE … ADD COLUMN` 的列，schema.sql 的对应表里都必须有；
 *   2. 从 schema.sql 建库后，能直接执行 save.ts 里那条真实 INSERT；
 *   3. schema.sql 的列集合与「从基表依次回放 migrations」完全一致
 *      （基表由 schema.sql 去掉迁移新增物后得到，避免在测试里手抄一份旧 schema）。
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const MIGRATIONS_DIR = path.join(ROOT, 'migrations')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const SCHEMA_SQL = read('schema.sql')
const MIGRATIONS = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()

/** 去掉 `--` 行注释后按 `;` 切分（本项目 SQL 里没有含分号的字符串字面量）。 */
function statements(source: string): string[] {
    return source
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/--.*$/, ''))
        .join('\n')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
}

function execAll(db: DatabaseSync, source: string): void {
    for (const stmt of statements(source)) db.exec(stmt)
}

interface MigrationArtifacts {
    columns: { table: string; column: string }[]
    tables: string[]
    indexes: string[]
}

/** 从迁移文件里抽出它新增的列 / 表 / 索引（本项目迁移只用这几种 DDL）。 */
function artifactsOf(source: string): MigrationArtifacts {
    const clean = statements(source).join(';\n')
    const columns = [...clean.matchAll(/alter\s+table\s+(\w+)\s+add\s+column\s+(\w+)/gi)].map((m) => ({
        table: m[1],
        column: m[2],
    }))
    const tables = [...clean.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(\w+)/gi)].map((m) => m[1])
    const indexes = [...clean.matchAll(/create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?(\w+)/gi)].map(
        (m) => m[1],
    )
    return { columns, tables, indexes }
}

const ARTIFACTS = MIGRATIONS.map((name) => ({ name, ...artifactsOf(read(`migrations/${name}`)) }))

function tableNames(db: DatabaseSync): string[] {
    return db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((row) => String(row.name))
}

function indexNames(db: DatabaseSync): string[] {
    return db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((row) => String(row.name))
}

/** 列名 + 类型 + NOT NULL；比较前排序（SQLite DROP COLUMN 会重排，列序不承载语义）。 */
function columnsOf(db: DatabaseSync, table: string): string[] {
    return db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row) => `${String(row.name)}:${String(row.type)}:${Number(row.notnull)}`)
        .sort()
}

function shapeOf(db: DatabaseSync): Record<string, string[]> {
    return Object.fromEntries(tableNames(db).map((table) => [table, columnsOf(db, table)]))
}

/**
 * 「基表」= schema.sql 建好后再反向去掉所有迁移新增物。
 * 这样回放 migrations 时，0001 里没有 IF NOT EXISTS 的 CREATE INDEX 也能成功。
 */
function buildBaseDatabase(): DatabaseSync {
    const db = new DatabaseSync(':memory:')
    execAll(db, SCHEMA_SQL)
    for (const artifact of ARTIFACTS) {
        for (const index of artifact.indexes) db.exec(`DROP INDEX IF EXISTS ${index}`)
        for (const table of artifact.tables) db.exec(`DROP TABLE IF EXISTS ${table}`)
        for (const { table, column } of artifact.columns) {
            const has = columnsOf(db, table).some((col) => col.startsWith(`${column}:`))
            if (has) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`)
        }
    }
    return db
}

describe('schema.sql 与 migrations 一致', () => {
    it('每条迁移新增的列都写进了 schema.sql', () => {
        // 扫描本身要有产出，否则这条用例会空转通过
        expect(MIGRATIONS.length).toBeGreaterThan(0)
        const added = ARTIFACTS.flatMap((a) => a.columns)
        expect(added.length).toBeGreaterThan(0)
        // 本用例要防的那个具体缺列，单独点出来，失败信息才直白
        expect(added).toContainEqual({ table: 'saves', column: 'content_hash' })

        const db = new DatabaseSync(':memory:')
        execAll(db, SCHEMA_SQL)
        const missing = added
            .filter(({ table, column }) => !columnsOf(db, table).some((col) => col.startsWith(`${column}:`)))
            .map(({ table, column }) => `${table}.${column}`)
        expect(missing, 'schema.sql 缺少迁移新增的列（新库会直接 500）').toEqual([])
    })

    it('从 schema.sql 建库能执行 save.ts 的真实 INSERT', () => {
        const db = new DatabaseSync(':memory:')
        execAll(db, SCHEMA_SQL)

        const insert = /INSERT INTO saves \([^)]+\) VALUES \([^)]+\)/i.exec(read('functions/api/save.ts'))
        expect(insert, 'functions/api/save.ts 里的 saves INSERT 没找到').not.toBeNull()
        const columnList = /\(([^)]+)\)/.exec(insert![0])![1]
        const columns = columnList.split(',').map((c) => c.trim())
        expect(columns).toContain('content_hash')

        const values: Record<string, unknown> = {
            id: 'save-schema-parity',
            template_id: 'sixxy',
            custom_title: '我的本命',
            user_hash: 'oshigrid:ip:save:0123456789abcdef',
            device_type: 'mobile',
            referer: 'tieba.baidu.com',
            idempotency_key: 'idem-schema-parity',
            content_hash: 'sha256-schema-parity',
            // 0008 的列带 NOT NULL DEFAULT 1：不登记就会以 NULL 绑定失败
            hash_version: 2,
        }
        // 未登记的列给 NULL：真加了 NOT NULL 的新列时这里会失败，提醒同步测试
        const bound = columns.map((column) => (column in values ? values[column] : null))
        db.prepare(insert![0]).run(...bound)

        const row = db.prepare('SELECT content_hash FROM saves WHERE id = ?').get('save-schema-parity')
        expect(row?.content_hash).toBe('sha256-schema-parity')
    })

    it('schema.sql 的列集合与迁移回放结果一致', () => {
        const fromSchema = new DatabaseSync(':memory:')
        execAll(fromSchema, SCHEMA_SQL)

        const replay = buildBaseDatabase()
        for (const name of MIGRATIONS) execAll(replay, read(`migrations/${name}`))

        expect(shapeOf(replay), 'schema.sql 与「基表 + 全部迁移」的表/列不一致').toEqual(shapeOf(fromSchema))
        expect(indexNames(replay)).toEqual(indexNames(fromSchema))
    })
})
