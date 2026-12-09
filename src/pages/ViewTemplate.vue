<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import GridPageShell from '~/components/GridPageShell.vue'
import GuideModal from '~/components/GuideModal.vue'
import FirstTimeGuide from '~/components/FirstTimeGuide.vue'
import TemplateGalleryModal from '~/components/TemplateGalleryModal.vue'

import { useGridStore } from '~/stores/gridStore'
import { useModalStore, MODAL_PRIORITY } from '~/stores/modalStore'
import { tryShowTrending } from '~/logic/trendingTrigger'
import { usePageShellTitle } from '~/logic/displayTitle'


const route = useRoute()
const id = route.params.id as string
const store = useGridStore()
const { loadTemplate, currentConfig, currentList } = store
const modalStore = useModalStore

const error = ref('')
// 「当前模板:」按钮 = 换模板入口 → 显示模板名（不是用户标题；用户标题画在格子大标题上）
const pageTitle = usePageShellTitle(store)

function handleOpenGallery() {
    tryShowTrending(() => {
        modalStore.openModal(TemplateGalleryModal, {
            show: true,
            currentId: id,
            onClose: () => modalStore.closeModal(),
            onSelect: (templateId: string) => {
                loadTemplate(templateId)
                modalStore.closeModal()
            }
        }, MODAL_PRIORITY.INTERACTION)
    })
}

function handleShowGuide() {
    modalStore.openModal(GuideModal, {
        show: true,
        onClose: () => modalStore.closeModal()
    }, MODAL_PRIORITY.INTERACTION)
}

function handleManualJoinGroup() {
    modalStore.openModal(FirstTimeGuide, {
        show: true,
        onClose: () => modalStore.closeModal()
    }, MODAL_PRIORITY.INTERACTION)
}

function handleResetTags() {
  if (!confirm('确定要重置当前模板的所有标签文字吗？(图片不会被清除)')) return
  const defaults = currentConfig.value?.items || []
  const newList = currentList.value.map((item, index) => ({
      ...item,
      label: defaults[index] || ''
  }))
  currentList.value = newList
}

// Watch for route changes (e.g. switching templates via link)
watch(() => route.params.id, (newId) => {
    if (newId) loadTemplate(newId as string)
})

onMounted(async () => {
  try {
      if (!id) throw new Error('No ID provided')
      await loadTemplate(id)
  } catch (e: any) {
    console.error(e)
    error.value = e.message
    alert(`加载出错: ${e.message}`)
  }
})

onUnmounted(() => {
    // Reset to default on leave
    loadTemplate('classic')
})
</script>

<template>
  <GridPageShell
    variant="view"
    :title-text="pageTitle"
    :error="error"
    show-stats
    show-tip
    @open-gallery="handleOpenGallery"
    @reset-tags="handleResetTags"
  >
    <template #extra-actions>
        <div class="flex gap-4">
            <button
            @click="handleShowGuide"
            class="text-xs font-bold text-gray-600 hover:text-primary flex items-center gap-1.5 transition-colors group"
            >
            <div class="p-1 rounded bg-gray-100 group-hover:bg-pink-50 transition-colors">
                <div class="i-carbon-help text-sm" />
            </div>
            <span>食用指南</span>
            </button>

            <button
            @click="handleManualJoinGroup"
            class="text-xs font-bold text-gray-600 hover:text-primary flex items-center gap-1.5 transition-colors group"
            >
            <div class="p-1 rounded bg-gray-100 group-hover:bg-pink-50 transition-colors">
                <div class="i-carbon-bullhorn text-sm" />
            </div>
            <span>加入组织</span>
            </button>
        </div>
    </template>
  </GridPageShell>
</template>
