# 重写计划：把 `codex/architecture-cleanup` 的**效果**在 master 上重做

## 0. 为什么是"重写"而不是"合并"

`codex/architecture-cleanup` 是从一个**落后 master 98 个 commit** 的点切出去的。硬合并它，
Git 会用"分支的旧版本"覆盖 master 上后来修的代码 —— 冲突看得见，**静默回退看不见**。
所以这份计划放弃合并，只保留它想达成的**效果**，一条一条在 `origin/master` 之上重新实现，
每一条都带"证明没丢东西"的数字验收。

对应地，几条**明确不做**（与"效果"无关，且是冲突来源）：

| 不做 | 原因 |
|---|---|
| 清 `any`（28+16 处冲突） | 与效果无关；改动面巨大，是回归温床 |
| 把 `lint` 换成 eslint | `tests/tooling-scripts.test.ts` 硬断言必须用 **oxlint** |
| 改 `check` 的含义 | 现在是 schema parity（`scripts/check-schema-parity.mjs`），必须继续绿 |
| 改 `typecheck` 脚本名 | README 有断言 |

分支策略：每一轮一个 `refactor/*` 分支，**都从 `origin/master` 切**，各自 push、各自可回滚，
彼此不叠加成一条长链。

---

## 第 1 轮（E1）· 拆分 `src/logic/templates.ts` ✅ 已完成

**分支**：`refactor/templates-split`（从 `origin/master` 切，**不是**从 codex 分支）

### 做什么

1549 行的单文件 → `src/logic/templates/` 目录：

| 文件 | 内容（旧文件里的连续段，逐段切出） | 模板数 |
|---|---|---|
| `types.ts` | `Template` / `TemplateCategory` / `TemplateBadge` | — |
| `pure.ts` | PURE SERIES 纯粹系列 | 26 |
| `character.ts` | 角色（基础/极简/属性/番剧角色/游戏角色/特殊角色） | 29 |
| `work.ts` | 作品（动画/音乐/漫画/轻小说/游戏/Galgame/年度总结） | 18 |
| `relation.ts` | 关系 | 3 |
| `fun.ts` | 趣味·梗 | 2 |
| `nsfw.ts` | 绅士 | 2 |
| `life.ts` | 现充/生活（周边/圣地巡礼/日剧/Vtuber/2026 冬/XP） | 8 |
| `new2025.ts` | 2025 后续补齐（电影/国漫/百合/反派/魂系/宝可梦…） | 20 |
| `tropes.ts` | 套路与属性特攻 | 10 |
| `custom.ts` | 1×1…5×6 自定义（`for` 循环 → `buildCustomTemplates()`） | 30（生成式） |
| `index.ts` | 按**原顺序**拼接导出 `TEMPLATES` | — |

关键做法：**纯文本切段，不重排、不改写**。每个对象字面量逐字节来自旧文件，
分段注释（`// ===` / `// --- Label: ... ---`）跟着各自的段走。

### 为什么不丢功能

1. **数据零改写**：切段用的是行切片，切完 `JSON.stringify(TEMPLATES)` 与拆分前的快照
   **逐字节相等**（148 条 = 静态 118 + 自定义 30，含 key 顺序）。
2. **顺序冻结**：`index.ts` 的 `...` 拼接顺序 = 旧数组顺序；`TemplateGalleryModal` 里
   `PINNED` 之外的项按数组顺序展示，所以这条是用户可见的契约。
3. **等价性测试常驻**：`src/tests/templates-split-equivalence.test.ts` + 基线快照
   `src/tests/fixtures/templates-baseline.json`（拆分前直接 `JSON.stringify` 导出）：
   - `expect(TEMPLATES).toEqual(baseline)` —— 全量深比较
   - id 序列逐个一致、无重复 id
   - 9 个静态分片 + 自定义生成 = `TEMPLATES`，静态数锁在 118
4. **数量差异已写明**：master 的静态数 **118**。`oshi-2026` 还在 `feat/oshi-2026` 分支
   （未合入 master），所以本轮**不塞**它；两条分支合入后静态应为 **119**，
   届时等于显式更新一次快照 + 把断言从 118 改 119，不会静默漂移。
5. **对外 API 不变**：`import { TEMPLATES } from '~/logic/templates'` 照旧；
   `functions/api/save.ts` 的唯一一处相对路径改成显式 `.../templates/index`（避免 bundler 的目录 index 解析差异）。

### 验收命令（本轮实测结果）

```bash
npm run build        # ✓ 绿（vue-tsc -b + workers tsc + vite build）
npx vitest run       # ✓ 65 文件 / 373 测试：372 过，1 红（master 既有，见下）
npm run typecheck    # ✓ 绿
npm run check        # ✓ schema.sql 与 migrations/ 一致：7 迁移、5 表、32 列、9 索引
npm run lint         # ✓ 0 error（8 个 master 既有 warning，与 templates/ 无关）
```

红灯名单（**与拆分前完全一致，非本轮引入**）：
`tests/trending-diagnose-script.test.ts`（文件级 SyntaxError）、
`tests/hangla-tier-ring-inset.test.ts`（1 条 `overflow-hidden` 断言）。
拆分前：2 文件失败 / 1 测试失败 / 369 用例；拆分后：2 文件失败 / 1 测试失败 / 373 用例
（多出的 4 条 = 新加的等价性测试）。

功能"还在"的数字证明：

| 功能 | 命令 | 结果 |
|---|---|---|
| 热榜「其他 · N 票」桶 | `grep -c otherTrending src/components/Search.vue` | **4** |
| 桶排序修复 | `ls src/logic/statsOrder.ts` | **存在（42 行）** |
| 票数 < 3 不显示 | `grep -rho isSuppressedStats src/components/ \| wc -l` | **3**（均在 `StatsCollapse.vue`） |
| 模板总数 | 运行时 `TEMPLATES.length` | **148**（静态 118 + 自定义 30） |
| 模板顺序 | 快照深比较 | **一致** |

### 回滚方式

纯新增目录 + 删除一个文件，`revert` 即彻底回退：

```bash
git revert <本轮 commit>        # 或直接不合并该分支
# 手工回退等价于：
git rm -r src/logic/templates src/tests/fixtures src/tests/templates-split-equivalence.test.ts
git checkout origin/master -- src/logic/templates.ts functions/api/save.ts
```

风险面：只有 `src/logic/templates*` 与一行 import 路径，**不动** store/组件/后端逻辑。

---

## 第 2 轮（E2）· 抽出共享像素规格 `pixelSpec` ✅ 已完成

**分支**：`refactor/cleanup-e2e4`（叠在 E1 `refactor/templates-split` 上）

### 做什么

导出与视频/图片渲染两条路径各自维护了一套格子像素常量（列宽、间距、标题高、圆角…），
把它们收到 `src/logic/pixelSpec.ts` 一处定义，两个渲染器**引用同一份**，参数化（cols/rows →
尺寸）而不是复制粘贴。

### 为什么不丢功能

- 只做"提取常量 + 让两处引用它"，输出像素值必须与现在**逐个相等**。
- 验收用**像素级对比**而不是"看着一样"：同一 grid 数据分别用旧/新代码渲染，
  canvas `toDataURL` 或逐像素 diff 必须 0 差异；再补一单纯函数测试断言
  `pixelSpec` 对小/中/大尺寸的返回值等于当前写死的数值表。

### 验收命令

```bash
npm run build && npm run typecheck && npm run check
npx vitest run            # 含新增的 pixelSpec 单测 + 渲染等价性
grep -c otherTrending src/components/Search.vue   # 4（每轮都复查）
ls src/logic/statsOrder.ts
grep -rho isSuppressedStats src/components/ | wc -l  # 3
```

### 回滚方式

新增 `pixelSpec.ts` + 两个渲染器改为引用；`git revert` 即回到各自写死的常量。

### 实测结果（2026-12-05，commit `9baa7e5`）

重复常量（抽之前各写一份的地方）：

| 常量 | 值 | 出现位置 |
|---|---|---|
| `CELL_WIDTH` | 300 | `canvasDraw.ts:9`、`hanglaDraw.ts:27` |
| `CELL_HEIGHT` | 467.5（=300 ÷ 120/187） | `canvasDraw.ts:10`、`hanglaDraw.ts:29` |
| `LABEL_HEIGHT` | 62.5 | `canvasDraw.ts:12`、`hanglaDraw.ts:31` |
| `BORDER_WIDTH` | 4 | `canvasDraw.ts:11`、`hanglaDraw.ts:33` |
| 内边距 | 60 | `canvasDraw.ts:101`、`canvasDraw.ts:210`、`hanglaDraw.ts:35` |
| 标题区高 | 160 / challenge 250 | `canvasDraw.ts:209`、`hanglaDraw.ts:37` |
| 水印区高 | 60 / 带码 180 | `canvasDraw.ts:23-24`、`hanglaDraw.ts:39` + `:239` 的裸 60 |
| 视频卡宽基准 | 864（=1080×0.8） | `video-export.ts:93-96`（0.8 还用在 `maxCardW/H`） |
| 标签条高/卡宽 | 25/120 | `video-export.ts:160` |
| 投影/描边/字号 | 10、20、10、80、80（× scale） | `video-export.ts:167-171` |
| 卡片长宽比 | 120/212、120/187 | `video-export.ts:99` |

同值但**语义不同、故意没合并**：`canvasDraw.ts` 里 `getFooterLayout()` 的 160/320（页脚高度）、
`hanglaDraw.ts` 的 `SUBTITLE_HEIGHT = 60`（副标题行高，不是内边距）。

等价性守卫：`tests/pixel-spec.test.ts` 对着 `tests/fixtures/pixel-spec.baseline.json`
（抽取**前**的快照；由临时探针先用正则从三个源文件抠出字面量核对、再用旧公式生成）
逐字节比较 16 组图片导出配置 + 9 组视频导出配置，共 4 个断言全绿。

自查：`git diff -U0 | grep -E "^[-+].*[0-9]"` → 所有含数字的改动行都是 `-`（被搬走的声明），
唯一 `+` 含数字的行是原注释 `// ~width * 0.08`。没有一处数值变化。

基线：build 绿 / typecheck 绿 / check 绿（7 迁移 5 表 32 列 9 索引）/ vitest 66 文件 377 用例，
红灯仍是那 2 个已知文件（376 通过）；守卫 4 / 在 / 3；`TEMPLATES.length = 148` 未变。
耗时约 25 分钟（其中一半花在写抽取前的快照探针）。

---

## 第 3 轮（E3）· 删死代码目录 `src_legacy_backup/` ✅ 已完成

**分支**：`refactor/cleanup-e2e4`（同上，未从 master 切 — 三轮叠在 E1 上）

### 做什么

删除仓库里遗留的 `src_legacy_backup/`（旧版源码整目录备份，无任何 import 指向它）。

### 为什么不丢功能

- 先**证明无人引用**再删：`grep -rn "src_legacy_backup" --include=*.ts --include=*.vue --include=*.json .`
  必须只命中自身与 git 无关文件；再确认 `vite build` 的产物大小不变。
- 历史不丢：文件仍在 git 历史里，`git show <old>:src_legacy_backup/...` 可取回。

### 验收命令

```bash
grep -rn "src_legacy_backup" src functions shared workers scripts tests || echo "0 引用"
npm run build && npm run typecheck && npm run check
npx vitest run
```

### 回滚方式

```bash
git revert <commit>   # 目录整块回来
```

### 实测结果（commit `47d8dea`）

- 删前规模：`find src_legacy_backup -type f | wc -l` = **32 个文件**，`du -sh` = **309K**。
- 引用检查：`grep -rn "src_legacy_backup"`（排除自身 / node_modules / dist / .git）只命中
  `docs/REWRITE-PLAN.md` 的计划正文与 `README.md` 一句「仍在仓库里」；
  `src/ functions/ shared/ workers/ scripts/ tests/`、`wrangler.toml`、`.github/` 全部 **0 引用**。
- 删前后数字完全一致：build 绿、check 绿（7/5/32/9）、vitest **66 文件 377 用例**、
  红灯仍是同样那 2 个文件（376 通过）、守卫 4 / 在 / 3、`TEMPLATES.length = 148`。
- README 那句「仍在仓库里」同步改成了已删除 + `git show <old>:src_legacy_backup/...` 取回方式。
- 耗时约 8 分钟。

---

## 第 4 轮（E4）· Prettier ⚠️ 配置就位、`--write` 待所有分支合并后再做

**分支**：`refactor/cleanup-e2e4`

状态：`.prettierrc` / `.prettierignore` / `format:check` 已就位，**没有跑 `--write`**。
原因：`feat/oshi-2026` 还在等合并，全库格式化会产生几百行纯格式 diff，与它必冲。
等所有在途分支合并完，单独开一轮跑 `npx prettier --write .` 并复跑本文末尾的三条回归检查。

### 做什么

加 `.prettierrc`（与现有风格对齐：4 空格、单引号、无分号、printWidth 100），
`npx prettier --write` 全量格式化，`format:check` 挂进 CI。
**保留 oxlint 不动**（`tests/tooling-scripts.test.ts` 硬断言）。

### 为什么不丢功能

- 格式化**不改语义**：验收的核心是"格式化前后测试与构建结果完全一致"，
  而不是"看着整齐"。
- 为了不把格式 diff 混进逻辑 diff，这一轮独立成分支、单独一次 commit（纯格式）。
- 逐文件核对：`git diff --stat` 只应有空白/引号/逗号差异；
  任何 `+`/`-` 出现非格式内容就停下。

### 验收命令

```bash
npx prettier --check .        # 全绿
npm run lint                  # 仍是 oxlint，0 error
npm run build && npm run typecheck && npm run check
npx vitest run                # 与第 3 轮结束时的通过数完全一致
grep -c otherTrending src/components/Search.vue   # 4
ls src/logic/statsOrder.ts
grep -rho isSuppressedStats src/components/ | wc -l  # 3
```

### 回滚方式

纯格式 commit，`git revert` 安全；也可以 `.prettierignore` 把某个目录排除后重跑。

### 实测结果（本轮只做配置，不写文件）

风格是**读代码判定的**，不是拍脑袋：

| 项 | 依据 | 取值 |
|---|---|---|
| 缩进 | `functions/`、`src/stores/`、`src/logic/` 顶格代码清一色 4 空格（`Search.vue` 模板里的 2 空格是 Vue 惯例） | `tabWidth: 4` |
| 引号 | `from '...'` 141 处 vs `from "..."` 10 处 | `singleQuote: true` |
| 分号 | **113 个文件无分号** vs 42 个有（有分号的多是老文件 `canvasDraw.ts`/`functions/api/*.ts`） | `semi: false` |
| 行宽 | 全库 31178 行里 >100 有 2088 行（6.7%）、>120 有 640 行（2.1%） | `printWidth: 120` |
| 尾逗号 | `all` 比 `es5`/`none` 更贴近现状（不合规文件数 147 < 154 < 161） | `trailingComma: "all"` |
| 换行 | 工作区是 CRLF（`core.autocrlf=true`，Windows），固定 `lf` 会把每个文件都判红 | `endOfLine: "auto"` |

`npx prettier --check .` 统计：**169 个文件在检查范围内，146 个不合规（86%）**。
分布：`src/` 65、`tests/` 49、`functions/` 14、`shared/` 4、`scripts/` 4、`workers/` 2、
根配置 6（含 `package.json`、`tsconfig*.json`、`index.html`）、`.vscode/` 1。
（按行宽分档：90 → 161 不合规、100 → 151、110 → 148、120 → 146，说明这仓库的行宽本来就是
按手写习惯散着的，先选最省的那一档。）

`package.json` 只加了 `"format:check": "prettier --check ."` 和 `prettier` devDependency（lock 只 +17 行）。
`lint` 仍是 oxlint、`check` 仍是 schema parity、`typecheck` 名字没动，也没加 `format`/pre-commit 钩子。
我自己新建的两个文件（`pixelSpec.ts`、`tests/pixel-spec.test.ts`）已单独 `--write` 过，保持合规。

耗时约 15 分钟。

---

## 每轮都必须复跑的三条"看不见的回归"检查

| 功能 | 检查 | 期望 |
|---|---|---|
| 热榜「其他 · N 票」桶 | `grep -c otherTrending src/components/Search.vue` | `4` |
| 桶排序修复 | `ls src/logic/statsOrder.ts` | 存在 |
| 票数 < 3 不显示 | `grep -rho isSuppressedStats src/components/ \| wc -l` | `3`（> 0） |
| 模板总数 | 运行时 `TEMPLATES.length` | 148（master 静态 118 + 自定义 30；`oshi-2026` 合入后 149/119） |
| 模板顺序 | `src/tests/templates-split-equivalence.test.ts` | 绿 |
