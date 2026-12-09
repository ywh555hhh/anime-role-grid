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
| `<TemplateStats />`（`showStats`） | 弹窗的渲染（在 `ModalDispatcher`） |
| 应援小贴士（`showTip`） | |

## 3. 允许保留的差异（都用 props / 插槽显式表达）

| 差异 | 表达方式 | 说明 |
|---|---|---|
| 背景色 `bg-white` vs `bg-gray-50` | `variant="home" \| "view"` | **本轮允许保留不同**，理由写在 `GridPageShell.vue` 的 `bgClass` 注释里（首页是编辑器要对齐白卡，渲染页是被分享的展示页要灰底衬托）。想统一时只改那一处 |
| 统计区 | `show-stats` | 只有渲染页有 |
| 应援小贴士 | `show-tip` | 只有渲染页有 |
| 首页独有的「大家都在填」「加群交流」 | `#extra-actions` 插槽 | 壳里不写死这两个按钮 |

`showStats` / `showTip` 不传时默认跟随 `variant`（`view` → true），显式传值优先。

## 4. 页面标题语义（**待拍板，本轮没有硬改**）

`GridPageShell` 只接一个 `titleText` prop，**传哪个由调用方决定**。

现有代码事实（逐条可核对）：

| 位置 | 传的值 | 显示 |
|---|---|---|
| `Home.vue` | `currentTemplateName` | 模板名（`TEMPLATES.find(...).name`，兜底 `'默认模板'`） |
| `ViewTemplate.vue` | `currentTitle` | 用户标题（`userDefinedTitles[currentTemplateId]`，未设置时是 `''`） |
| `GridEditor` → 导出的图/画布 | `currentTitle \|\| currentConfig.defaultTitle` | 用户标题，兜底**模板的 defaultTitle**，不是模板 name |

也就是说，需求里那条「页面标题 = 用户标题（`currentTitle`），为空时回落到模板 name」
**与现有代码不符**：

1. 渲染页的「当前模板:」按钮当前**没有兜底**，`currentTitle` 为空时这里就是空白；
2. 首页显示的是**模板名**（因为那个按钮对首页用户是"我来换模板"的入口，显示用户标题会指错东西）；
3. 全仓库的兜底链是 `currentTitle → currentConfig.defaultTitle`，从来没有 `→ currentTemplateName` 这一跳。

按「跟现有代码不符先停下汇报」的约定，本轮**没有**把两页的取值改成同一条兜底链，
只把取值点收敛成 `titleText` 一个 prop。等拍板后再改两行调用方即可：

```ts
// 若采用「user title，空则回落模板名」
const pageTitle = computed(() => currentTitle.value || currentTemplateName.value)
```

需要注意的副作用：首页那个 label 是「当前模板:」，一旦改成用户标题，文案也得跟着改（否则名不副实）。

## 5. 测试

`src/tests/grid-page-shell.test.ts` 用源码守卫 + 挂载守卫钉住：

- `ViewTemplate.vue` 不再出现 `showGuideModal` / `showFirstTimeGuide`；
- 两页都调用 `modalStore.openModal`（渲染页 ≥ 2 次）；
- `variant='view'` 渲染统计 + 小贴士，`variant='home'` 两者都不渲染；
- 壳源码里没有「大家都在填」「加群交流」——这两个按钮只能从插槽进来。
