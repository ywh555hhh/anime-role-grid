import { computed, unref } from 'vue'
import type { useGridStore } from '~/stores/gridStore'

/**
 * 页面标题（`<GridPageShell>` 上那个「当前模板:」按钮里的字）到底显示什么。
 *
 * 背景：首页 `/` 原来显示 `currentTemplateName`（有兜底），渲染页 `/t/:id` 原来显示
 * `currentTitle`（用户标题，未设置时是**空字符串**，所以分享页那个按钮可能是空的）。
 * 同一个按钮两种值、其中一种会空 —— 这里收成**一条链**，两页都走它。
 *
 * 为什么不把用户标题放进这条链（2026-12 拍板）：
 * 这个按钮在**两页**点下去都是打开模板画廊（换模板），语义是"我现在用的是哪个模板"。
 * 一个按钮不能同时表示"当前模板"和"我的标题"两件事，所以这里显示**模板名**，
 * 用户标题不参与；用户标题本来就已经画在格子的大标题上（`GridEditor` 的 mainTitle）。
 *
 * 想拿"这张格子的标题"时，同一个函数传 `userTitle` 即可（顺序：userTitle → defaultTitle
 * → templateName → 未命名模板），语义留在这一处，别在页面里另写一遍。
 */

/** 链路兜底：所有来源都空时显示这个，保证按钮**永不空白** */
export const UNTITLED_TEMPLATE = '未命名模板'

export interface DisplayTitleSources {
    /** 用户自己起的标题（`currentTitle`）。只在"展示这张格子的标题"时才传 */
    userTitle?: string | null
    /** 模板自带的默认标题（`currentConfig.defaultTitle`） */
    defaultTitle?: string | null
    /** 模板名（`currentTemplateName`） */
    templateName?: string | null
}

/** 第一个 trim 后非空的字符串 */
export function firstNonEmpty(...values: (string | null | undefined)[]): string | undefined {
    for (const value of values) {
        const trimmed = (value ?? '').trim()
        if (trimmed.length > 0) return trimmed
    }
    return undefined
}

/** 按 `userTitle → defaultTitle → templateName → 未命名模板` 取第一个非空值 */
export function resolveDisplayTitle(sources: DisplayTitleSources): string {
    return firstNonEmpty(sources.userTitle, sources.defaultTitle, sources.templateName)
        ?? UNTITLED_TEMPLATE
}

type GridStore = ReturnType<typeof useGridStore>

/**
 * 页面壳标题（computed）。两个页面都用它，别各写一遍：
 *
 * ```ts
 * const pageTitle = usePageShellTitle(store)   // → { value: string }，永不空
 * ```
 *
 * 注意：不传 `userTitle`，原因见文件头。
 */
export function usePageShellTitle(store: GridStore) {
    return computed(() => resolveDisplayTitle({
        templateName: unref(store.currentTemplateName),
        defaultTitle: unref(store.currentConfig)?.defaultTitle as string | undefined,
    }))
}
