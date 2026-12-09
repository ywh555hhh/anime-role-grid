/**
 * 模板数据 · 绅士（NSFW 及同类）
 *
 * 从 1549 行的 `src/logic/templates.ts` 里原样切出来的一段，对象字面量逐字节未改。
 * 数组内顺序 = 旧单文件里的顺序，**不要重排**：画廊按数组顺序展示。
 */
import type { Template } from './types'

export const NSFW_TEMPLATES: Template[] = [
    {
        id: 'nsfw',
        name: '绅士问卷 (3x3)',
        category: 'nsfw',
        label: '绅士',
        cols: 3,
        defaultTitle: '我的 XP 果然有问题',
        items: [
            '本子王', '最佳身材', '最佳脸蛋',
            '最佳穿搭', '最肉食系', '最想包养',
            '最想被踩', '最想被榨', '最想舔'
        ]
    },
    {
        id: 'nsfw_classic',
        name: '绅士问卷 (5x3)',
        category: 'nsfw',
        label: '绅士',
        cols: 5,
        defaultTitle: '我的 XP 果然有问题',
        items: [
            '本子王', '最佳身材', '纯欲天花板', '最想被调教', '最想调教',
            '最骚', '最像卖的', '最魅魔的', '最肉食系的', '最佳痴女',
            '最想被踩', '最想被榨', '最想舔', '最想X', '最想包养'
        ]
    },
]
