# 页面壳 `<GridPageShell>` 与页面标题语义

> 适用：`src/pages/Home.vue`（`/`）、`src/pages/ViewTemplate.vue`（`/t/:id`）、`src/components/GridPageShell.vue`
> 引入于 `refactor/page-shell`（2026-12）

## 1. 为什么有壳

以前两个页面各写一遍 `<Header /> + <GridEditor /> + <Footer />`，弹窗还是两套机制（首页走
`modalStore` 队列，渲染页走本地 `ref`）。同一个产品、同一个格子，出现两套真相。

现在：

```
Home.vue ─┐
          ├─> <GridPageShell> ─> Header / GridEditor / [标题+重置] / TemplateStats? / Footer
ViewTemplate.vue ─┘
                     弹窗渲染：App.vue 的 <ModalDispatcher>（读 modalStore 队列，全局唯一）
```

**只有一套弹窗机制**：两页都用

```ts
modalStore.openModal(Component, { show: true, onClose: () => modalStore.closeModal() }, MODAL_PRIORITY.XXX)
```

不允许再在页面里 `const showXxx = ref(false)`。`src/tests/grid-page-shell.test.ts` 有源码守卫。

## 2. 壳负责什么 / 不负责什么

| 负责 | 不负责 |
|---|---|
| 外层背景（由 `variant` 决定） | 自动弹窗的**触发时机**（两页不同：首页每天首次弹 Guide 并链 `tryShowTrending()`，渲染页不自动弹） |
| `<Header />`、`<GridEditor />`、`<Footer />` | `<GridEditor>` 内部行为 |
| 「当前模板:」按钮 + 「重置当前模板所有标签」按钮 | `modalStore` 的优先级语义 |
| | 弹窗的渲染（在 `ModalDispatcher`） |

> 2026-12 用户验收灰版后要求：**数据统计区 `<TemplateStats />` 与「应援小贴士」整块下线**
> （"不需要这个功能"，不是先藏起来）。`TemplateStats.vue` 组件文件已删除，
> `showStats` / `showTip` 两个 prop 一并移除，测试里改成断言**没有**。
> 后端 `/api/stats/:id` 与 `gridStore.loadStats()` 未删（`StatsCollapse.vue` 仍在用），
> `src/logic/statsOrder.ts` 也保留（`StatsCollapse.vue` 在用它的 `buildStatsSlotView`）。

## 3. 两页的差异

统计区与应援小贴士下线之后，**壳内部按 `variant` 分叉的地方只剩背景色一条**，
其余差异都在页面自己的 `#extra-actions` 插槽里（壳不感知）。

| 差异 | 表达方式 | 说明 |
|---|---|---|
| 背景色 `bg-white`（home）vs `bg-gray-50`（view） | `variant="home" \| "view"` → `bgClass` | **唯一仍保留的 variant 差异**，理由写在 `GridPageShell.vue` 的 `bgClass` 注释里（首页是编辑器要对齐白卡，渲染页是被分享的展示页要灰底衬托）。想统一时只改那一处 |
| 首页独有的「大家都在填」「加群交流」 | `#extra-actions` 插槽 | 壳里不写死这两个按钮 |
| 自动弹窗编排 | 留在各页 `onMounted` | 首页每天首次 Guide 并链 `tryShowTrending()`；渲染页不自动弹 |

## 4. 页面标题语义（2026-12 拍板）

### 4.1 结论：那个按钮上永远是**模板名**，不是用户标题

`GridPageShell` 的「当前模板:」按钮在**两页**点下去都是打开模板画廊（`emit('open-gallery')`
→ `tryShowTrending()` → `TemplateGalleryModal`）。它是"我现在用的是哪个模板 / 我来换一个"
的入口，不是"编辑我的标题"。

所以拍板：

| 决定 | 理由 |
|---|---|
| 按钮文案保持「当前模板:」，**不改**成「标题:」 | 改叫「标题」但点开是画廊 = 一个按钮表示两件事，比现在更迷惑 |
| `titleText` 传的是**模板名**，**不传用户标题** | 用户标题应该出现在"这张格子叫什么"的位置（格子画布的大标题，`GridEditor` 的 `mainTitle`），不是"当前模板"这个位置 |
| 按钮内容**永不空白** | 分享页 `/t/:id` 原来在 `currentTitle === ''` 时是空按钮，这是本次要修的 bug |

### 4.2 取值链只有一处：`src/logic/displayTitle.ts`

```ts
resolveDisplayTitle({ userTitle, defaultTitle, templateName })
// 顺序：userTitle → defaultTitle → templateName → '未命名模板'（全空兜底）

usePageShellTitle(store)   // 页面用的 computed：只喂 templateName / defaultTitle
```

取值链、trim、兜底全在这一个文件里，**两页都不许自己 `||` 一遍**：

```ts
// Home.vue / ViewTemplate.vue 完全一致
const pageTitle = usePageShellTitle(store)
```

```vue
<GridPageShell :title-text="pageTitle" ... />
```

链里保留了 `userTitle` 这一段（同一函数），是给"展示这张格子的标题"的场合用的；
`usePageShellTitle` 刻意不喂它，理由见 4.1。

壳内部还有最后一道兜底：`titleText` 传空串/纯空格时渲染 `未命名模板`
（`displayTitleText`），这样"以后谁传了个空值"也不会再把分享页变成空按钮。

### 4.3 历史事实（为什么会有两个名字）

| 位置 | 改之前 | 改之后 |
|---|---|---|
| `Home.vue` 的「当前模板:」 | `TEMPLATES.find(...).name`，兜底 `'默认模板'` | `usePageShellTitle(store)` |
| `ViewTemplate.vue` 的「当前模板:」 | `currentTitle` 原值，**无兜底**，空串 → 空白按钮 | `usePageShellTitle(store)` |
| `GridEditor` → 画布/导出的大标题 | `currentTitle \|\| currentConfig.defaultTitle` | **未动**（属 GridEditor 内部行为，本轮不碰；它少 `→ templateName` 这一跳，属另一个议题） |

## 5. 测试

`src/tests/grid-page-shell.test.ts` 用源码守卫 + 挂载守卫钉住：

- `ViewTemplate.vue` 不再出现 `showGuideModal` / `showFirstTimeGuide`；
- 两页都调用 `modalStore.openModal`（渲染页 ≥ 2 次）；
- 两个 variant 都**不渲染**统计区 / 没有「应援小贴士」，`TemplateStats.vue` 文件不存在；
- `variant` 分叉只剩背景色：同一 `titleText` 下两页的按钮文本、按钮集合、插槽渲染完全一致；
- 壳源码里没有「大家都在填」「加群交流」——这两个按钮只能从插槽进来；
- 标题兜底：空 store（`currentTitle === ''` 且无 `currentConfig`）下 `titleText` 非空；
  调用方传空串时壳渲染 `未命名模板`；`ViewTemplate.vue` 不再把裸 `currentTitle` 当按钮文案。

## 6. 二维码：默认必须有

用户口径（2026-12）：「除非刻意去关闭，不然都是默认有二维码的」。

现状本来就是默认开，本次**只锁死不新增**：

| 位置 | 现状 | 守卫 |
|---|---|---|
| `GridEditor.vue` | `const showQRCode = ref(true)` | `src/tests/qrcode-default-on.test.ts` |
| `exportGridAsImage()` | `showQRCode: boolean = true`（第 11 个形参） | 同上 |
| `GridEditor` → `exportGridAsImage(...)` | 末位传 `showQRCode.value`，没被丢掉 | 同上 |
| `canvasDraw.ts` | 判据是 `showQRCode !== false`（"没被显式关掉"而不是"被显式打开"） | 同上 |

### 6.1 两条已知路径（是行为，不是 bug）

1. **视频导出没有二维码**：`src/logic/video-export.ts` 是自己画的逐格动画画布
   （1080×1920 / `platform` 三档），**没有页脚水印区域**，整条路径不涉及 `qrCode`。
   要加就得先给视频帧设计一个放二维码的位置 —— 属新功能，不在本次范围。
   因此"图片有码、视频没码"是刻意现状，不要当成回归。
2. **`variant === 'challenge'`（自定义模板）没有 `qrCodeUrl` 时，二维码编的是
   `window.location.href`**：自定义模板没有稳定的 `/t/<id>` 可指，所以退回当前页地址。
   - 在 `/create` 上传流程里由 `CreateTemplate.vue` 显式传入 `${origin}/t/<新 id>` 的码，不受影响；
   - 如果**当前页是首页**（`/`），那二维码就指向首页。**这是已知行为，不是 bug**，扫码能回到站点，
     只是回不到"那一格"。
