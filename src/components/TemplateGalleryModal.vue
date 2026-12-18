<script lang="ts">
import type { Template } from '~/logic/templates'

// ===== 排序 / 过滤的纯逻辑 =====
// 放在普通 <script> 里是为了能具名导出，供单测直接调用（无需挂载组件）。
// @see src/tests/template-gallery-search.test.ts

// 置顶顺序 = 显示顺序
const PINNED: string[] = ['oshi-2026', 'char-2026', 'anime_2026_jan', 'char_2026_jan', 'cup_size', 'xp_3x3']

const normalize = (s: string) => s.toLowerCase()

/** name / label / id 的大小写不敏感「包含」匹配；空关键词恒为 true */
export function matchesKeyword(t: Template, keyword: string): boolean {
    const kw = normalize(keyword.trim())
    if (!kw) return true
    return normalize(t.name).includes(kw)
        || normalize(t.label ?? '').includes(kw)
        || normalize(t.id).includes(kw)
}

export interface TemplateQuery {
    category: Template['category'] | 'all'
    subLabel: string
    keyword: string
    onlyRecommended: boolean
}

/** category ∩ subLabel ∩ keyword ∩ ⭐推荐，然后按 HOT/PINNED 排序（pinned 顺序见 PINNED） */
export function filterTemplates(source: Template[], q: TemplateQuery): Template[] {
    const list = source.filter(t => {
        if (q.category !== 'all' && t.category !== q.category) return false
        if (q.subLabel !== '全部' && t.label !== q.subLabel) return false
        if (q.onlyRecommended && t.badge !== 'recommend') return false
        return matchesKeyword(t, q.keyword)
    })

    return list.sort((a, b) => {
        // 0. 置顶优先，且按 PINNED 数组顺序排。
        // 置顶排在 HOT 之前：置顶是人工显式指定，必须无条件在最上面
        // （新的 oshi-2026 没有 hot 字段，否则会被 hot 模板压在下面）。
        const aIsPinned = PINNED.includes(a.id)
        const bIsPinned = PINNED.includes(b.id)
        if (aIsPinned && !bIsPinned) return -1
        if (!aIsPinned && bIsPinned) return 1
        if (aIsPinned && bIsPinned) return PINNED.indexOf(a.id) - PINNED.indexOf(b.id)

        // 1. HOT 次之（仅「全部」分类下）
        if (q.category === 'all') {
            if (a.hot && !b.hot) return -1
            if (!a.hot && b.hot) return 1
        }

        return 0
    })
}

export { PINNED }
</script>

<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { TEMPLATES, type TemplateCategory, type TemplateBadge } from '~/logic/templates'
import { api } from '~/services/api'

// 角标配置
const BADGE_CONFIG: Record<TemplateBadge, { emoji: string, label: string, class: string }> = {
    hot: { emoji: '🔥', label: '热门', class: 'bg-red-100 text-red-600 border-red-200' },
    new: { emoji: '🆕', label: '新模板', class: 'bg-green-100 text-green-600 border-green-200' },
    recommend: { emoji: '⭐', label: '推荐', class: 'bg-yellow-100 text-yellow-600 border-yellow-200' },
    classic: { emoji: '🏆', label: '经典', class: 'bg-amber-100 text-amber-600 border-amber-200' },
    limited: { emoji: '🎁', label: '限定', class: 'bg-purple-100 text-purple-600 border-purple-200' },
    pure: { emoji: '💎', label: '纯粹', class: 'bg-blue-100 text-blue-600 border-blue-200' },
}

// 复制链接功能
const copiedId = ref<string | null>(null)

function copyLink(id: string) {
    const url = `${window.location.origin}/t/${id}`
    navigator.clipboard.writeText(url).then(() => {
        copiedId.value = id
        setTimeout(() => {
            copiedId.value = null
        }, 2000)
    })
}

defineProps<{
  show: boolean
  currentId: string
}>()

const emit = defineEmits(['close', 'select'])

const activeCategory = ref<TemplateCategory | 'all'>('all')
const activeSubLabel = ref<string>('全部')
const searchKeyword = ref('')
const onlyRecommended = ref(false)

const CATEGORY_MAP: Record<TemplateCategory | 'all', string> = {
  all: '全部', // NEW
  character: '角色',
  work: '作品',
  relation: '关系/CP',
  fun: '趣味/梗',
  nsfw: '绅士',
  custom: '自定义'
}

const categories = computed(() => {
  // Ensure 'all' comes first
  return ['all', 'character', 'work', 'relation', 'fun', 'nsfw', 'custom'] as (TemplateCategory | 'all')[]
})

// Reset sub-label when specific category changes
watch(activeCategory, () => {
  activeSubLabel.value = '全部'
})

// Get templates for current category（子标签候选项基于此，避免搜索后标签抖动）
const categoryTemplates = computed(() => {
  if (activeCategory.value === 'all') {
      return [...TEMPLATES] // Return raw list, sorting happens in filteredTemplates
  }
  return TEMPLATES.filter(t => t.category === activeCategory.value)
})

// Extract unique sub-labels for current category
const subLabels = computed(() => {
  const labels = new Set<string>()
  categoryTemplates.value.forEach(t => {
    if (t.label) labels.add(t.label)
  })
  return ['全部', ...Array.from(labels)]
})

// Final filtered list：category ∩ subLabel ∩ 搜索词 ∩ ⭐推荐
const filteredTemplates = computed(() => filterTemplates(categoryTemplates.value, {
  category: activeCategory.value,
  subLabel: activeSubLabel.value,
  keyword: searchKeyword.value,
  onlyRecommended: onlyRecommended.value,
}))

const hasActiveFilters = computed(() =>
  searchKeyword.value.trim() !== '' || onlyRecommended.value || activeCategory.value !== 'all' || activeSubLabel.value !== '全部'
)

const trendingMap = ref<Record<string, number>>({})

onMounted(async () => {
    // Fetch stats silently
    const stats = await api.getTrendingTemplates()
    const map: Record<string, number> = {}
    stats.forEach(s => map[s.id] = s.count)
    trendingMap.value = map
})

// function select removed
</script>

<template>
  <Transition
    enter-active-class="transition duration-200 ease-out"
    enter-from-class="opacity-0"
    enter-to-class="opacity-100"
    leave-active-class="transition duration-200 ease-in"
    leave-from-class="opacity-100"
    leave-to-class="opacity-0"
  >
    <div 
      v-if="show" 
      class="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      @click="emit('close')"
    >
      <div 
        class="bg-white dark:bg-gray-900 rounded-2xl w-full max-w-5xl h-[85vh] flex flex-col md:flex-row shadow-2xl overflow-hidden"
        @click.stop
      >
        <!-- Sidebar (Category Level 1) -->
        <div class="w-full md:w-40 bg-gray-50 dark:bg-gray-800 p-2 flex flex-row md:flex-col gap-1 overflow-x-auto md:overflow-y-auto border-b md:border-b-0 md:border-r border-gray-200 dark:border-gray-700 shrink-0 scrollbar-thin">
          <div class="text-xs font-bold text-gray-400 mb-2 mt-2 hidden md:block px-3 uppercase tracking-wider">核心分类</div>
          <button
            v-for="cat in categories"
             :key="cat"
             class="px-4 py-3 rounded-xl text-sm font-bold transition-all whitespace-nowrap text-left flex items-center gap-2"
             :class="activeCategory === cat ? 'bg-white text-primary shadow-sm' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'"
             @click="activeCategory = cat"
           >
            <!-- Icons optional, can add map later if needed -->
             {{ CATEGORY_MAP[cat] }}
          </button>
        </div>

        <!-- Main Content -->
        <div class="flex-1 flex flex-col min-w-0 min-h-0 bg-white dark:bg-gray-900">
          <!-- Header: Title + SubLabels (Category Level 2) -->
          <div class="p-6 pb-2 border-b border-gray-100 dark:border-gray-800">
             <div class="flex items-center justify-between mb-4">
                <div>
                    <div class="text-xs font-bold text-gray-400 mb-1">切换模板</div>
                    <h2 class="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
                    <div i-carbon-grid class="text-primary" />
                    <span>{{ CATEGORY_MAP[activeCategory] }}</span>
                    </h2>
                </div>
                <button 
                  class="p-2 rounded-full hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                  @click="emit('close')"
                >
                  <div i-carbon-close class="text-xl" />
                </button>
             </div>

             <!-- 搜索 + ⭐推荐 快捷筛选 -->
             <div class="flex items-center gap-2 mb-3 flex-wrap">
                <div class="relative flex-1 min-w-[180px]">
                  <div i-carbon-search class="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm" />
                  <input
                    v-model="searchKeyword"
                    type="text"
                    placeholder="搜索模板名称 / 标签 / ID"
                    class="w-full pl-9 pr-8 py-2 rounded-xl text-sm bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 placeholder:text-gray-400 focus:outline-none focus:border-primary focus:bg-white dark:focus:bg-gray-900 transition-colors"
                  >
                  <button
                    v-if="searchKeyword"
                    class="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-full text-gray-400 hover:text-gray-600 hover:bg-gray-200 dark:hover:bg-gray-700"
                    title="清空搜索"
                    @click="searchKeyword = ''"
                  >
                    <div i-carbon-close class="text-xs" />
                  </button>
                </div>
                <button
                  class="px-3 py-2 rounded-xl text-sm font-bold border transition-all shrink-0 flex items-center gap-1"
                  :class="onlyRecommended ? 'bg-yellow-100 text-yellow-700 border-yellow-300' : 'bg-white dark:bg-gray-800 text-gray-500 border-gray-200 dark:border-gray-700 hover:border-yellow-300 hover:text-yellow-600'"
                  :aria-pressed="onlyRecommended"
                  @click="onlyRecommended = !onlyRecommended"
                >
                  <span>⭐</span><span>推荐</span>
                </button>
                <span class="text-xs text-gray-400 shrink-0">{{ filteredTemplates.length }} 个</span>
             </div>

             <!-- Sub Label Tabs -->
             <div v-if="subLabels.length > 1" class="flex flex-wrap gap-2">
                <button
                   v-for="label in subLabels"
                   :key="label"
                   class="px-3 py-1.5 rounded-full text-xs font-bold transition-all border"
                   :class="activeSubLabel === label ? 'bg-primary text-white border-primary' : 'bg-white text-gray-500 border-gray-200 hover:border-gray-300 hover:bg-gray-50'"
                   @click="activeSubLabel = label"
                 >
                  {{ label }}
                </button>
             </div>
          </div>

          <!-- Grid Area -->
          <div class="flex-1 p-6 overflow-y-auto scrollbar-thin">
            <!-- 空结果：不允许白屏 -->
            <div v-if="filteredTemplates.length === 0" class="h-full flex flex-col items-center justify-center text-center gap-3 py-16">
              <div i-carbon-catalog class="text-4xl text-gray-300" />
              <div class="text-gray-500 dark:text-gray-400 font-bold">没有匹配的模板</div>
              <div class="text-xs text-gray-400">试试换个关键词，或清空筛选条件</div>
              <button
                v-if="hasActiveFilters"
                class="mt-1 px-3 py-1.5 rounded-full text-xs font-bold border border-gray-200 dark:border-gray-700 text-gray-500 hover:border-primary hover:text-primary transition-colors"
                @click="searchKeyword = ''; onlyRecommended = false; activeCategory = 'all'; activeSubLabel = '全部'"
              >
                清除全部筛选
              </button>
            </div>

            <div v-else class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <button
                v-for="template in filteredTemplates"
                :key="template.id"
                class="group relative flex flex-col items-start p-4 rounded-xl border-2 transition-all hover:-translate-y-1 hover:shadow-lg text-left bg-white dark:bg-gray-800"
                :class="currentId === template.id ? 'border-primary bg-primary-light/30 dark:bg-pink-900/20' : 'border-gray-100 dark:border-gray-700 hover:border-primary'"
                @click="$emit('select', template.id)"
              >
                <div class="flex items-center justify-between w-full mb-2">
                  <div class="flex items-center gap-2">
                     <span class="text-base font-bold text-gray-900 dark:text-white">{{ template.name.split('(')[0] }}</span>
                     <!-- 新角标系统 -->
                     <div
                       v-if="template.badge"
                       :class="`px-1.5 py-0.5 rounded text-[10px] font-bold border flex items-center gap-0.5 ${BADGE_CONFIG[template.badge]?.class || 'bg-gray-100 text-gray-600 border-gray-200'}`"
                       :title="BADGE_CONFIG[template.badge]?.label || ''"
                     >
                       {{ BADGE_CONFIG[template.badge]?.emoji || '' }}
                     </div>
                     <!-- 兼容旧 hot 字段 -->
                     <div
                       v-else-if="template.hot"
                       class="px-1.5 py-0.5 rounded bg-red-100 text-red-600 text-[10px] font-bold border border-red-200 flex items-center gap-0.5"
                     >
                       🔥
                     </div>
                  </div>
                  <span class="text-[10px] font-mono bg-gray-100 dark:bg-gray-800 text-gray-500 px-1.5 py-0.5 rounded shrink-0">
                     {{ template.cols }}列
                  </span>
                </div>
                
                <!-- Items Preview -->
                <div class="text-xs text-gray-400 dark:text-gray-500 line-clamp-2 leading-relaxed w-full">
                   {{ template.items.slice(0, 8).join('、') }}
                </div>
                
                <!-- Sub Label Tag (Visible only if viewing 'All') -->
                <div v-if="activeSubLabel === '全部' && template.label" class="mt-3">
                   <span class="text-[10px] px-1.5 py-0.5 rounded bg-gray-50 text-gray-400 border border-gray-100">
                      {{ template.label }}
                   </span>
                </div>

                <!-- 复制链接按钮 -->
                <div class="mt-3 flex items-center justify-between w-full">
                    <button
                        @click.stop="copyLink(template.id)"
                        class="text-xs flex items-center gap-1 px-2 py-1 rounded bg-gray-50 hover:bg-primary/10 text-gray-500 hover:text-primary transition-colors border border-gray-200 hover:border-primary"
                    >
                        <div v-if="copiedId === template.id" class="i-carbon-checkmark text-green-500" />
                        <div v-else class="i-carbon-link" />
                        {{ copiedId === template.id ? '已复制' : '复制链接' }}
                    </button>
                </div>

                <div 
                  v-if="currentId === template.id"
                  class="absolute top-2 right-2 w-2 h-2 rounded-full bg-primary" 
                />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
