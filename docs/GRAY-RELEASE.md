# 灰版发布包：`12-9-feature` → `master`

> 这份文件是**执行手册 + 人工验收单**，不是背景说明。
> 读者：Wayne（做验收）+ 后续接手的 agent（照着执行上线/回滚）。
>
> 最后核实时间：2026-12-09 17:45 左右（本机 Windows / `core.autocrlf=true`）。

---

## 0. 现状速览（**已核实**，不是转述）

| 项 | 事实 |
| --- | --- |
| 分支 | `12-9-feature`，HEAD `7ca85c4` |
| 远端 | `origin/12-9-feature` = `7ca85c4`（一致，`push_rc=0`） |
| 相对 master 的 commit | **26 个** = 23 个功能/重构（含一条 PRD 文档）+ 本轮 3 个（构建修复 + 本文档） |
| 生产 | `origin/master` = **`da38866`**（上线 `932011a` + 事故修复 `da38866`） |
| 生产实测 | `oshigrid.me` 与 `anime-role-grid.pages.dev` 同一个 bundle `index-C1_-A3OR.js`；`/t/oshi-2026` 均 200 |
| 灰版 | `https://12-9-feature.anime-role-grid.pages.dev/`（HTTP 200） |
| 灰版**实际部署的代码** | 推送 `5620171` 后已重新部署，实测首页 bundle 换成 `index-C1_-A3OR.js`，且
`FirstTimeGuide` chunk 里已含 `min-h-[96px]` / `text-[13px]` / `先随便看看全部模板` → **= 当前 HEAD**（详见 §5.2） |
| `npm run build` | 本文件写作时**本来是红的**（`0fe111b` 引入 TS2532），已修 → 现在绿，6.1s |
| `npx vitest run` | 75 文件 / 473 测试，**2 红**（`trending-diagnose-script`、`hangla-tier-ring-inset`），两者与 `origin/master` 版本逐字节相同 → **master 既有的 CRLF 问题** |
| 三条功能守卫 | `grep -c otherTrending src/components/Search.vue` = **4**；`src/logic/statsOrder.ts` **存在**；`grep -rho isSuppressedStats src/components/ \| wc -l` = **3** |
| 模板总数 | 静态 118 + `oshi-2026` = 119，加自定义 30 = **149** |
| 后端 / DB | **无迁移、无 schema、无行为变更**。`functions/` 只有两处：`save.ts` 的 import 改成
`templates/index`（模板拆目录后的必然产物，解析结果同一个模块）+ `stats/[templateId].ts` **只改注释** |
| 合并方式 | `origin/master` 是 HEAD 的**祖先**（可快进）—— 但仍用 `--no-ff` 造合并 commit，
理由见 §4.2（快进后没有单个可 revert 的 M） |

---

## 1. 22 个 commit 做了什么（8 类，写"用户能感知到什么"）

### ① 2026 新番热榜 tab —— 用户：一进搜索就有"今年的番"，不用再翻日/周/总
- `Search.vue` 4 个 tab 并列：**2026 新番（默认）/ 日榜 / 周榜 / 总榜**，tab 选择存 `localStorage`。
- 2026 tab 读**静态快照** `src/data/bgm-2026-top.json`（100 条，Bangumi heat 排序），零请求、零额度。
- 卡片在手机上是 **3 列**：封面 + 名字，**点一下直接把这部番填进当前格子**（不是先选中再确认）。
- 快照坏了只影响这一个 tab，日/周/总照常（有兜底文案）。

### ② `oshi-2026` 模板 —— 用户：多一个"年度总结"表，15 格，一看就是今年的
- 5×3 = 15 格，`label: 主推`，`badge: recommend`（⭐）。
- 名字 `2026 年度总结`；默认标题 `我的动漫喜好果然有问题`。
- 15 个奖项已按用户新词表落定（含"最难绷 / 看得烧心 / 难以理解"，旧的"最童"等已删）。
- 落在 `src/logic/templates/fun.ts`，分类 `fun`。

### ③ 模板画廊 —— 用户：一开画廊先看到新模板；模板多了能搜
- `PINNED = ['oshi-2026','anime_2026_jan','char_2026_jan','cup_size','xp_3x3']`，`oshi-2026` 在**最前**，且 PINNED 整组排在 HOT 之前。
- 顶部搜索框（占位符 `搜索模板名称 / 标签 / ID`），命中 name / label / id。
- `⭐推荐` 快捷筛选 chip（`badge === 'recommend'`）。

### ④ 二维码 —— 用户：图被转进 QQ/微信群，扫了**能打开**
- 二维码只编码 `https://anime-role-grid.pages.dev/t/<模板id>`（`SHARE_QR_ORIGIN` + `resolveQrTarget()`）。
  原因：QQ/微信内置浏览器拦 `oshigrid.me`，`*.pages.dev` 能开。
- 站内路由 / 复制链接 / 分享按钮**仍是当前域名**（不受拦截影响）。
- 没有 templateId 时退回首页，绝不编码 `/t/undefined`。
- 二维码右侧画一行 `扫码获取同样模板！`（`canvasDraw.ts` 的 `QR_CAPTION`）。
- 二维码**默认开着**，有回归守卫（`qrcode-default-on.test.ts`）。

### ⑤ 下线两块内容 —— 用户：格子下方更干净了
- 删 `src/components/TemplateStats.vue`（"数据统计"整块）+ "应援小贴士"。
- **不是藏起来**：组件文件已不存在，测试改成断言"没有"。
- `src/logic/statsOrder.ts` 与 `StatsCollapse.vue` **保留不动**（我的格子页还在用）。

### ⑥ 「切换模板」按钮 —— 用户：滚动到导出按钮那里就能换模板
- 位置：`GridActionButtons.vue` **最上方**，在「保存高清图片」**之前**。
- 视觉：满宽 `btn-outline-primary-lg` + `text-lg`，与主按钮**同级**（描边 vs 实心区分意图）。
- 右侧显示**当前模板名**（`truncate`，窄屏能收缩）——既是入口也是状态指示器。
- 点击 `emit('open-gallery')`：**直奔画廊**，不再先弹"热门推荐"。
- 「热门推荐」仍会按原策略自动弹（入场逻辑没被破坏）。

### ⑦ 每日推荐弹窗 —— 用户：每天第一次进来，能一键开始"2026 年度总结"
- `FirstTimeGuide.vue` 每天一次（`localStorage.lastGuideDate`）。
- `FEATURED_IDS = ['oshi-2026','classic','9comic']` —— **由人指定，不按填写量排序**
  （否则新模板永远是 0 票，弹窗里永远只有老面孔）。
- 三张卡：手机友好（`min-h-[96px]`、名字 13px），**点了真的切模板**（以前只 `emit('close')`）。
- 底部一行「先随便看看全部模板 →」。

### ⑧ 内部重构（用户**不可感知**，但决定了后面能不能改得动）
- 弹窗统一进 `modalStore`；抽出 `GridPageShell.vue`（渲染页 / 分享页共用外壳）。
- 页面标题收敛成一条兜底链 `src/logic/displayTitle.ts`（分享页不再出现空按钮）。
- `templates.ts` 1549 行 → `src/logic/templates/` **12 个文件**，拼接顺序不变（等价性有快照守卫）。
- 抽 `pixelSpec.ts`：图片 / 榜 / 视频导出共用同一套像素规格。
- 删 `src_legacy_backup/`（32 文件 / 309K 死代码）。
- 加 `.prettierrc` / `.prettierignore` / `format:check`（**不跑 `--write`**，不制造无关 diff）。

---

## 2. 人工验收清单（**手机优先**，按顺序做）

> 手机端怎么开灰版：微信/QQ 里 **不要**用 `oshigrid.me`，直接用
> `https://12-9-feature.anime-role-grid.pages.dev/`（或先复制到系统浏览器）。
>
> **前提**：本轮修复（`0fe111b` 的 TS 报错）已推送为 `5620171` 并重新部署完成（已核实）。
> 若看到的是旧版本（弹窗里卡片还是 `text-[10px]` 的硬编码三张、没有「先随便看看全部模板」），
> 说明部署没完成，**M2 会不过**（那不是回归，见 §5.2）。
> 每条都写清"看什么 / 怎么算通过"。

### 第 1 轮 · 手机，5 分钟能验完（**先做这轮**）

- [ ] **M1 首屏不炸**：打开灰版首页 → 格子正常显示，不白屏、不弹红色报错。
      *通过*：能看到一个可点的格子 + 「保存高清图片」按钮。
- [ ] **M2 每日弹窗 + 点卡真的切模板**：首页首次进入弹出"推荐模板"，
      点第一张卡（2026 年度总结）→ **弹窗关闭且格子变成 15 格年度评奖表**。
      *通过*：格子标题变成 `我的动漫喜好果然有问题`，格子数是 5 列 × 3 行。
      *注意*：当天已弹过就不再弹（`localStorage.lastGuideDate`），换无痕窗口验。
- [ ] **M3 切换模板在主按钮上方**：滚到页面底部操作区 →
      最上面是「切换模板」（满宽、和「保存高清图片」一样大），右侧写着当前模板名。
      *通过*：点它 → **直接进模板画廊**，没有先弹"热门推荐"。
- [ ] **M4 画廊置顶 + 搜索**：画廊第一张是「2026 年度总结」（⭐推荐 chip）；
      搜索框输入 `2026` → 列表收窄到相关模板。
      *通过*：输入 `9comic` 能找到"构成我人生的 9 部漫画"。
- [ ] **M5 2026 新番 tab 能填格子**：回到搜索，tab 默认停在「2026 新番」，
      卡片是 **3 列**、有封面和名字；**点一张卡 → 直接填进当前格子**。
      *通过*：格子出现这部番的封面（不是只高亮选中）。
- [ ] **M6 导出图片有二维码且能扫开**：勾选二维码（默认已开）→ 保存高清图片 →
      长按保存 → 用手机扫图里的码。
      *通过*：打开的地址是 **`https://anime-role-grid.pages.dev/t/<模板id>`**（不是 oshigrid.me），
      且码右边有 `扫码获取同样模板！`。
- [ ] **M7 统计区已下线**：格子下方**没有**"数据统计"表格，也**没有**"应援小贴士"。
      *通过*：格子 → 操作按钮之间没有多余区块。

### 第 2 轮 · 手机，回归（确认没被改坏）

- [ ] **M8 搜索 + 上传都能用**：搜索一个角色 → 点选填入格子；也试一次本地上传图片。
- [ ] **M9 拖拽排序**：长按格子拖动换位，松手后位置保留（刷新后还在）。
- [ ] **M10 日/周/总榜仍可用**：切「日榜」「周榜」「总榜」→ 各自能出内容或出"人话"的空态提示。
- [ ] **M11 分享页**：导出的分享链接 `/t/<id>` 在手机打开 → 格子正常渲染，
      顶部标题不是空白按钮。
- [ ] **M12 自定义模板（challenge 变体）**：随便做一个自定义模板 → 导出图片正常（不报错）。

### 第 3 轮 · 桌面（快速过一遍，3 分钟）

- [ ] **D1** 桌面首页布局没塌（格子居中、操作区不重叠）。
- [ ] **D2** 2026 tab 在桌面是 4–5 列（不是被手机样式绑死 3 列）。
- [ ] **D3** 画廊搜索、⭐推荐 chip、PINNED 排序与手机一致。
- [ ] **D4** 浏览器控制台无新报错（尤其二维码/导出路径）。

### 第 4 轮 · 只有上线后才验（**合并 master 之后**，见 §3）

- [ ] **P1** `https://oshigrid.me` 首页 = 灰版首页（同一版本）。
- [ ] **P2** `https://oshigrid.me/t/oshi-2026` 能打开（新模板的分享页存在）。
- [ ] **P3** 手机上**扫码**落到 `pages.dev` 能开（生产域名的二维码本来就不该出现）。
- [ ] **P4** 线上导出图片的二维码在微信里扫得开。

---

## 3. 上线顺序

### 3.0 先修一个坑（**必须做，否则会推错东西**）

> **已核实**：本地 `master` 现在指向 `e17af3b`（那是一个 **feature 分支上的** commit：
> `docs: PRD for 2026 主推表…`），而 `origin/master` 是 `0f034d1`（生产）。
> 直接 `git checkout master && git merge 12-9-feature` 会变成"在错误的基上快进 22 个 commit"。

```bash
git fetch origin
git branch -f master origin/master      # 只动本地指针，不推
git checkout master && git log --oneline -1   # 必须是 0f034d1
```

### 3.1 合并前门槛（全部要绿）

```bash
npm run build          # 必须 0 退出（本文件已修掉 0fe111b 的 TS2532）
npx vitest run         # 允许 2 红：trending-diagnose-script / hangla-tier-ring-inset（见 §5.1）
npm run check          # schema parity：7 迁移 / 5 表 / 32 列 / 9 索引
# 三条功能守卫
grep -c otherTrending src/components/Search.vue          # 4
ls src/logic/statsOrder.ts                               # 存在
grep -rho isSuppressedStats src/components/ | wc -l      # 3
```

### 3.2 合 master

```bash
git checkout master
git merge --no-ff 12-9-feature -m "release: 2026 年度总结 + 2026 新番榜 + 灰版返工（22 commits）"
npm run build && npx vitest run      # 合并后再跑一次，防冲突解决带进问题
git push origin master               # 不许 force
```

> 推送后 Cloudflare Pages 会**自动**从 `master` 构建生产（仓库里没有 `.github/workflows`，
> 部署走 Pages 的 Git 集成）。等构建完成再验 §2 第 4 轮。

### 3.3 生产验证

1. 打开 `https://oshigrid.me` → §2 第 4 轮 P1–P4。
2. 手机扫码（微信/QQ）→ 必须落到 `pages.dev`。
3. 抽查一个老模板的分享页 `/t/classic` → 没有回退成旧标题/空按钮。

### 3.4 合并后收尾

- `12-9-feature` 保留不删（灰版继续当下一轮的预览环境）。
- **已上线（2026-12-10 凌晨）**：
  - 合并 commit：`932011a`（`--no-ff`，父 = `0f034d1`）
  - 事故修复：`da38866`（templateId 字符集 + `-`，见 §7）
  - 生产 `oshigrid.me` 与 `anime-role-grid.pages.dev` 实测同一个 bundle `index-C1_-A3OR.js`

---

## 4. 回滚预案（目标：**5 分钟内**回到 `0f034d1`）

### 4.1 最快路径 · Cloudflare 控制台回滚（**~1 分钟，不动 git**）

1. Cloudflare Dashboard → Pages → `anime-role-grid` → **Deployments**。
2. 找到 `0f034d1` 对应的那次生产部署（合并前的最后一次）。
3. 「⋯」→ **Rollback to this deployment**。
4. 刷新 `https://oshigrid.me` 确认回到旧版。

> 这一步只回滚**静态前端**。本次无迁移、无 schema 变更；`functions/` 只有两处：
> `save.ts` 的 import 改成 `templates/index`（行为相同）+ 一处注释 —— 所以**不强行**回滚
> Worker；但若保存接口异常，可与 4.1 同时把 Worker 跟着 master 回退（两者同仓同部署）。

### 4.2 稳妥路径 · git 回滚（保留历史，可追溯）

```bash
git checkout master
git log --oneline -3                      # 找到合并 commit M
git revert -m 1 <M>                       # 生成一个"撤销合并"的新 commit
npm run build && npx vitest run
git push origin master                    # 不许 force
```

### 4.3 紧急路径（**只在 4.1/4.2 都不可用时**）

```bash
git checkout master
git reset --hard 0f034d1
git push --force-with-lease origin master   # ← 唯一允许的 force，且必须先通知 Wayne
```

### 4.4 回滚后要做的三件事

1. 灰版 `12-9-feature` **不动**（它是预览环境，不是生产）。
2. 把回滚原因写进 `docs/GRAY-RELEASE.md` 末尾的「事件」小节（追加，不覆盖）。
3. 若回滚涉及"某个功能必须砍掉重做"，**先在 `12-9-feature` 上修好再走一次 §3**。

---

## 5. 已知红灯 / 已知坑

### 5.1 两个红灯：**master 既有，与本次 22 个 commit 无关**

| 测试 | 现象 | 真因（已核实） |
| --- | --- | --- |
| `tests/trending-diagnose-script.test.ts` | `SyntaxError: Invalid or unexpected token` | `scripts/diagnose-trending.mjs` 在 Windows 检出下是 **CRLF**，首行 `#!/usr/bin/env node` 变成 `node\r\n`，vitest 的 ESM 变换报错。**`node` 直接 import 这个文件是成功的**（已实测），只有 vitest 变换挂。 |
| `tests/hangla-tier-ring-inset.test.ts` | `expected '' to contain 'overflow-hidden'` | 测试用 `template.indexOf('<div\n        v-for=…')` 定位行标签；源文件是 CRLF，`\n` 前有 `\r`，永远匹配不到 → 切片得到空串。**断言的前提没变，是字符串匹配被换行符打败**。 |

证据：这两个测试文件与 `origin/master` 上的版本**逐字节相同（仅换行符差异）**；
仓库**没有 `.gitattributes`**，`core.autocrlf = true`。

→ 结论：**在 LF 检出的环境（Linux CI / Pages 构建机）上它们是绿的**；在 Windows 本地必红。
它们**不影响 `npm run build`**，也不影响部署。

### 5.2 灰版曾落后一个 commit（**已修复并已重新部署**）

- `0fe111b` 引入的 `first-time-guide-featured.test.ts` 有一处 `noUncheckedIndexedAccess`
  类型错误（`m![1].split`），导致 `npm run build` 的 `vue-tsc -b` 失败
  → Pages 那次构建失败 → 灰版停在 **`4c92808`**（旧硬编码弹窗）。
- 核实方式：旧灰版的 `FirstTimeGuide` chunk 里**没有** `min-h-[96px]` / `text-[13px]` /
  `先随便看看全部模板`，卡片是 `text-[10px]` 写死文案；而 `export` chunk 里**有**
  `扫码获取同样模板！` 和 `anime-role-grid.pages.dev`。与 `git show 4c92808:src/components/FirstTimeGuide.vue`
  完全吻合（那一版确实没有 `emit('select')`）。
- 本轮已修（`(m![1] ?? '')`），`npm run build` 绿（6.1s），推送为 `5620171`
  → Pages 重新部署后实测：`FirstTimeGuide` chunk 已含 `min-h-[96px]` / `text-[13px]` /
  `先随便看看全部模板`，`export` chunk 仍含 `扫码获取同样模板！` + `pages.dev`。**灰版现在 = HEAD。**

### 5.3 本地 `master` 指针偏移

见 §3.0。**上线前必须 `git branch -f master origin/master`。**

---

## 6. 与"派单描述"不一致的地方（逐条写在下面，供复核）

1. **"构建现状 `npm run build` ✅ ~5s"** —— 写作时不成立：`0fe111b` 的测试文件触发
   `TS2532: Object is possibly 'undefined'`，`vue-tsc -b` 失败。已修 → 现在 ✅ 6.1s。
   副作用：`0fe111b` 那次 Pages 构建应该是失败的，灰版因此落后一个 commit（§5.2）。
2. **"灰版 `12-9-feature` 可验收"** —— 写作时灰版实际停在 `4c92808`（旧硬编码弹窗，
   验收单 **M2 必不过**）。已推送修复 `5620171` 并确认重新部署，**现在可以验收了**。
3. **"本地 master = 0f034d1"** —— 不成立：本地 `master` = `e17af3b`（feature 分支上的 PRD commit），
   `origin/master` 才是 `0f034d1`。
4. **`PINNED` 不再是单个置顶** —— 现在是 5 个元素的数组（`oshi-2026` 居首），
   排序规则是"PINNED 按数组顺序排在 HOT 之前"。描述里的 `PINNED[0]` 成立，但别误以为只置顶一个。
5. **两个红灯的成因** 不是"断言失败/脚本坏了"，而是 **Windows CRLF**（§5.1）。
   修法不同：加 `.gitattributes` + 重规范化，而不是改断言。
6. **"22 个 commit"** —— 实际是 **23 个**（多一条 `e17af3b docs: PRD`），本轮又 +3。
7. **"没有任何 `functions/` 变更"**（我上一版写错了）—— 有两处，见 §0 表：
   一处 import 路径（拆目录必需）、一处注释；**没有行为变更**。

---

## 7. 事件记录（只追加）

- `2026-12-09` 建文件。修 `first-time-guide-featured.test.ts` 的 TS2532
  （commit `c75d67b`，已推 `5620171`）；灰版已重新部署到 HEAD（实测 chunk 换新）；
  核实本地 `master` 指针偏移（`e17af3b` ≠ `origin/master`）。
- `2026-12-10 00:20` **上线**：`git branch -f master origin/master` → `--no-ff` 合并为 `932011a` →
  推送成功（`0f034d1..932011a`，`push_rc=0`）。生产实测：`index-C1_-A3OR.js`；
  `FirstTimeGuide` chunk 含 `min-h-[96px]` / `text-[13px]` / `先随便看看全部模板`；
  `export` chunk 含 `扫码获取同样模板！` + `anime-role-grid.pages.dev`；
  `/t/oshi-2026` 两个域名均 200；`POST /api/save {}` → 400 `Invalid payload`（函数已加载，校验生效）。
- `2026-12-10 00:30` **事故：新模板自己的校验把新模板拒了。**
  `TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_]{1,64}$/` 不含 `-`，而 `oshi-2026` 是第一个带 `-` 的内置 id。实测：
  - `GET /api/stats/oshi-2026` → **400 `Invalid template ID`**
  - `POST /api/save {templateId:"oshi-2026"}` → **400 `Invalid payload`**（前端会弹「保存失败」）
  即新模板的存档 / 分享 / 统计整条链路都断了；经典模板不受影响，所以灰版手工验收没暴露。
  修法：两处字符集加 `-`（`932011a` → `da38866`），并加守卫
  `tests/template-id-charset.test.ts`（从源码取正则 + 拿 `TEMPLATES` 每个真实 id 逐个试 + 断言两处同一份）。
  修复后实测 `GET /api/stats/oshi-2026` → **200 `{}`**（EMPTY：还没有存档/贡献者）。
- `2026-12-10 00:40` **另一个既有问题（未修，与本轮发布无关）**：`/api/stats/<有数据的模板>`
  全部 **503 `Statistics are temporarily unavailable`**（`getStats` 抛错且无缓存可降级）：
  实测 `classic` / `9comic` / `extended` / `custom_1x1` 全中；`oshi-2026` 因走 EMPTY 分支反而 200。
  证据：本轮对该文件的改动**只有一行注释**，且灰版（旧部署）同样 503 → 与发布无关，属 D1 侧。
  **当前无用户可见影响**：`StatsCollapse.vue` 已无任何页面在用（`grep -rn StatsCollapse src` 只有它自己）；
  `/api/trending` 与 `/api/trending-templates` 实测 200，热榜正常。
