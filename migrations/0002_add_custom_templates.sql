-- Migration number: 0002 	 2024-12-15T00:00:00.000Z
--
-- 非破坏性：旧版本这里第一行是 `DROP TABLE IF EXISTS custom_templates;`。
-- 对「表已经存在、但 d1_migrations 里没有 0002（用 schema.sql 建的库、手工建过表、
-- 或从别的库复制过来的数据）」执行迁移时，那一行会把全部自定义模板清空。
--
-- 为什么可以直接改这个历史文件：
--   wrangler 只按文件名记录「哪些迁移应用过」，不校验内容，所以已经应用过 0002 的库
--   不会重跑它，改动对这些库无影响；而尚未应用 0002 的库会拿到这一版安全实现。
--   之后的新迁移只做 IF NOT EXISTS 的幂等收敛（见 0005），不再出现 DROP。
CREATE TABLE IF NOT EXISTS custom_templates (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'grid',
  title TEXT,
  author_ip_hash TEXT,
  config JSON,
  created_at INTEGER DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_custom_templates_created_at ON custom_templates(created_at);
