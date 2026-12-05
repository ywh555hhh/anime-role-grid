# 上线顺序（快照格式版本变更必读）

> 这份清单是**执行手册**，不是背景说明。凡是改动发布口径 / 快照版本号的上线，
> 照着勾完再宣布上线。今天这批改动（候选级抑制）涉及**两个方向相反**的顺序，
> 弄反了不是「显示旧数据」而是「泄露重新出现」或者「榜直接空掉」。

---

## 0. 这次变了什么（版本号一览）

| 东西 | 常量 / 位置 | 旧 → 新 | 存储 |
| --- | --- | --- | --- |
| 统计快照 | `shared/stats-publish.ts` 的 `STATS_SNAPSHOT_VERSION` | 3 → **4** | D1 `statistics_cache.data` |
| 统计边缘缓存键 | `functions/api/stats/[templateId].ts` | `/v3` → `/v4` | Cache API |
| 热榜快照 | `shared/stats-publish.ts` 的 `TRENDING_SNAPSHOT_VERSION` | 1 → **2**（键 `trending:v2:<period>`） | D1 `snapshot_cache` |
| 热榜边缘缓存键 | `functions/api/trending.ts` | `trending-cache.internal/<period>` → `.../v2/<period>` | Cache API |

**不需要跑迁移**：本轮没有 schema 变化（`其他` 就是普通行/普通候选条目）。
`0007` / `0008` 早已在线上库应用过，`npm run check` 保证 `schema.sql` 与迁移一致。

---

## 1. 顺序（两条，方向相反，不要合并成一步）

### 1.1 统计（`/api/stats`）：**Pages 先，Worker 后**

```
① 部署 Pages（Functions + 前端，同一份构建）      ← 先
② 确认读端已认 v4（见 1.3 的 curl）
③ 部署 / 触发快照 Worker（`POST /refresh`）        ← 后
```

**弄反了会怎样**：Worker 写 v4 → 旧读端不认识 v4（`decodeStatsSnapshot` 返回 null）
→ 把 v4 当「未知版本」**用模板级逻辑重算** → 覆盖回 v3 快照，并且**把 1~2 票的
候选重新发布出去**。旧读端节点越多，这个窗口越长。

> 为什么统计是「读端先」：读端遇到不认识的版本会自己重算（同一条共用 SQL，结果
> 正确）；而 Worker 只会写，旧读端看到新格式就退回旧口径。

### 1.2 热榜（`/api/trending`）：**Worker 先，读端后**

```
① 部署 / 触发快照 Worker（写 trending:v2:*）       ← 先
② 确认三个周期都已写新键（见 1.3 的 SQL/curl）
③ 部署 Pages（热榜读取端 + 前端）                   ← 后
```

**弄反了会怎样**：读端查 `trending:v2:<period>` 查不到 → 返回 `200` + `{results: []}`
（不是 500，但榜是空的，直到 Worker 跑完）。所以热榜的窗口是「空榜」，统计的窗口
是「泄露复活」——后者更严重，两边都不许颠倒。

> 如果一次部署里同时含两者（本轮就是这样）：**先部署 Worker 写热榜新键 → 再部署
> Pages → 最后再触发一次 Worker 跑统计**，或者干脆按 1.1/1.2 各做一遍。宁可多跑
> 一次 `/refresh`（幂等，`INSERT OR REPLACE`）。

### 1.3 每步的验证命令

```bash
# 统计读端是否已经在用 v4：deploy 后随便挑一个模板
curl -sD- "https://oshigrid.me/api/stats/classic?period=all" \
  | grep -i -E "x-stats-source|x-stats-cache|x-stats-suppressed"
#   ROW / COMPUTED 都正常；COMPUTED 说明它刚按新口径重算并写了 v4

# 直方图：D1 里还有多少 v3 快照（部署 Pages 后应该逐步归零，Worker 跑一轮后应全为 v4）
npx wrangler d1 execute anime-grid-db --remote --command \
  "SELECT json_extract(data,'$.v') AS v, COUNT(*) FROM statistics_cache GROUP BY v"

# 热榜新键是否已写（Worker 之后应该有 3 行）
npx wrangler d1 execute anime-grid-db --remote --command \
  "SELECT key, updated_at FROM snapshot_cache WHERE key LIKE 'trending:v2:%'"

# 热榜读端（部署 Pages 之后）：MISS/REFRESH/HIT 都正常，body 非空
curl -s "https://oshigrid.me/api/trending?period=24h" | head -c 400
```

---

## 2. 上线当天盯什么

| 指标 | 位置 | 预期 / 阈值 | 超了怎么办 |
| --- | --- | --- | --- |
| D1 `rows_read`（当日累计） | Cloudflare Dashboard → D1 → `anime-grid-db` → Metrics | 旧快照失效后每个模板**首次访问**都会重算一次；最坏 ≈ 一次全表扫描（线上约 82 万 `save_items` + 6.5 万 `saves`），约占免费额度 500 万行/天的 18%。多数存量模板因 `hash_version = 1` 在模板级就抑制，只跑一条走索引的 `COUNT`，实际更小 | 接近额度就让 Worker 手动 `POST /refresh` 把 top 400 模板先算好（`STATS_MAX_TEMPLATES`），或临时把 `CACHE_TTL_SECONDS` 调大（另开 PR，别现场改） |
| `statistics_cache` 里 `v = 3` 的行数 | 上面 1.3 的 SQL | 部署后单调下降；Worker 跑完一轮应为 0 | 还有大量 v3 → 说明有旧读端节点或旧 Worker 还在写，先排查部署是否真的生效 |
| 热榜响应是否空 | `curl /api/trending?period=24h` | 非空数组（允许只有一条 `其他`） | 空 → 新键没写（Worker 没跑），先触发 `/refresh` 再回滚读端 |
| 5xx | Pages / Worker 日志 | 不应出现新增 5xx | 见第 4 节回滚 |

---

## 3. 部署后必须做的三条冒烟

```bash
# ① 统计：正常模板 200，且不要因为桶而 500
curl -s -o /dev/null -w "%{http_code}\n" "https://oshigrid.me/api/stats/classic?period=all"
# ①b 桶的形状：`其他` 行必须带 other: true、count >= 3（没有桶时这一条查不到，属正常）
curl -s "https://oshigrid.me/api/stats/classic?period=all" \
  | grep -o '{"name":"其他"[^}]*}' || echo "（本模板当前没有 其他 行，正常）"
# ② 热榜：空榜也必须是 200（快照缺失时的既定行为）
curl -s -o /dev/null -w "%{http_code}\n" "https://oshigrid.me/api/trending?period=24h"
# ③ 首页 / 保存（不受本轮影响，但用来确认 Pages 构建没坏）
curl -s -o /dev/null -w "%{http_code}\n" "https://oshigrid.me/"
```

---

## 4. 回滚

### 4.1 只回滚 Pages（前端 + Functions）

- **可以直接回滚，不需要修数据**：旧读端把 v4 快照当「未知版本」→ 重算 → 写回 v3。
  代价是抑制退回**模板级**（1~2 票候选会重新出现），这是回滚的已知后果，要写进
  事故记录。
- 顺序：先回滚 Pages，**再**回滚 Worker（否则新 Worker 写 v4、旧读端又不认识）。

### 4.2 只回滚 Worker

- 统计：旧 Worker 写 v3 → 新读端不认识 v3 → 自己重算（同一条 SQL，结果正确），
  只是每次 ROW miss 多花一次聚合。可接受，但会推高 `rows_read`。
- 热榜：旧 Worker 写 `trending:<period>`，新读端查 `trending:v2:<period>` → **榜变空**。
  所以**不要单独回滚 Worker**；要么两个一起回滚，要么先回滚读端。

### 4.3 回滚后要清的缓存

```bash
# 边缘缓存键都带版本号，回滚后旧版本的条目会重新被命中，不需要手工清；
# 但要确认没有「回滚后仍旧口径」的残留条目：回滚期间 CPU/IO 正常即可。
# 若确认要强制清空：Cloudflare Dashboard → Caching → Purge Everything（影响全站，慎用）
```

---

## 5. 检查清单（上线前复制到 issue / PR 评论逐条勾）

- [ ] `npm run build` 绿
- [ ] `npx vitest run` 全绿
- [ ] `npm run check` 绿（schema 与迁移一致）
- [ ] `git log --oneline origin/master..HEAD` 里的改动都在测试覆盖内（新增口径有反向守卫）
- [ ] 热榜：Worker 已跑、`trending:v2:*` 三行都在
- [ ] Pages 部署完成，`/api/stats/*` 返回 `X-Stats-Source: ROW|COMPUTED`
- [ ] 统计：Worker 已跑一轮（或接受首波按需重算）
- [ ] `statistics_cache` 里 `v = 3` 的行数在下降
- [ ] D1 `rows_read` 当日累计 < 300 万（留出余量）
- [ ] 冒烟三条 200
- [ ] `其他` 行带 `other: true`、`count >= 3`（无桶时为空，正常）；取舍见 `docs/CANDIDATE-BUCKET-RISK.md`
- [ ] 回滚负责人 / 回滚命令已确认（第 4 节）
