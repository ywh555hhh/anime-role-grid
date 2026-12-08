# <img src="./public/logo.png" width="32" height="32" alt="Logo" style="vertical-align: bottom; margin-right: 8px;">【我推的格子】

> **Visualize Your Taste in ACG.**
> 一个现代化的、高颜值的二次元成分表生成器。

![Example](./example.png)

## ✨ 核心特性 (v3.0)

### 🔍 全领域搜索 (New)
打破次元壁！不再局限于角色，现在支持全领域搜索：
- **动画 (Anime)**: 搜番剧，填坑表。
- **游戏 (Game)**: 搜大作，填年度评选。
- **漫画/小说 (Manga/Novel)**: 搜原作，填入坑记录。
- **角色 (Character)**: 经典的“我推”角色。

### 🎨 海量模版库
超过 30+ 种精心设计的模版，满足你的所有脑洞：
- **年度盘点 (2025 Edition)**: 专属的 2025 年度动画、年度游戏评选模版。
- **极简模式 (Minimalist)**: 1x1 唯一真神、2x2 四大天王、3x1 Top3，拒绝填空焦虑。
- **经典系列 (Classic)**: 5x3 经典布局，涵盖本命、初恋、意难平。
- **CP 嗑糖 (Couple)**: 独创双格 CP 模版，支持任意性别组合 (BL/BG/GL)。
- **趣味/梗 (Fun)**: 败犬大合集、妹系/姐系图鉴、RPG 冒险队等。
- **绅士专区 (NSFW)**: 懂的都懂 (⁄ ⁄•⁄ω⁄•⁄ ⁄)。

### 🎬 视频导出 (Beta)
- **静态变动态**: 一键将你的格子生成丝滑的平移视频。
- **极速分享**: 专为短视频平台优化，分享你的二次元成分。

### ⚡️ 极致体验
- **高清导出**: 生成 2k+ 分辨率的高清大图，自带精美水印。
- **自定义图片**: 搜不到？直接上传本地图片，支持裁剪和自定义命名。
- **隐私保护**: 
  - 本地优先：填坑进度自动保存在浏览器。
  - 匿名统计：仅收集匿名化的基础数据用于生成“热门模版”，绝无个人隐私追踪。
  - 抑制门槛：模板级 **和** 候选级都要求至少 3 个独立贡献者（k≥3），不足的候选只计入格子的 `其他` 合计；全站热榜用同一条 k 口径（见下方「统计抑制口径」）。

## 🚀 快速开始

### 部署指南

本项目基于 Vue 3 + Vite 构建，推荐使用 Cloudflare Pages 全栈部署（支持后端代理）。

1. **Fork** 本仓库到你的 GitHub。
2. 在 **Cloudflare Pages** 中连接你的仓库。
3. **构建设置**：
   - 框架预设: `Vue`
   - 构建命令: `npm run build`
   - 输出目录: `dist`
4. **环境变量 (Cloudflare Dashboard)**:
   - `VITE_BANGUMI_ACCESS_TOKEN`: (可选) 用于提高 Bangumi API 调用频率限制。

### 本地开发

需要 Node.js 18+

```bash
# 1. 安装依赖
npm install

# 2. 启动开发服务器 (包含 Cloudflare Functions 模拟)
npm run dev
# 访问 http://localhost:5173

# 3. 类型检查 / 静态检查（build 会顺带跑类型检查，想看单点结果用这两个）
npm run typecheck   # vue-tsc -b，项目引用覆盖 src/ 与 tests/
npm run lint        # oxlint，扫 src functions shared workers scripts tests 与根配置
npm run check       # schema.sql 与 migrations/ 的最终结构必须一致（改迁移必跑）
```

#### 本地环境变量（`.dev.vars` / `.env`）

两个文件都由仓库根目录的 `*.example` 复制而来，**都不入库**（`.gitignore` 已忽略；`.dev.vars.example` / `.env.example` 才是提交的模板）：

```bash
# 1) 服务端（Pages Functions）读的变量，wrangler 会自动加载 .dev.vars
cp .dev.vars.example .dev.vars
# PRIVACY_SALT 必填，填一条随机长串（下面这条生成 32 字节）：
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"

# 2) 只给手工探针脚本读的变量（dotenv 只加载 .env，不读 .dev.vars）
cp .env.example .env
```

| 文件 | 谁读 | 变量 |
| --- | --- | --- |
| `.dev.vars` | `functions/` 运行时：`npm run dev:full`（`wrangler pages dev`）与线上 Pages 的环境变量 | `PRIVACY_SALT`（必填）、`BANGUMI_TOKEN`（可选） |
| `.env` | 只有 `scripts/probe-search.ts`（`import 'dotenv/config'`） | `VITE_BANGUMI_ACCESS_TOKEN`、`VITE_BANGUMI_USER_AGENT` |

- **`PRIVACY_SALT` 必填**：`/api/save` 与 `/api/template/create` 用它加盐哈希 IP，用作匿名统计的去重键。缺失时这两条写入直接 `500` 拒绝（不提供硬编码兜底盐——固定盐等于把 IPv4 哈希变成可穷举）。换盐等于换一套哈希，历史行无法再与新行关联。
- **哈希版本（`saves.hash_version`）**：统计/热榜的贡献者门槛**分队列计数、跨队列取最大值**（2026-12-06 起）。2026-12 之前写入的行沿用旧摘要（`ip + salt`，随后改为带用途前缀 `oshigrid:ip:save`），同一个 IP 升级前后是两个不同的 `user_hash`。把两套混进 `COUNT(DISTINCT …)` 会把一个人算成两个贡献者，让真实只有 2 人的模板凑满 k=3 被发布 —— 所以**任何时候都不相加**：
  ```
  contributors = MAX(distinct user_hash where hash_version = 1,
                     distinct user_hash where hash_version = 2)
  发布条件     = contributors >= 3
  ```
  v1 队列里 3 个不同哈希 = 3 个不同出网地址（与 0008 之前的口径一致），所以历史行重新可用；而「同一个人 v1 一票 + v2 一票」只会落在两个队列各 1 票，`max` 仍是 1，0008 堵的漏洞不会复活。聚合 SQL 按 `hash_version` 分组后取 `MAX(users)`，新增队列只会参与 `MAX`、不可能被加进旧队列。换盐/换摘要算法时把 `shared/stats-publish.ts` 的 `SAVE_HASH_VERSION` +1，**同时**把 `STATS_SNAPSHOT_VERSION` 与 `TRENDING_SNAPSHOT_VERSION` 各 +1 —— 快照、边缘缓存键与浏览器 URL 只认**发布版本**，哈希版本变了不会自动失效旧快照。
- **统计抑制口径（k-匿名，k=3，两层）**：`/api/stats` 与快照 Worker 共用同一条聚合 SQL（`shared/stats-publish.ts` 的 `buildTemplateStatsSql`），所以不存在「一边按候选抑制、一边按模板发布」。
  - **模板级**：独立贡献者少于 3 人 → 整张表不发布，只返回 `{ suppressed: true, minContributors: 3 }`。
  - **候选级**：通过模板门槛后，逐个候选数它的独立贡献者；不足 3 人的候选不出现名字、不出现自己的票数，按格子合并成一个 `其他` 桶（该行带显式 `other: true` 标记，前端据此把它当汇总行、不当名次也不当分母）。`其他` 只在「并入的票数合计 ≥ 3 **且桶内独立贡献者 ≥ 3**」时出现（一个人在同一格里投多个候选不能把桶凑过门槛，否则同样等于把「这张卡只有 1 个人投」讲出来），只报合计、不报有几个候选；排序仍按票数降序，`其他` 固定在最后。
  - **候选的键是 Bangumi 实体**（`slot_label + item_category + bangumi_id`），不是客户端传来的 `character_name`：按名字分组时，两个不同 id 的同名实体（2 票 + 1 票）会被并成 3 票，那个只有 1 人的实体连它的 id 一起被发布，抑制当场失效；反过来同一个 id 换了写法会被拆开、各自不足 3 人而被过度抑制。名字/图片取组内 `MAX(...)`（服务端没有可信元数据可查，那是 backlog 的 A 方案）。
  - **已接受的残余（2026-12-05 拍板不做抗差分推断）**：桶只报合计，`其他: N` 会暴露「桶内存在单人候选」这一事实；相邻快照的精确计数会暴露公开候选的净增量。二者经评估**接受**：都推不出投票者与具体选择的对应关系。（`其他: 3` 最强只能推出「3 个独立用户各投了不同候选」；净增量的前提是候选已公开，而公开候选本来就公开；收紧的代价是拿 24h 榜的时效性换一个很弱的保护。）
  - `其他` 的 `count` 是**票数合计**，不是人数（同一个人投同一格里的多个候选会被逐候选计入）；「合计 3」不等于「3 个人」。相邻快照的这个数会变，所以**不承诺抗差分推断**——只承诺「不出现候选名字/id/图片」与「不报合并了几个候选」。取值理由与量化见 [`docs/CANDIDATE-BUCKET-RISK.md`](./docs/CANDIDATE-BUCKET-RISK.md)。
  - 为什么要候选级：`bangumi_id` / `character_name` 全由客户端提供，不做真实性校验。只按模板抑制的话，知道目标投了哪个模板的人用 2 个 IP 各提交一份带假 id 的存档就能把 3 人门槛填满，再用「总数 − 自己的假票」反推出目标的确切选择；按候选抑制后，假票指向的候选同样只有 1~2 个独立贡献者，一样进不了榜。
  - 快照版本 4 起按这个口径写入；v3 及更早的快照（可能存着 1~2 票的候选）按版本号不匹配全部失效重算，不等 26 小时 TTL。前端请求也带 `v=<快照版本>`（`src/types.ts` 的 `STATS_API_VERSION`，有测试守着与服务端同号），这样换口径时浏览器缓存键也跟着换，不会在 300 秒内继续用旧响应。
  - **全站热榜（`/api/trending`）用同一条 k 口径，只是聚合维度不同**：热榜没有模板维度，所以逐候选数独立贡献者，不足 3 人的候选不进榜（不出现名字与自己的票数），按周期合并成一条 `其他`（`id`/`image` 为 `null`，`count` 是合计，只在合计 ≥ 3 且桶内独立贡献者 ≥ 3 时出现、固定排最后、不报合并了几个候选）。三个周期（24h / week / all）一律同一规则；某个周期的榜因此只剩 `其他` 一条也算正常（那是数据的真实状态）。快照键与边缘缓存键都带 `TRENDING_SNAPSHOT_VERSION`，旧快照不再被读到 —— 注意部署顺序与统计相反：热榜要**先跑 Worker**（写新键）再上读取端，否则会短暂返回空榜（`200` + `[]`，不是 500）。热榜的贡献者与统计同一条**分队列 max** 规则：v1 队列独立达到 3 人就发布，v1/v2 从不相加（2026-12-06 起；此前只看 v2，把 12,880 个 v1 已达标的具名候选全掐死了）。部署后跑一次 `node scripts/diagnose-trending.mjs` 自证发布线（约 1.42M rows_read，一天最多一次）。
- **`BANGUMI_TOKEN` 可选**：`/api/search` 转发到 Bangumi 时带上的令牌；留空则走匿名额度，更容易被限流（429）。申请入口：bangumi.tv → 设置 → 个人令牌。
- **`.env` 里的 `VITE_*` 是旧命名的遗留**：前端只调 `/api/search`，bundle 已不再读 `import.meta.env`，所以不建 `.env` 也能正常 `npm run dev` / `npm run build`；只有跑 `npx tsx scripts/probe-search.ts` 时才用得上（脚本按 `BANGUMI_TOKEN` → `VITE_BANGUMI_ACCESS_TOKEN` 取 token，两个文件都可以用 `export` 方式喂给它）。
- 只跑 `npm run dev`（纯 vite）时 `/api/*` 由 `vite.config.ts` 代理到线上 `https://oshigrid.me`，本地 Functions 与 `.dev.vars` 都不参与；要改后端请用 `npm run dev:full`。

### 数据库迁移 (可选 - 仅供自行部署)
如果你需要使用“数据收集”功能 (Cloudflare D1)，建库方式**二选一，不要叠加**：

- **新库（推荐）**：`npx wrangler d1 create anime-grid-db` → `npx wrangler d1 execute anime-grid-db --file=./schema.sql`。
  `schema.sql` 已经是「基表 + 全部迁移」的最终形态（`tests/schema-migration-parity.test.ts` 守着两边一致），
  再跑一遍 `migrations apply` 会在 `0001` / `0006` / `0007` 的 `ALTER TABLE … ADD COLUMN` 上报 `duplicate column name`。
- **已有数据的库**：只跑增量迁移 `npx wrangler d1 migrations apply anime-grid-db`（`schema.sql` 开头会 DROP 表，不要对线上库用）。

本地跑 `npm run dev:full` 时，`save` / `stats` 需要本地 D1 有表：按上面任选一种对 `--local` 执行即可
（例如 `npx wrangler d1 execute anime-grid-db --local --file=./schema.sql`）。

## 🛠️ 如何添加新模板

本项目设计了极其灵活的模板系统，无需改动代码逻辑即可添加新模版。

1.  打开文件：`src/logic/templates.ts`
2.  在 `TEMPLATES` 数组中添加配置：

```typescript
{
  id: 'my-new-template',      // 唯一ID
  name: '我的新模板 (4x2)',    // 显示名称
  category: 'fun',            // 分类: character, work, relation, fun, nsfw
  label: '自定义',             // 二级标签
  cols: 4,                    // 列数
  defaultTitle: '我的自定义模版', // 默认大标题
  items: [                    // 格子标签列表
    '标签1', '标签2', '标签3', '标签4',
    '标签5', '标签6', '标签7', '标签8'
  ]
}
```

## 🧹 已删除的历史文件

下面两处历史遗留已从工作区删除（内容仍可从 git 历史检出：`git log --all -- legacy_html` / `git show <commit>:src/components/HelloWorld.vue`）：

- `legacy_html/`：v1 的纯 HTML/JS 版本（`legacy_html/html/*.js|html|less`）。Vue 3 重写后无任何引用，且 `legacy_html/html/index.html` 与线上入口 `index.html` 同名，容易误认成线上页面。线上入口始终是根目录 `index.html` + `src/`。
- `src/components/HelloWorld.vue`：`create-vue` 脚手架自带的示例组件，从未被 `App.vue` 或路由引用。

回归守卫：`tests/dead-code-removal.test.ts` 会静态扫描源码/配置，只要有人再引用这两个名字，`npx vitest run` 就会变红。同类的 `src_legacy_backup/`（旧版 Vue 源码整目录备份，32 个文件 / 309K）也已在本轮删除，同样可从 git 历史取回：`git show <commit>:src_legacy_backup/App.vue`。

## 📚 文档

详细的开发文档、技术方案和运营报告请查阅：[Documentation](./docs/README.md)

**复核 / 上线前必读**：[复核指引](./docs/REVIEW-GUIDE.md)（30 分钟判断能不能合） ·
[上线顺序（快照格式版本变更）](./docs/DEPLOY-ORDER.md) —— 统计快照
`STATS_SNAPSHOT_VERSION` 与热榜快照 `TRENDING_SNAPSHOT_VERSION` 的部署方向**相反**
（统计 Pages 先、热榜 Worker 先），弄反会分别导致「1~2 票候选重新泄露」和「榜变空」。
合并之后 Worker **必须单独 `wrangler deploy`**（见 0.5 节），部署后用
`node scripts/check-deploy-consistency.mjs` 验证；热榜为空时先跑
`node scripts/diagnose-trending.mjs` 分清「数据不足」与「口径不一致」。
恢复方案（模板热度 / 稳定匿名身份 / 降 k）见 [热榜恢复方案](./docs/TRENDING-OPTIONS.md)。

## 🔎 手工探针

Bangumi 搜索（真实 api.bgm.tv，需要 token 与网络，不进 CI）：

```bash
npx tsx scripts/probe-search.ts              # 跑全部用例（人物/角色/动画/游戏/漫画/小说/音乐/特摄 + 年份过滤）
npx tsx scripts/probe-search.ts --case anime --limit 5
npx tsx scripts/probe-search.ts --json out.json
```

token 读 `BANGUMI_TOKEN`，回退到 `VITE_BANGUMI_ACCESS_TOKEN`；任意用例 HTTP 失败或 0 命中时退出码为 1。
能 mock 的逻辑都在 `tests/` 用 vitest 覆盖，不靠这个脚本。

## 📄 协议

MIT License
