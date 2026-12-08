/**
 * 模板总入口
 * ==========
 *
 * 各分类数据在同目录的独立文件里，这里只做**汇总与再导出**。
 * 调用方仍然写 `import { TEMPLATES } from '~/logic/templates'`，不需要改。
 *
 * ## 顺序是契约
 * 下面 `TEMPLATES` 的拼接顺序 = 拆分前那个 1549 行单文件里的先后顺序，
 * **刻意保持不变**：`TemplateGalleryModal` 里 `PINNED` 之外的项按数组顺序展示，
 * 顺序一变用户看到的次序就变。等价性由
 * `src/tests/templates-split-equivalence.test.ts` + 基线快照守住。
 *
 * ## 数量
 * 静态 118 个（拆分前 master 的数目）+ 生成式自定义 30 个 = 运行时 148 个。
 * `feat/oshi-2026` 里的 `oshi-2026` 尚未合入 master，因此这里**不含**它；
 * 合并后静态应是 119。别在这里手工补，避免两条分支互相覆盖。
 */
import type { Template } from './types'
import { PURE_TEMPLATES } from './pure'
import { CHARACTER_TEMPLATES } from './character'
import { WORK_TEMPLATES } from './work'
import { RELATION_TEMPLATES } from './relation'
import { FUN_TEMPLATES } from './fun'
import { NSFW_TEMPLATES } from './nsfw'
import { LIFE_TEMPLATES } from './life'
import { NEW_2025_TEMPLATES } from './new2025'
import { TROPES_TEMPLATES } from './tropes'
import { buildCustomTemplates } from './custom'

export type { Template, TemplateBadge, TemplateCategory } from './types'

export const TEMPLATES: Template[] = [
    ...PURE_TEMPLATES,
    ...CHARACTER_TEMPLATES,
    ...WORK_TEMPLATES,
    ...RELATION_TEMPLATES,
    ...FUN_TEMPLATES,
    ...NSFW_TEMPLATES,
    ...LIFE_TEMPLATES,
    ...NEW_2025_TEMPLATES,
    ...TROPES_TEMPLATES,
    ...buildCustomTemplates(),
]
