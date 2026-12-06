# 上线顺序（快照格式版本变更必读）

> 这份清单是**执行手册**，不是背景说明。凡是改动发布口径 / 快照版本号的上线，
> 照着勾完再宣布上线。今天这批改动（候选级抑制）涉及**两个方向相反**的顺序，
> 弄反了不是「显示旧数据」而是「泄露重新出现」或者「榜直接空掉」。

---

## 上线前必须由人确认的 4 条（**逐条签字，不是说明**）

> 这四条是「上线这个代价你能不能接受」的选择题，不是技术步骤。四项都确认了才继续往下走。

- [ ] **确认 1：接受「存量模板统计全部 suppressed」。** 1,656 个模板在攒到 3 个 `hash_version = 2`
      的独立贡献者之前，`/api/stats` 一直返回 `{ suppressed: true }`（聚合与桶都不跑）。
      出处：`backlog.md:179`（2026-12-04 的 0008 已知影响，原本就挂着「需要人拍板」）。
      **含意：今天这批改动对存量模板的统计侧短期没有可见效果，真正生效的是热榜。**
- [ ] **确认 2：接受 yes/no 预言机风险，本轮不修。** 已知目标 + 2 个 IP，猜一个候选即可用
      「响应形状（具名 `count: 3` vs `其他: 3`）」确认猜对与否；N 槽模板可一轮测 N 个猜测。
      出处：本文件 4.5.1 末尾 + backlog 新 P1「已知目标可用 2 IP 做成员猜测（响应形状 oracle）」。
- [ ] **确认 3：接受 D1 额度阈值与处置。** 上线当天 `rows_read` 超过**表扫描 17.7%** 或
      **含临时表 34.2%** 任一 → 停止发布、转人工。检查命令见 4.5.3；实测峰值见 4.5.7。
- [ ] **确认 4：接受回滚禁则。** 只回滚 Pages **不修数据**（代价：抑制退回模板级）；
      **禁止单独回滚 Worker**（热榜会空）。见第 4 节。

---

## 产品结论：上线后站点上几乎看不到统计（**需 Wayne 拍**）

> **已被 0.6 取代（2026-12-06）**：下面的「0.2% / 大面积为空」是 0008 只算 v2 时
> 的结论。分队列 max 上线后 v1 队列独立达标即可发布，统计与热榜都会恢复内容。
> 这里保留原文作为当时的决策记录；当前口径与上线顺序看 0.6。

**1. 现状（2026-12-05 实测 D1）**：有数据的模板 **470 个**，其中满足模板级门槛
（≥3 个当前版本独立贡献者）的只有 **1 个** —— 也就是 **0.2%** 的模板能展示统计。
热榜同样收窄到「只算当前版本」，因此上线后统计与热榜都会**大面积为空**。

**2. 原因（三条叠加）**：
- `migrations/0008` 把历史行标为 `hash_version = 1` 并在贡献者/票数里**显式排除**
  （同一 IP 新旧前缀是不同 `user_hash`，混算会把一个人算成两人，只能排除）；
- 门槛是 k=3，而热榜/统计现在的候选级也要求 ≥3 个**不同 IP**；
- 老用户不回流：升级后要「重新投一次」才算进新版本，而站点每天只新增约 188 条 item。

**3. 三个选项**：

| 选项 | 做法 | 代价 | 适用 |
| --- | --- | --- | --- |
| **A. 接受现状（安全优先）** | 不动 k，等新版本票自然积累 | 统计/热榜长期接近空白，用户以为「功能坏了」 | 若产品能接受"隐私优先、慢慢有数据" |
| **B. 降 k 到 2** | `STATS_MIN_CONTRIBUTORS` 改为 2 | 「1 个人 + 1 个假票」即可发布，B 方案要堵的门槛直接失效（2 个 IP 就能推断另一个人的选择） | 不建议单独用 |
| **C. 换稳定匿名身份** | 用「浏览器持久匿名 ID + IP」做去重键（不再是纯 IP 哈希），并**保留 k=3** | 需要客户端持久化 + 一次新的身份迁移（`hash_version` 再 +1，快照再升版） | **推荐方向**：同时解决「存量空白」与「k 计 IP 不计人」两个问题 |

**4. 建议（一句）**：**本次上线选 A（不降 k）**；把 C 立为下一个产品/技术项
（它比降 k 更根本：既不牺牲 k=3，也能让老用户回流后立刻被识别为同一个人）。
只有当「上线一周后统计仍几乎全空且无回流手段」时，才重新评估 B，且必须同时
说明「2 个 IP 就能做成员猜测」的风险会从"需要猜"退化成"直接看"。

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

## 0.5 合并之后还要做什么（**合并 ≠ 部署**）

> 2026-12-06 的真实事故：PR #11 / #12 合进 master 后，Pages 自动上线了**新读端**，
> 但快照 Worker（`workers/snapshot-refresh`）是**独立部署**的，没人跑 `wrangler deploy`。
> 结果 Worker 一直写旧键 `trending:<period>`，读端一直查 `trending:v2:<period>`：
> 部署日志、CI、测试全绿，用户看到的是**永久空榜**。

合并进 master 之后，**依次**做完这三件事才算上线：

1. **Pages：自动。** 合并即触发构建，前端 + `functions/`（Pages Functions）一起生效。
   不需要手动操作，但要看构建成功。
2. **Worker：必须手动 `wrangler deploy`。** 它不在 Pages 的构建里，改了多少次
   `workers/snapshot-refresh/` 都不会因为合并而生效：

   ```bash
   npx wrangler deploy --config workers/snapshot-refresh/wrangler.toml
   ```

3. **跑一轮刷新 + 验证键前缀。** 光部署不跑，新键还是不存在的：

   ```bash
   # 触发快照刷新（幂等，INSERT OR REPLACE；注意一次 ≈ 2.73M rows_read，一天最多一次）
   curl -X POST https://oshigrid.me/api/refresh

   # 一条命令验证「Worker 与读端是不是同一个版本」
   node scripts/check-deploy-consistency.mjs
   ```

`scripts/check-deploy-consistency.mjs` 的判据（只读 `snapshot_cache`，`rows_read` ≤ 10）：

| 看到的键 | 含义 | 该做什么 |
| --- | --- | --- |
| 只有 `trending:v<当前>:{24h,week,all}` | 一致 | 无事 |
| 旧键 `trending:<period>` 比新键**更新** | Worker 没升级 | `wrangler deploy` 后 `POST /refresh` |
| 旧键比新键**更旧** | 历史遗留，读端不读它 | 确认 Worker 已是新版本后删掉旧键（脚本会打印 `DELETE` 命令） |
| 出现别的版本前缀（如 `v1`） | 读写两侧版本号没对齐 | 对齐 `TRENDING_SNAPSHOT_VERSION` 后重新部署两侧 |
| 缺某个周期的当前版本键 | 该周期 `/api/trending` 必为空数组 | 部署 Worker 并 `POST /refresh` |

> 为什么它值得单独一条：**热榜的失败方式是「200 + 空数组」**，不是 500。
> 没有这个检查，唯一的发现途径是有人打开搜索框发现榜是空的。

---

## 0.6 分队列 k：v1 / v2 各自过门槛，跨队列只取 max（2026-12-06 起）

**口径变更（与 0.5 同一次上线）**：0008 为了堵「同一个人 v1/v2 各算一票」把
`hash_version = 1` 整段排除，副作用是把 **12,880 个 v1 已达标的具名候选**全部掐死
（2026-12-06 实测：候选总数 29,778，v1 达标 12,880，v2 达标 **0**）。
正确的合并不是「相加」也不是「只看新队列」，而是：

```
contributors = MAX(distinct user_hash where hash_version = 1,
                   distinct user_hash where hash_version = 2)
发布条件     = contributors >= k      -- k 仍是 3，没有降
```

- 聚合 SQL（`buildTemplateStatsSql`、热榜 `TRENDING_SQL`）都按 `hash_version` 分组后取
  `MAX(users)`；**任何地方都不把两个队列相加**。模板级门槛（`countContributors`、
  Worker 的模板枚举）同样是分队列取 max。
- 为什么安全：v1 的 3 个不同哈希 = 3 个不同出网地址（与 0008 之前口径一致）；
  「同一个人 v1 一票 + v2 一票」落在两个队列各 1 票，`max` 仍是 1。
- 反向守卫：`tests/cohort-split-k.test.ts`（1v1+2v2 / 3v1 / 3v2 / 2v1+1v2 /
  同人双队列 / 模板级 / 桶的两个方向）。任何一条在「相加」实现下都会变红。
- 快照版本**没有**升：旧 v4/`trending:v2` 快照是「更抑制」的结果，不会泄露；
  Worker `POST /refresh` 会用新口径覆盖。代价是读端可能最多 30 分钟仍看到旧值。

**上线顺序（与 0.5 一致，不要搞反）**：

1. `wrangler deploy` Worker（写 `trending:v2:*`；合并 ≠ 部署）；
2. `POST /refresh` **一次**（≈2.73M rows_read，一天最多一次）；
3. 部署 Pages（读端）；
4. 验证：
   ```bash
   node scripts/check-deploy-consistency.mjs
   node scripts/diagnose-trending.mjs   # 期望 max(v1,v2) 达标 ≈ 12,880
   curl -s "https://oshigrid.me/api/trending?period=week" | head -c 400
   ```
   诊断脚本会打印 `rows_read`（自证查询约 **1.42M**，别进循环）。

> 若诊断的 `max 达标` 与 12,880 差距很大，先怀疑 SQL 写歪（分队列是不是又相加了、
> 或把 `item_category` 过滤掉了），不要直接去调阈值。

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
| 热榜响应是否空 | `curl /api/trending?period=24h` | 非空数组（允许只有一条 `其他`）。**注意**：热榜贡献者现在只算 `hash_version = 2`，而线上现有 65,370 行全是 v1 → 上线后热榜会**长期偏空**（直到新版本票攒够），这是与统计一致的取舍，不是故障 | 若连 `其他` 都没有且 `X-Trending-Snapshot-Age` 很大 → 检查 Worker 是否跑过；若已是新键但仍空，属正常，别急着回滚 |
| 5xx | Pages / Worker 日志 | 不应出现新增 5xx | 见第 4 节回滚 |
| **「统计更新了又变回旧值」** | 同一模板连续两次请求（间隔 > 边缘缓存 TTL） | 不应发生 | **部署后 26 小时内若出现，就是「D1 拒绝旧结果但 Pages 仍刷边缘缓存」那条 P2**（`meta.changes = 0` 却仍写缓存）。处置：按该条的修法改（读 `meta.changes`、被拒时读胜出快照并跳过边缘写入），**不要回滚** |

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

## 4.5 已知边界（accepted residual risks，上线即生效）

这一节回答「这次修完之后还剩什么绕过路径、代价多少」，全部给了数字或写明缺什么数据。
取舍文档见 `docs/CANDIDATE-BUCKET-RISK.md`。

### 4.5.1 现在还剩哪些绕过路径

| # | 路径 | 成立条件（具体数字） | 结论 |
| --- | --- | --- | --- |
| ① | 同一个人换 IP/设备 | `user_hash` = 加盐 IP 哈希，**换 IP 就是新贡献者**。因此 k=3 的真实含义是「3 个独立出网地址」，不是「3 个人」。攻击者持 3 个 IP 即可让任意候选达标（无需目标） | **k 的本质上界**，本期不变（要改得换身份来源，属 A 方案/登录体系） |
| ② | 一个人投满 k 个不同候选且都能展示 | 单个候选要 ≥3 个独立 `user_hash` 才展示；一个人（1 个 IP）**做不到**。但同一个人 3 个 IP 可以 | 已由候选级 k 挡住「单 IP 刷展示」 |
| ③ | 两个端点口径是否一致 | **聚合维度不同（有意为之）**：stats 按 `slot_label + item_category + bangumi_id` 在**单个模板内**数；trending 按 `bangumi_id` 在**全站**数且只取 `item_category = 'character'`。因此同一候选可能「模板内被抑制、全站榜上具名」——它泄露的是**全站票数**，不含模板维度；反之不成立（模板内达标 → 全站票数只会更多） | 一致的是 **k 值和桶语义**，不是聚合维度；这层差异必须写进文档，不能当成两套规则 |
| ④ | 桶只报合计、不报候选数，能否反推「除了我还有几个人」 | 能反推的是**票数**，不是人数：`S − （自己投的票数）` = 其他人的票数合计；但 `S` 是逐候选去重后相加，同一个人投 2 个被抑制候选会被计 2，所以**人数算不出来**。候选数只有 `ceil(S/2) ≤ n ≤ S` 的区间 | 计数类信息会泄露，身份不会（响应无名字/id/图片） |

**④ 之外还有一条更锋利、必须点名的残余（本期无法修）**：**「已知目标 + 2 个 IP」的猜测验证**——

- 攻击者（2 个 IP）在目标的那个模板里，对**猜的候选 X** 各提交一份存档；目标自己投了 Y。
- 若 `X == Y`：候选 X 有 3 个独立贡献者 → **以名字 + `count: 3` 发布**；
- 若 `X != Y`：X 有 2 票、Y 有 1 票 → 两个都不足 3 → 只剩 `其他: 3`。
- 两种响应的**形状不同**（具名 vs `其他`），所以这是一个 **yes/no 预言机**：每轮猜一次的成本
  ≈ 2 次 `/api/save`（2 个 IP）+ 1 次 `/api/stats`。一个模板若有 N 个槽位，一轮还能同时测 N 个猜测
  （每槽放一个候选）。
- 这**不是本轮引入的**，也不是本轮能修的：堵它只能「只把能被 Bangumi 确认的条目算作候选」
  （A 方案，需要服务端反查或离线名单），或者对「同一模板同一槽位的高频写入」限流。
  本轮之前的情况更差（2 个 IP 就能让整表发布、直接看到目标的名字与票数），所以 B 是净改善。

### 4.5.2 `merged_users >= k` 会不会让桶永远出不来

> **2026-12-06 已被 0.6 节取代**：下面这段「只算 v2 → 桶几乎不可能出现」的结论
> 是 0008 时期的事实。分队列 max 上线后，v1 队列独立达标即可发布；
> 本节的数字保留作为历史记录，不再代表当前口径。

- **线上的现实（2026-12-05 实测，`wrangler d1 execute --remote`）：此刻桶几乎不可能出现。**
  `SELECT COUNT(*) FROM (SELECT template_id FROM saves WHERE hash_version = 2 GROUP BY template_id
  HAVING COUNT(DISTINCT user_hash) >= 3)` → **1**。也就是说 1,656 个模板里只有 **1 个**
  能满足模板级门槛（其余都是 `hash_version = 1` 的历史行，被 0008 显式排除），
  聚合与桶基本不会跑。这不是 bug，是 0008 的既有取舍；桶要等新版本票攒起来才有意义。
- 桶出现的条件（都要满足）：模板级 ≥3 个当前版本贡献者；该格子有 ≥1 个候选票数 <3；
  这些被抑制候选合计票数 ≥3 **且** 桶内独立贡献者 ≥3。
- 补充测量（同一批只读查询，已跑过）：**有数据的模板 470 个**（总 `per_cand_user` 行数
  **443,848**，单模板最大 **235,777**，见 4.5.7）；但其中满足模板级 ≥3 当前版本贡献者的
  只有上面那 **1 个**，所以「桶出不出现」在当下只取决于那一个模板。

```sql
-- 每个模板：当前版本独立贡献者数、saves 数、items 数
SELECT s.template_id,
       COUNT(DISTINCT s.user_hash) AS contributors,
       COUNT(DISTINCT s.id)        AS saves,
       (SELECT COUNT(*) FROM save_items i JOIN saves s2 ON i.save_id = s2.id
         WHERE s2.template_id = s.template_id) AS items
FROM saves s
WHERE s.hash_version = 2
GROUP BY s.template_id
ORDER BY contributors DESC
LIMIT 20;
```

  若结果里 `contributors >= 3` 的模板只有个位数，那说明**桶在很长一段时间内都不会出现**，
  这不是 bug（数据真实状态），但要在上线说明里写清楚，避免有人以为「统计坏了」。

### 4.5.3 `rows_read` 的实际量级

| 项目 | 数字 | 占 5,000,000 行/天 |
| --- | --- | --- |
| 单次模板重算：表扫描 | `saves(模板) + save_items(模板)`，均值 ≈ 40 + 496 = **536 行** | — |
| 单次模板重算：物化中间结果 `per_cand_user` | ≤ items(模板)，均值 ≈ **496 行** | — |
| 全量重算所有模板（1,656 个）：表扫描 | 65,370 + 822,030 = **887,400 行** | **17.7%** |
| 同上：若 D1 把临时表扫描计入 `rows_read` | +822,030 → 合计 **1,709,430 行** | **34.2%** |
| Worker 每日刷新（`STATS_MAX_TEMPLATES = 400`，按 saves 降序） | 表扫描 ≤ 887,400；临时行 ≤ 822,030 | 同上界 |

- 关键未知项：Cloudflare **未公开** `rows_read` 是否统计临时表/物化 CTE 的扫描，所以上面给两个边界。
- 与改动前对比：表扫描**没有增加**（`per_cand_user` 是同一遍扫描的物化结果）；多出来的是物化行的内存/CPU。
- 上线当天的真实增量是「每个被访问模板各算一次」的并集，不会超过全量上界；且由于 4.5.2 的
  全部抑制，绝大多数模板只跑一条走索引的 `COUNT`。

### 4.5.5 `computedAt` 的前提与它挡不住的交错（重要）

**必须记住的一句话：**

> `computedAt` 用的是**编码时刻**（`Date.now()`），不是「这份结果基于哪一版输入」；
> Pages 边缘与 Worker 的**时钟偏差是本机制的唯一外部假设**。

它防住的是最常见的情况（「后开始 → 后算完 → 后写」，晚的确实是新的）。它**防不住慢计算交错**：

```
T1   Worker 开始重算（读到数据版本 D1）
T2   读端开始重算（读到数据版本 D2，D2 ⊃ D1）
T2.5 读端算完，按 D2 编码 computedAt=2.5，写入成功
T3   Worker 才算完（很慢），按 D1 编码 computedAt=3 → 3 > 2.5 → 覆盖成功
     结果：库里是 D1 的结果，但它「最后算完」
```

这就是「慢的那个赢」—— 与引入 `computedAt` 想解决的正是同一类问题，只是换了条件。
这个交错已被写成用例（`tests/stats-snapshot-write-ordering.test.ts` 里用 `it.fails` 标注，
一旦修好它会变成失败告警，提醒把 `it.fails` 去掉）。

**三条修法（今天只评估，不实施）**

| 方案 | 做法 | 优点 | 代价 / 风险 | 判断 |
| --- | --- | --- | --- | --- |
| **A. 用开始时刻** | `updateStats()` / Worker 的每个模板循环开始时取一次 `Date.now()`，编码时带过去（`encodeStatsSnapshot(payload, startAt)`） | 一句话级别的改动；能完全挡住上面的交错（后开始的一定是更新的数据，因为 `saves` 只追加）；语义上「开始时刻」正是「基于哪一版数据」的代理 | 时钟偏差成为唯一风险源：Pages 与 Worker 的 `Date.now()` 偏差（通常毫秒级）只会让「几乎同时」的两次计算顺序不确定，不会退回「旧的必能盖新的」 | **建议采用**（改动小、语义正确、无需额外查询） |
| **B. 数据版本令牌** | 重算时取一个单调令牌（如 `SELECT MAX(rowid) FROM saves`，SQLite 对 `MAX(rowid)` 是 O(1)），写进 payload，比较令牌大小 | 最准：直接比较「基于哪版数据」；不受时钟影响 | 每个模板多一次查询（TableScan? 否，`MAX(rowid)` 读 1 行）；payload 多一个字段；两端都要改 | 若将来要求「绝不出现旧结果覆盖新结果」，升级到 B |
| **C. 接受现状** | 什么都不改，把「慢计算交错」写成本节 | 零成本 | 极端情况下（Worker 一次刷新中途被读端抢跑且 Worker 极慢）会丢一次新结果，最坏表现为快照回退到几分钟前的数据 | 只在无法排期时接受 |

**当前状态：A 已实施（2026-12-05，冻结前最后一个写路径改动）。** 读端 `updateStats()` 与
Worker 的每模板循环都在**开始重算**时取 `Date.now()`，经 `encodeStatsSnapshot(payload, startedAt)`
写进 `computedAt`；条件 UPSERT 不变。守卫三条（`tests/stats-snapshot-write-ordering.test.ts`）：

1. 慢计算交错用例（原先用 `it.fails` 标注的）现在**真绿** —— 先开始、后算完的旧结果被拒绝；
2. 慢查询（聚合被拖慢 80ms）下，写入的 `computedAt` 仍贴近**请求开始**而不是编码时刻；
   把 `encodeStatsSnapshot(data)` 改回不带时刻，这条立刻红；
3. 更新的结果晚落库仍能正常覆盖（不是一律拒绝）。

选择理由（记录当时的权衡）：
- A 的改动量与当前 `computedAt` 机制完全兼容（只是把 `Date.now()` 的取值点从「编码时」
  挪到「开始算时」），不需要迁移、不需要改 payload 结构、不影响部署顺序；
- B 更准但要多一次查询、多一个字段，收益只在「时钟偏差 + 极慢 Worker」同时出现时体现；
- C 单独用会把「今天已经修好的那半个问题」留在半修状态，不划算。

### 4.5.6 抗差分推断：**决定不做**（2026-12-05 人工拍板）

> 桶只报合计，`其他: N` 会暴露「桶内存在单人候选」这一事实；相邻快照的精确计数会
> 暴露公开候选的净增量。二者经评估**接受**：都推不出投票者与具体选择的对应关系。

理由（拍板时给的，三条都要记住，避免半年后又有人提"顺手加强一下"）：

1. `其他: 3` 能推出的最强结论是「3 个独立用户各投了不同候选」，**推不出谁投了哪个**。
   k=3 本身就是在「可用的统计」与「弱匿名」之间的折中，再往上加就开始伤害功能。
2. 相邻快照的净增量攻击，前提是候选已经公开（≥k 人且已具名）。已公开的候选本来就是
   公开的——增量只泄露「刚刚又有人投了」，不泄露身份。
3. 抗差分推断的代价（延后发布、低值桶报区间）会让 24h 榜失去时效性，是拿功能换一个
   很弱的保护。

因此：**不实现**延后发布 / 区间展示；`其他` 继续只报合计。README「隐私保护」里同步
写了同一句话。若将来要翻案，先翻这三条理由，而不是先改代码。

### 4.5.7 `per_cand_user` 单模板内存峰值（**已实测**，2026-12-05）

这是唯一可能让本方案「上线当天才炸」的数。用 `wrangler d1 execute --remote` 跑了三组
只读查询（D1 远程库 `anime-grid-db`）：

| 查询 | 结果 |
| --- | --- |
| `SELECT DISTINCT s.template_id, i.slot_label, i.item_category, i.bangumi_id, s.user_hash …` 按模板计数 | **单模板最大 235,777 行**（`classic`）；有数据的模板 470 个；**全库合计 443,848 行** |
| 模板基本盘 | `classic` = 36,470 saves / 445,381 items（其中 `bangumi_id > 0` 387,272） |
| **真实跑一遍新 SQL**（`buildTemplateStatsSql()` 把占位符换成 `'classic'`，只读 `SELECT`） | **成功**：13 行结果、`sql_duration_ms` **14–28ms**、`rows_read` **37,245**、无内存错误 |

结论与阈值：

- 物化峰值 ≈ **23.6 万行**（每行含 `slot/cat/bid/uh` + `MAX(cname)` + `MAX(img)` 的字符串，
  实测约 150–250 B/行 → **35–59 MB** 量级），D1 在这个量级上执行正常。
- 因此原文档里「几万行安全 / 几十万行要改成按 slot 分批」的担心**在现状下没有发生**
  （235,777 已过「几十万」，但实测通过）。保留分批方案作为**兜底**，触发条件写成：
  **单模板 `per_cand_user` 行数 > 1,000,000 或出现 D1 内存/超时错误时**再改。
- 一个**无法解释**的观测（必须写明，不当成结论）：同一条查询 `rows_read` 只有 37,245
  （≈ `classic` 的 saves 数 36,470），远小于它实际要扫的 445,381 items；而同样是全表
  扫描的计数查询 `rows_read` 是 514,946。差异原因未查明（怀疑 D1 对索引 seek 的行计数
  口径不同）。**因此 4.5.3 的「按 items 计」上界仍按保守值保留**，上面的 37,245 只作为
  「实测服务得动」的证据，不当成成本下界。
- 复现命令（只读，会扫一遍库）：

```bash
# 单模板峰值（约 1.86M rows_read、9 秒）
npx wrangler d1 execute anime-grid-db --remote --json --command \
  "SELECT SUM(c) AS total, MAX(c) AS max_per_template, COUNT(*) AS templates FROM (SELECT template_id, COUNT(*) AS c FROM (SELECT DISTINCT s.template_id AS template_id, i.slot_label, i.item_category, i.bangumi_id, s.user_hash FROM save_items i JOIN saves s ON i.save_id = s.id WHERE i.bangumi_id IS NOT NULL AND i.bangumi_id > 0) GROUP BY template_id)"
```

### 4.5.8 写入时序：**已修（A + 采样后移）**

第三轮复核在「修法 A（取样 = 重算开始时刻）」上又找出三条，都属于同一类：
**取样时刻离「真正读数据」还差一步**。已全部修掉（冻结前最后一批写路径改动）。

| # | 问题 | 修法 |
| --- | --- | --- |
| 1 | **开始时刻 ≠ 聚合读取时刻**：请求若在「入口 → 执行聚合」之间被拖慢，会读到更新的数据却带更旧的时间戳 → 被拒绝，库里留下更旧的计数 | 取样点移到**聚合查询返回之后**；变量改名 `startedAt` → **`readAt`**（名字就是要说明它指的是读取时刻，不是请求开始） |
| 2 | **Worker 的抑制判断取在枚举时、时间戳取在批次开始**：涨到 3 人后，Worker 仍可能把旧的 `suppressed` 用更大的时间戳写回、覆盖读端刚算好的榜单 | **Worker 不再写抑制快照**（读端本来就不写，两边一致）。抑制只代表「枚举那一刻不足 3 人」，写进去只会用过期判断覆盖新榜单，并让下一次冷读白重算 |
| 3 | **合法 JSON 的坏行挡住自愈**：`{v:4, slots: []}`、带大时间戳的旧版本行，读端会拒绝，但其时间戳参与比较 → 重算写回更新 0 行、后续请求一直重算 | UPSERT 只信任**「当前版本 + 外层结构可解 + `computedAt` 是整数」**的旧行（`$.v` / `json_type($.slots)` / `json_type($.computedAt)`），否则按 0 —— 与坏 JSON 同一路径 |

**守卫（`tests/stats-snapshot-write-ordering.test.ts`，都注明「测的是读取时刻」）**
- 慢计算交错（原 `it.fails`）：先开始、后算完的旧结果不得覆盖更新的结果 —— **绿**；
- 慢聚合 80ms：`computedAt` 必须**贴近聚合返回时刻**，既不早于它、也不晚于响应结束；
- 后读到的更新结果必须拿到**更大**的 `computedAt`（慢聚合不影响顺序）。

**修法 B（数据版本令牌）暂不做**：它能一次消掉「取样时刻」这类问题（比较单调的数据版本
而不是时钟），代价是每模板多一次查询。A + 采样后移已覆盖绝大多数情形；**等真的观测到
「时间戳与数据版本错位」再上**，不要为了更准而先加一次查询。

### 4.5.4 结论

> **已知边界，写进 README 即可，不需要在上线前再修。**
>
> 4.5.5 那条已处理：`computedAt` 现在取**重算开始时刻**（修法 A 已实施），
> 「慢计算交错」不再丢新结果；**时钟偏差仍是本机制的唯一外部假设**。

- 两道 k=3（模板级、候选级）都在；本轮把「无目标也能刷榜」的路径堵掉了（B 方案）。
- 被削弱/未解决的是两件事，都已量化并写进本节：**k 计的是独立 IP 而不是人**（4.5.1 ①），
  以及**已知目标时 2 个 IP 可做成员猜测**（4.5.1 末尾）——后者是 A 方案的靶子，
  建议作为下一个安全项，而不是今天上线的前置。

---

## 5. 检查清单（上线前复制到 issue / PR 评论逐条勾）

- [ ] `npm run build` 绿
- [ ] `npx vitest run` 全绿
- [ ] `npm run check` 绿（schema 与迁移一致）
- [ ] **Worker 已单独 `wrangler deploy`**（合并不会部署它，见 0.5 节）
- [ ] `node scripts/check-deploy-consistency.mjs` 绿（新旧键不并存、三个周期齐全）
- [ ] `git log --oneline origin/master..HEAD` 里的改动都在测试覆盖内（新增口径有反向守卫）
- [ ] 热榜：Worker 已跑、`trending:v2:*` 三行都在
- [ ] Pages 部署完成，`/api/stats/*` 返回 `X-Stats-Source: ROW|COMPUTED`
- [ ] 统计：Worker 已跑一轮（或接受首波按需重算）
- [ ] `statistics_cache` 里 `v = 3` 的行数在下降
- [ ] D1 `rows_read` 当日累计 < 300 万（留出余量）
- [ ] 冒烟三条 200
- [ ] `其他` 行带 `other: true`、`count >= 3`（无桶时为空，正常）；取舍见 `docs/CANDIDATE-BUCKET-RISK.md`
- [ ] 回滚负责人 / 回滚命令已确认（第 4 节）
- [ ] 已知边界已复述并接受（4.5 节：k 计独立 IP、已知目标可做成员猜测、桶的取值只有计数级泄露）
- [ ] `per_cand_user` 峰值已复核（4.5.7：实测单模板 235,777 行、真实 SQL 14–28ms 通过）
