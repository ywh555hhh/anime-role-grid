<script setup lang="ts">
/**
 * GridPageShell —— 页面壳（首页 `/` 与渲染页 `/t/:id` 共用一套）
 *
 * 负责：外层背景 / Header / GridEditor / 标题与重置按钮 / Footer。
 * 不负责：自动弹窗的**触发时机**（两页行为不同，留在调用方 onMounted 里），
 *         弹窗的**渲染**（由 App.vue 里的 ModalDispatcher 统一渲染 modalStore 队列）。
 *
 * 差异都用 props / 插槽显式表达，不在组件里按路由偷偷 if：
 *  - variant   : 'home' | 'view'，决定背景色（见下方 bgClass 注释）
 *  - showStats : 统计区（只有渲染页有）
 *  - showTip   : 应援小贴士（只有渲染页有）
 *  - titleText : 页面标题/模板名，由调用方决定传哪个（语义见 docs/page-shell.md）
 *  - #extra-actions : 页面独有的按钮（首页头条那排入口等），壳里不写死
 */
import { computed } from 'vue'
import Header from '~/components/Header.vue'
import Footer from '~/components/Footer.vue'
import GridEditor from '~/components/GridEditor.vue'
import TemplateStats from '~/components/TemplateStats.vue'
import { useGridStore } from '~/stores/gridStore'
import { UNTITLED_TEMPLATE } from '~/logic/displayTitle'

interface Props {
    variant: 'home' | 'view'
    /** 渲染页 true：显示 <TemplateStats />。默认 = (variant === 'view') */
    showStats?: boolean
    /** 渲染页 true：显示「应援小贴士」。默认 = (variant === 'view') */
    showTip?: boolean
    /**
     * 「当前模板:」按钮里显示的字。
     * 语义是"我现在用的是哪个模板"（点击打开模板画廊），所以调用方传的是**模板名**，
     * 不是用户标题 —— 取值链统一在 `src/logic/displayTitle.ts`。
     */
    titleText?: string
    /** 加载错误，透传给 GridEditor */
    error?: string
}

// withDefaults 显式给 undefined：否则 Vue 会把「未传的 boolean」cast 成 false，
// 我们就分不清"调用方没表态"和"调用方要求关掉"，variant 的默认差异会失效。
const props = withDefaults(defineProps<Props>(), {
    showStats: undefined,
    showTip: undefined,
})

const emit = defineEmits<{
    (e: 'open-gallery'): void
    (e: 'reset-tags'): void
}>()

const { isStreamerMode } = useGridStore()

const statsVisible = computed(() => props.showStats ?? props.variant === 'view')
/**
 * 最后一道兜底：按钮里绝不能是空白。调用方已经走过 displayTitle 的链，
 * 这里再兜一次是为了"以后谁传了个空字符串"不至于又把分享页变成空按钮。
 */
const displayTitleText = computed(() => props.titleText?.trim() || UNTITLED_TEMPLATE)
const tipVisible = computed(() => props.showTip ?? props.variant === 'view')

/**
 * 背景色这一轮**故意保留两页不同**：
 *  - 首页是编辑器（作者在这里长时间操作），白底更亮、对比更强，和 GridCanvas 的白卡同色；
 *  - 渲染页是被分享出去看结果的（`/t/:id`），灰底让格子白卡浮起来，视觉上像"展示墙"。
 * 历史上就是这两个值（bg-white / bg-gray-50），本轮只做搬家不改观感；
 * 想统一时改这一处即可。
 */
const bgClass = computed(() => (props.variant === 'home' ? 'bg-white' : 'bg-gray-50'))
</script>

<template>
  <div
    class="min-h-screen dark:bg-gray-900 text-gray-900 dark:text-gray-100 font-sans pb-20"
    :class="bgClass"
  >
    <Header />

    <div class="container mx-auto flex flex-col items-center gap-6 px-4 max-w-full">
        <GridEditor
            :error="error"
            @open-gallery="emit('open-gallery')"
            @reset-tags="emit('reset-tags')"
        >
            <template #extra-actions>
                 <!-- 应援小贴士（渲染页独有，props 显式打开） -->
                 <div
                    v-if="tipVisible"
                    class="w-full bg-pink-50 border border-pink-100 rounded-lg p-3 mb-4 flex items-center gap-3 animate-pulse-slow"
                 >
                     <div class="p-1.5 bg-primary rounded-full text-white shrink-0">
                         <div class="i-carbon-thumbs-up text-sm" />
                     </div>
                     <div class="flex-1">
                         <div class="text-xs font-bold text-primary">应援小贴士:</div>
                         <div class="text-[10px] text-gray-500 font-bold">点击<span class="mx-0.5 text-primary">“保存并生成图片”</span>即可自动为你的真爱投出一票！</div>
                     </div>
                 </div>

                 <div class="flex flex-col gap-2 mt-1 w-full items-center">
                    <!-- 页面独有的按钮 -->
                    <slot name="extra-actions"></slot>

                    <!-- 模板名 / 标题 + 重置（两页共用） -->
                    <div class="flex flex-col items-center gap-3 w-full mt-2">
                        <div class="flex items-center gap-2">
                        <img src="/logo.png" class="w-5 h-5 object-contain" />
                        <!-- 文案保持「当前模板:」：这个按钮点下去是打开模板画廊（换模板）。
                             "一个按钮不能同时表示当前模板和我的标题"，用户标题画在格子大标题上。 -->
                        <label class="text-sm text-black font-bold">当前模板:</label>
                        <button
                            data-test="page-title"
                            @click="emit('open-gallery')"
                            class="flex items-center justify-center gap-2 bg-white border-2 border-black px-4 py-1.5 rounded-md text-sm font-bold min-w-[160px] transition-colors hover:border-primary hover:text-primary"
                        >
                            <span>{{ displayTitleText }}</span>
                            <div i-carbon-chevron-right class="text-xs" />
                        </button>
                        </div>

                        <button
                            @click="emit('reset-tags')"
                            class="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-gray-100 hover:bg-primary hover:text-white transition-colors text-xs font-bold"
                            title="将所有标签重置为默认值"
                        >
                            <div class="i-carbon-reset" />
                            <span>重置当前模板所有标签</span>
                        </button>
                    </div>
                </div>
            </template>
        </GridEditor>

        <!-- 统计区（渲染页独有，props 显式打开） -->
        <TemplateStats v-if="statsVisible" />
    </div>

    <Footer v-if="!isStreamerMode" />
  </div>
</template>
