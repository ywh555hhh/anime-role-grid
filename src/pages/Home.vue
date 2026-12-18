<script setup lang="ts">
import { onMounted } from 'vue'
import GridPageShell from '~/components/GridPageShell.vue'
import GuideModal from '~/components/GuideModal.vue'
import FirstTimeGuide from '~/components/FirstTimeGuide.vue'
import TemplateGalleryModal from '~/components/TemplateGalleryModal.vue'
import TrendingGuideModal from '~/components/TrendingGuideModal.vue'

import { useGridStore } from '~/stores/gridStore'
import { useModalStore, MODAL_PRIORITY } from '~/stores/modalStore'
import { TEMPLATES } from '~/logic/templates'
import { usePageShellTitle } from '~/logic/displayTitle'
import { tryShowTrending } from '~/logic/trendingTrigger'

// Store
const store = useGridStore()
const modalStore = useModalStore
const { loadTemplate, currentTemplateId } = store

// Init Logic + 首页独有的自动弹窗编排
// （渲染页不自动弹，所以这段不进 GridPageShell）
onMounted(() => {
  const initialID = currentTemplateId.value || 'classic'
  if (initialID === 'custom' || !TEMPLATES.some(t => t.id === initialID)) {
      store.loadTemplate('classic')
  } else {
      store.loadTemplate(initialID)
  }

  // --- Auto-Show Guides (Queue) ---
  if (typeof window !== 'undefined') {
        const today = new Date().toDateString()
        const lastGuideDate = localStorage.getItem('lastGuideDate')

        if (lastGuideDate !== today) {
             // 1. First Time Guide (Daily)
             modalStore.openModal(FirstTimeGuide, {
                // 点了弹窗里的模板 = 直接开始做它（以前那三个按钮只会关掉弹窗，点了等于没点）
                onSelect: (templateId: string) => {
                   loadTemplate(templateId)
                },
                onClose: () => {
                   modalStore.closeModal()
                   // Chain: Try Trending after Guide
                   tryShowTrending()
                }
            }, MODAL_PRIORITY.GUIDE)
            localStorage.setItem('lastGuideDate', today)
        } else {
            // Not daily reset, but maybe 1h cooldown passed?
            tryShowTrending()
        }
  }
})

// 「当前模板:」按钮 = 换模板入口 → 显示模板名（兜底链统一在 logic/displayTitle.ts）
const pageTitle = usePageShellTitle(store)

function handleManualJoinGroup() {
  modalStore.openModal(FirstTimeGuide, {
      show: true,
      onSelect: loadTemplate,
      onClose: () => modalStore.closeModal()
  }, MODAL_PRIORITY.INTERACTION)
}

function handleOpenTrending() {
    // 直接打开热门推荐，不需要冷却
    modalStore.openModal(TrendingGuideModal, {
        show: true,
        onClose: () => modalStore.closeModal(),
        onSelect: (payload: { id: string, title: string }) => {
            loadTemplate(payload.id)
            modalStore.closeModal()
        },
        onOpenGallery: () => {
            modalStore.closeModal()
            handleOpenGallery()
        }
    }, MODAL_PRIORITY.INTERACTION)
}

function selectTemplate(id: string) {
  loadTemplate(id)
  modalStore.closeModal() // Close Gallery
}

function handleOpenGallery() {
  // 「切换模板」必须直奔画廊。
  // 以前这里是 tryShowTrending(() => 开画廊) —— 用户点了「切换模板」，
  // 大概率先看到「热门推荐」而不是画廊，还得再点「更多」才到。
  // 热门推荐本来有它自己的入场时机（见 onMounted），不该插在用户和明确目标之间。
  modalStore.openModal(TemplateGalleryModal, {
      show: true,
      currentId: currentTemplateId.value,
      onSelect: selectTemplate
  }, MODAL_PRIORITY.INTERACTION)
}

function handleShowGuide() {
    modalStore.openModal(GuideModal, {
        show: true,
        onClose: () => modalStore.closeModal()
    }, MODAL_PRIORITY.INTERACTION)
}

function handleResetTags() {
  if (!confirm('确定要重置当前模板的所有标签文字吗？(图片不会被清除)')) return
  const id = currentTemplateId.value
  const official = TEMPLATES.find(t => t.id === id)
  if (official) {
      const newList = store.currentList.value.map((item, index) => ({
          ...item,
          label: official.items[index] || ''
      }))
      store.currentList.value = newList
  }
}
</script>

<template>
  <GridPageShell
    variant="home"
    :title-text="pageTitle"
    @open-gallery="handleOpenGallery"
    @reset-tags="handleResetTags"
  >
    <!-- Slot: Extra Actions (Specific to Home) -->
    <template #extra-actions>
        <div class="flex gap-4">
            <button
            @click="handleShowGuide"
            class="text-xs font-bold text-gray-600 hover:text-primary flex items-center gap-1.5 transition-colors group"
            >
            <div class="icon-btn group-hover:bg-primary-light">
                <div class="i-carbon-help text-sm" />
            </div>
            <span>食用指南</span>
            </button>

            <button
            @click="handleOpenTrending"
            class="text-xs font-bold text-gray-600 hover:text-primary flex items-center gap-1.5 transition-colors group"
            >
            <div class="icon-btn group-hover:bg-primary-light">
                <div class="i-carbon-fire text-sm" />
            </div>
            <span>大家都在填</span>
            </button>

            <button
            @click="handleManualJoinGroup"
            class="text-xs font-bold text-gray-600 hover:text-primary flex items-center gap-1.5 transition-colors group"
            >
            <div class="icon-btn group-hover:bg-primary-light">
                <div class="i-carbon-chat text-sm" />
            </div>
            <span>加群交流</span>
            </button>
        </div>
    </template>
  </GridPageShell>
</template>
