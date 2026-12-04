-- Migration number: 0006 	 2026-12-04T00:00:00.000Z
--
-- 目的：`/api/save` 匿名可写，网络超时/用户重复点击重试时，旧实现每次都生成新 UUID，
--       同一份存档会被写两次（saves + save_items 双份，污染公开统计）。
--       客户端带上 `Idempotency-Key` 后，服务端用它把重试收敛到同一行 saves。
--
-- 设计
--   * 主键仍是随机 UUID（对外返回的 id），幂等键只做去重，不改主键语义；
--   * 旧客户端不传 key → 列为 NULL，部分唯一索引不约束 NULL，行为不变；
--   * 唯一索引必须用 `WHERE idempotency_key IS NOT NULL`（部分索引），
--     否则所有历史 NULL 行也会被索引，白白占空间。
--
-- 注意：ALTER TABLE ADD COLUMN 在 SQLite 没有 IF NOT EXISTS，这个迁移只能应用一次；
--       wrangler 按文件名记账，正好只会执行一次。
ALTER TABLE saves ADD COLUMN idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_saves_idempotency_key
  ON saves(idempotency_key)
  WHERE idempotency_key IS NOT NULL;
