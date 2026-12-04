// @vitest-environment node
/**
 * migrations/ 必须是非破坏性的（D1 里有真实用户数据，删了没有备份）
 *
 * 背景：`migrations/0002_add_custom_templates.sql` 原本第一行是
 * `DROP TABLE IF EXISTS custom_templates;`。对「表已存在、但 d1_migrations 里没有
 * 0002」的库（schema.sql 建库、手工建表、从别处导入）执行迁移时，会清空全部自定义模板。
 *
 * 这里用 @libsql/client 的内存库（不连真库）回放迁移 SQL：
 *   1. 库里有数据时应用 0002 → 数据必须还在
 *   2. 0002 / 0005 重复执行 → 不报错（IF NOT EXISTS 幂等）
 *   3. 全新库：0002 + 0005 建出与预期一致的表结构
 *   4. 静态守卫：migrations/*.sql 里不允许出现 DROP TABLE
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient, type Client } from '@libsql/client'

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url))
const readMigration = (name: string) => fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8')

/** 去掉 `--` 行注释后按 `;` 切分（migrations 里没有含分号的字符串字面量）。 */
function statements(source: string): string[] {
    return source
        .replace(/\r\n?/g, '\n') // 老迁移文件是 CRLF，JS 的 `.` 不匹配 \r，先归一
        .split('\n')
        .map((line) => line.replace(/--.*$/, ''))
        .join('\n')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
}

async function apply(db: Client, source: string): Promise<void> {
    for (const stmt of statements(source)) await db.execute(stmt)
}

async function countTemplates(db: Client): Promise<number> {
    const rs = await db.execute('SELECT COUNT(*) AS n FROM custom_templates')
    return Number(rs.rows[0]?.n ?? -1)
}

async function hasIndex(db: Client, name: string): Promise<boolean> {
    const rs = await db.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?", [name])
    return rs.rows.length === 1
}

/** 模拟「已经用 schema.sql 建过表、里面已有用户模板」的库。 */
async function seedExistingTable(db: Client): Promise<void> {
    await db.execute(`
        CREATE TABLE custom_templates (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL DEFAULT 'grid',
          title TEXT,
          author_ip_hash TEXT,
          config JSON,
          created_at INTEGER DEFAULT (strftime('%s', 'now'))
        )
    `)
    await db.execute('CREATE INDEX idx_custom_templates_created_at ON custom_templates(created_at)')
    await db.execute(
        "INSERT INTO custom_templates (id, type, title, author_ip_hash, config) VALUES ('keep-me-1', 'grid', '我的本命', 'h1', '{\"cols\":6}')",
    )
    await db.execute(
        "INSERT INTO custom_templates (id, type, title, author_ip_hash, config) VALUES ('keep-me-2', 'list', '群友模板', 'h2', '{\"cols\":3}')",
    )
}

describe('migrations 非破坏性', () => {
    it('已存在且有数据的 custom_templates：应用 0002 后数据一条不少', async () => {
        const db = createClient({ url: ':memory:' })
        try {
            await seedExistingTable(db)
            expect(await countTemplates(db)).toBe(2)

            await apply(db, readMigration('0002_add_custom_templates.sql'))

            expect(await countTemplates(db)).toBe(2)
            const rs = await db.execute("SELECT title, config FROM custom_templates ORDER BY id")
            expect(rs.rows.map((r) => r.title)).toEqual(['我的本命', '群友模板'])
            expect(rs.rows[0]?.config).toBe('{"cols":6}')
            expect(await hasIndex(db, 'idx_custom_templates_created_at')).toBe(true)
        } finally {
            db.close()
        }
    })

    it('0002 重复执行不报错（幂等）', async () => {
        const db = createClient({ url: ':memory:' })
        try {
            await seedExistingTable(db)
            const sql = readMigration('0002_add_custom_templates.sql')
            await apply(db, sql)
            await expect(apply(db, sql)).resolves.toBeUndefined()
            expect(await countTemplates(db)).toBe(2)
        } finally {
            db.close()
        }
    })

    it('补偿迁移 0005 在已有数据上幂等：重复执行不删数据、不报错', async () => {
        const db = createClient({ url: ':memory:' })
        try {
            await seedExistingTable(db)
            const sql0005 = readMigration('0005_guard_custom_templates.sql')
            await apply(db, sql0005)
            await expect(apply(db, sql0005)).resolves.toBeUndefined()
            expect(await countTemplates(db)).toBe(2)
            expect(await hasIndex(db, 'idx_custom_templates_created_at')).toBe(true)
        } finally {
            db.close()
        }
    })

    it('全新库：0002 + 0005 建出预期的表结构', async () => {
        const db = createClient({ url: ':memory:' })
        try {
            await apply(db, readMigration('0002_add_custom_templates.sql'))
            await apply(db, readMigration('0005_guard_custom_templates.sql'))

            const info = await db.execute('PRAGMA table_info(custom_templates)')
            const columns = info.rows.map((r) => String(r.name))
            expect(columns).toEqual(['id', 'type', 'title', 'author_ip_hash', 'config', 'created_at'])

            await db.execute(
                "INSERT INTO custom_templates (id, type, title, author_ip_hash, config) VALUES ('fresh', 'grid', '新模板', 'h3', '{}')",
            )
            expect(await countTemplates(db)).toBe(1)
            expect(await hasIndex(db, 'idx_custom_templates_created_at')).toBe(true)
        } finally {
            db.close()
        }
    })

    it('migrations/*.sql 里不允许出现 DROP TABLE（防止破坏性 DDL 回归）', () => {
        const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'))
        expect(files.length).toBeGreaterThan(0)

        // 只看可执行的 SQL；注释里提到 DROP TABLE 是说明文字，不算违规。
        const offenders = files.filter((f) => statements(readMigration(f)).some((s) => /DROP\s+TABLE/i.test(s)))
        expect(offenders).toEqual([])
    })
})
