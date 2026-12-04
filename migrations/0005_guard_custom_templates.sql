-- Migration number: 0005 	 2026-12-04T00:00:00.000Z
--
-- 目的：把 custom_templates 的状态在所有库上收敛到「安全的一侧」，且不再删任何数据。
--
-- 背景
--   0002 最初是「DROP TABLE IF EXISTS + CREATE TABLE」。在已经有 custom_templates
--   数据、但迁移记录里没有 0002 的库上（schema.sql 建库 / 手工建表 / 从别处导入），
--   应用迁移会直接清空全部自定义模板。0002 已改成 IF NOT EXISTS（写入历史也保留），
--   但不改历史文件的原则仍然要遵守，所以这里追加一条迁移：
--     * 迁移一旦在某个库上应用过就不会重跑（wrangler 只按文件名记账），
--       后续修正只能靠**新文件**触达那些库；
--     * 历史文件保持可追溯（0002 曾经是破坏性写法，这个事实留在 git 历史里）。
--
-- 本迁移只使用 IF NOT EXISTS，重复执行是空操作：
--   表已存在（含数据）→ 不动；表不存在 → 补建；索引缺失 → 补建。
--
-- 注意：它无法找回被旧版 0002 删掉的数据（没有备份就找不回来）。
--       它保证的是「从此以后执行迁移不会再删除 custom_templates 的数据」。
CREATE TABLE IF NOT EXISTS custom_templates (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT 'grid',
  title TEXT,
  author_ip_hash TEXT,
  config JSON,
  created_at INTEGER DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_custom_templates_created_at ON custom_templates(created_at);
