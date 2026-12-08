/**
 * 自定义网格（1×1 … 5×6，共 30 个）
 *
 * 旧文件里这是一段 `for` 循环往 `TEMPLATES` 里 push，现在改成纯函数返回数组，
 * 生成顺序（行在外、列在内）与 id（`custom_<行>x<列>`）完全不变。
 */
import type { Template } from './types'

/** 1×1 … 5×6 的自定义网格模板，按「行在外、列在内」生成。 */
export function buildCustomTemplates(): Template[] {
    const templates: Template[] = []
    for (let r = 1; r <= 5; r++) {
        for (let c = 1; c <= 6; c++) {
            templates.push({
                id: `custom_${r}x${c}`,
                name: `自定义 ${r}x${c}`,
                category: 'custom',
                label: `${r}行`,
                cols: c,
                defaultTitle: '自定义标题',
                items: Array(r * c).fill('自定义')
            })
        }
    }
    return templates
}
