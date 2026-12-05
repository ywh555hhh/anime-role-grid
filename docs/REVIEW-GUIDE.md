# 复核指引（30 分钟判断「能不能合」）

> 对象：PR #12 `fix/candidate-suppression`（分支 `fix/candidate-suppression`）。
> 目标：一个**没参与今天**的人，按这份顺序走，30 分钟内能回答「能合 / 不能合 / 差什么」。
> 不适合通读全部 diff（27 个文件里有一半是文档与测试）。**只看下面三处代码 + 两处口径。**

---

## 0. 先跑门禁（3 分钟，先确认基线是绿的）

```bash
npm ci                    # 或 npm install
npm run build             # vue-tsc -b + vite build
npx vitest run            # 期望 30 文件 / 213 用例全绿
npm run check             # schema.sql 与 migrations 一致（node 脚本，exit 0）
npm run lint              # 只应有既有 warning，不应有新增
```

任何一条红 → **不要往下读**，先把红的贴回来。

---

## 1. 三处必须验的代码（20 分钟）

### ① 共用聚合 SQL —— `shared/stats-publish.ts` 的 `buildTemplateStatsSql`

这是整个改动的核心：读取端（`functions/api/stats/[templateId].ts`）与快照 Worker
（`workers/snapshot-refresh/src/index.ts`）**用它同一条 SQL**，这是「不可能两边口径分叉」的手段。

要验的四件事：

| 验什么 | 怎么验 |
| --- | --- |
| 候选的键是**实体 id** 不是名字（`GROUP BY slot_label, item_category, bangumi_id`） | 想一个反例：两个不同 id 同名、各 1 票。按名字会合并成 2 票（可能跨过 k），按 id 则各自不足 k。用例：`tests/stats-candidate-suppression.test.ts` 的「同名不同 id」 |
| 票数 = `COUNT(*)`，因为 `per_cand_user` 已经是「候选 × 用户」粒度 | 检查 `per_cand_user` 的 `GROUP BY` 里有没有 `s.user_hash`；没有就是错的 |
| 桶的准入是**两个**条件：合计 ≥ k **且**桶内独立贡献者 ≥ k | 检查最后一段 `WHERE m.votes >= k AND u.contributors >= k`；只有第一个条件时，「1 个人在同一格投 3 个候选」能凑出 `其他: 3` |
| `JOIN` 之后没有直接 `SUM` 放大后的行 | 看 `hidden_votes`（Worker 热榜）是否**只在候选粒度**求和、`hidden_users` 才在 join 粒度去重 |

> 这一处的历史教训已写进 `docs/Agent_Guidelines.md` 的 1.3b（JOIN 放大行、`SUM` 重复计票、
> 不报错只变大）。复核时用同一个怀疑视角看其它 SQL。

### ② 条件 UPSERT —— `shared/stats-publish.ts` 的 `STATS_SNAPSHOT_UPSERT_SQL`

要验的三件事：

1. 比较的是 payload 里的 `computedAt`（`json_extract`），不是 `updated_at`；
2. 旧版本行（没有 `computedAt`）被当作 `0`，**任何**新写入都能覆盖它 —— 否则升级后现有快照永远写不进去；
3. 它**不需要迁移**：字段在 JSON 里，`statistics_cache` 表没变（`schema.sql` 未改）。

要验的第二组（修法 A，2026-12-05 已实施）：`computedAt` 取的是**重算开始时刻**
（读端 `updateStats()` 入口 / Worker 每模板循环开始），不是编码时刻 —— 因为
「`saves` 只追加 ⇒ 后开始一定看到不旧的数据」。守卫：`tests/stats-snapshot-write-ordering.test.ts`
的「慢计算交错」与「慢查询下 computedAt 贴近开始时刻」两条；把 `encodeStatsSnapshot(data)`
改回不带时刻，后者立刻红。**时钟偏差是这套机制的唯一外部假设**（`docs/DEPLOY-ORDER.md` 4.5.5）。

### ③ 前端缓存版本 —— `src/types.ts:STATS_API_VERSION` + `src/services/api.ts`

要验的两件事：

1. 请求 URL 是 `/api/stats/<id>?period=all&v=<版本>`，`v` 与服务端 `STATS_SNAPSHOT_VERSION` **同号**
   （`src/tests/api.test.ts` 有断言，防两个常量漂移）；
2. 服务端**忽略** `v`（只看 `period`，`period` 不参与任何缓存键）—— 所以加参数不会打穿缓存、
   也不会产生第二个键。

---

## 2. 两处口径（5 分钟，只读结论）

| 口径 | 在哪 | 一句话 |
| --- | --- | --- |
| `其他` 桶的准入与展示 | `README.md`「隐私保护」+ `shared/stats-publish.ts` 文件头 | 不足 k 的候选不出名字/票数，按格子合并成一条 `其他`（合计 ≥ k **且**桶内独立贡献者 ≥ k，只报合计、固定最后、带 `other: true` 标记，前端当汇总行不当名次） |
| 热榜用同一把尺子 | `README.md` + `workers/snapshot-refresh` 的 `TRENDING_SQL` | 热榜没有模板维度 → 桶落在「榜维度」，三个周期一律同一规则 |

---

## 3. 已知边界：**不用管，但别把它当成 bug 报回来**

1. **k 计的是独立 IP，不是人**（`user_hash` = 加盐 IP 哈希）。3 个 IP 即可让任意候选达标。
2. **已知目标时，2 个 IP 可做成员猜测**（猜中 → 具名 `count: 3`；猜错 → `其他: 3`）。
   这需要 A 方案（服务端校验 bangumi id）或写入限流，**不在本 PR 范围**。
3. **`其他` 只报合计**：`其他: 3` 会暴露「桶内存在单人候选」、相邻快照会暴露公开候选的净增量。
   **人工已拍板接受**，理由写在 `docs/DEPLOY-ORDER.md` 4.5.6。
4. **`computedAt` 是编码时刻**，挡不住慢计算交错；修法 A 已评估未实施。
5. **桶在线上此刻不会出现**：现网所有 `saves` 都是 `hash_version = 1`（0008 排除），
   模板级就全抑制了。
6. 分享卡 / `id` 长度相关：本 PR **没碰**。

---

## 3.5 上线前必须由人确认的 4 条（签字项）

在 `docs/DEPLOY-ORDER.md` **顶部**，四项都是「代价能否接受」的选择题，复核时**不需要你判断**，
但请确认它们仍然在（被删掉就意味着有人绕过了签字流程）：

1. 接受存量模板统计全部 suppressed（短期统计侧无可见效果，真正生效的是热榜）
2. 接受 yes/no 预言机风险（已知目标 + 2 IP），本轮不修
3. D1 `rows_read` 阈值 17.7% / 34.2% → 停发转人工
4. 回滚禁则：Pages 可不修数据回滚；**禁止单独回滚 Worker**

## 4. 上线顺序（如果这次要合并发布）

| 东西 | 顺序 | 反了会怎样 |
| --- | --- | --- |
| 统计快照 3→4 | **Pages 先 → Worker 后** | 旧读端把 v4 当未知 → 模板级逻辑重算 → 覆盖回 v3 → 1~2 票候选重新泄露 |
| 热榜快照 1→2 | **Worker 先 → 读端后** | 读端查不到新键 → 200 + 空数组（榜空，不是 500） |

细节与回滚：`docs/DEPLOY-ORDER.md`。**禁止单独回滚 Worker**。

---

## 5. 判断「能合」的四个问题（照着回答就行）

1. 三处代码的「要验的事」都对得上吗？
2. 反向守卫能不能复现？（随便抽两条：把 `STATS_MIN_CONTRIBUTORS` 改成 1 → 统计侧 5 条红/热榜 4 条红；把 `isOtherBucket` 改成按名字 → 1 条红）
3. §3 的六条已知边界，你接受吗？（尤其第 2 条：它是 A 方案的靶子，不是本 PR 的缺陷）
4. 上线顺序两条记住了吗？

全 ✅ → 可以合（建议按 §4 的顺序发布）。
有 ✗ → 说明是哪一条；若属 §3 的已知边界，请回到第 3 问重新判断，而不是当成阻塞项。
