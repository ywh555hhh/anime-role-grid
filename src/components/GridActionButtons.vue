<script setup lang="ts">
defineProps<{
    saving: boolean
    /** 当前模板名。显示在「切换模板」按钮右侧 —— 它既是入口，也是状态指示器 */
    templateName?: string
}>()

const emit = defineEmits<{
    (e: 'save'): void
    (e: 'export-video'): void
    (e: 'create-new'): void
    (e: 'open-gallery'): void
}>()
</script>

<template>
    <div class="flex flex-col items-center gap-4 w-full max-w-md mt-2">
        <!--
            「切换模板」—— 与「保存高清图片」**同视觉级别**（都 text-lg、都满宽）。

            以前这个入口只在页面顶部一个 14px 的小按钮里，而手机用户是从下往上
            滚到操作栏的（也就是看到导出按钮的地方），那里压根没有「切模板」，
            于是「怎么换模板」成了一个找不到的功能。

            现在它摆在保存按钮**正上方**：同样的字号与宽度，只用描边 vs 实心来区分
            操作意图。右侧显示当前模板名：既是入口，也是「我在做哪个模板」的指示器。

            右侧那组要能在窄屏正确收缩：flex-1 吃掉剩余空间、min-w-0 允许收缩到
            内容宽度以下，里面的 truncate 才有确定宽度可省略号 —— 少任何一环，
            长模板名都会把按钮撑破。
        -->
        <button class="w-full btn-outline-primary-lg" @click="emit('open-gallery')">
            <span class="flex items-center gap-2 shrink-0">
                <div i-carbon-grid class="shrink-0" />
                <span class="shrink-0">切换模板</span>
            </span>
            <span class="flex items-center gap-1 min-w-0 flex-1 justify-end">
                <span class="truncate min-w-0 text-sm font-normal opacity-75">{{ templateName }}</span>
                <div i-carbon-chevron-right class="shrink-0 text-xs" />
            </span>
        </button>

        <button
          class="w-full btn-primary text-lg"
          :disabled="saving"
          @click="emit('save')"
        >
          <div v-if="saving" class="i-carbon-circle-dash animate-spin text-xl" />
          <div v-else class="i-carbon-image text-xl" />
          <span>{{ saving ? '生成中...' : '保存高清图片' }}</span>
        </button>

        <!-- Secondary Actions -->
        <div class="flex w-full gap-3">
             <button
              class="flex-1 btn-outline-primary"
              @click="emit('export-video')"
            >
              <div i-carbon-video-filled />
              <span>导出视频</span>
            </button>

             <button
              class="flex-1 btn-outline-primary relative group overflow-hidden"
              @click="emit('create-new')"
            >
               <div class="absolute inset-0 bg-primary-light/30 translate-x-[-100%] group-hover:translate-x-[100%] transition-transform duration-500"></div>
               <div i-carbon-add-alt />
               <span>我要出题</span>
             </button>
        </div>

        <!-- Extra Slots (e.g. Reset Tags, Open Gallery) -->
        <slot name="extra-actions"></slot>
    </div>
</template>
