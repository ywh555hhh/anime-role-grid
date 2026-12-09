/**
 * 模板数据 · 趣味 · 梗（tropes / opinions …）
 *
 * 从 1549 行的 `src/logic/templates.ts` 里原样切出来的一段，对象字面量逐字节未改。
 * 数组内顺序 = 旧单文件里的顺序，**不要重排**：画廊按数组顺序展示。
 */
import type { Template } from './types'

export const FUN_TEMPLATES: Template[] = [
    {
        id: 'tropes',
        name: '喜闻乐见 (5x3)',
        category: 'fun',
        label: '趣味',
        cols: 5,
        defaultTitle: '我的喜闻乐见果然有问题',
        items: [
            '败犬', '青梅竹马', '天降系', '欢喜冤家', '命中注定',
            '久别重逢', '萍水相逢', '一见钟情', '契约关系', '师徒',
            '一夜情', '倒贴', '替身', '禁断', '相爱相杀'
        ]
    },
    {
        id: 'opinions',
        name: '主观锐评 (4x2)',
        category: 'fun',
        label: '趣味',
        cols: 4,
        defaultTitle: '我的主观锐评果然有问题',
        items: [
            // Row 1: 男角色 (Male)
            '最过誉 (男)', '最被低估 (男)', 'Get不到 (男)', '惨遭尬黑 (男)',
            // Row 2: 女角色 (Female)
            '最过誉 (女)', '最被低估 (女)', 'Get不到 (女)', '惨遭尬黑 (女)'
        ]
    },
    {
        id: 'oshi-2026',
        name: '2026 年度总结',
        category: 'fun',
        label: '主推',
        badge: 'recommend',
        cols: 5,
        defaultTitle: '我的动漫喜好果然有问题',
        items: [
            '最佳原创', '最佳续作', '神作', '最佳轻改', '最佳漫改',
            '最有趣', '最催泪', '最好磕', '最热血', '最难绷',
            '失望透顶', '意外好看', '小众宝藏', '看得烧心', '难以理解'
        ]
    },
]
