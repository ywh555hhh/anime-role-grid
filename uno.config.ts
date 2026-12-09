import { defineConfig, presetAttributify, presetUno, presetIcons } from 'unocss'

export default defineConfig({
    presets: [
        presetUno(),
        presetAttributify(),
        presetIcons(),
    ],
    theme: {
        colors: {
            primary: {
                DEFAULT: '#e4007f',
                hover: '#c2006b',
                light: '#fce7f3', // pink-100
            },
            black: '#000000',
            white: '#ffffff',
            gray: {
                50: '#f9fafb',
                100: '#f3f4f6',
                200: '#e5e7eb',
                300: '#d1d5db',
                400: '#9ca3af',
                500: '#6b7280',
                600: '#4b5563',
                700: '#374151',
                800: '#1f2937',
                900: '#111827',
                950: '#030712',
            },
            blue: {
                50: '#eff6ff',
                100: '#dbeafe',
                200: '#bfdbfe',
                300: '#93c5fd',
                400: '#60a5fa',
                500: '#3b82f6',
                600: '#2563eb',
                700: '#1d4ed8',
                800: '#1e40af',
                900: '#1e3a8a',
                950: '#172554',
            },
            // Semantics
            border: {
                DEFAULT: '#e5e7eb',
                dark: '#374151'
            }
        },
        borderRadius: {
            'std': '0.75rem',  // rounded-xl
            'btn': '9999px',   // rounded-full
            'inp': '0.5rem',   // rounded-lg
        },
        animation: {
            keyframes: {
                'bounce-low': '{ 0%, 100% { transform: translateY(-18.75%); animation-timing-function: cubic-bezier(0.8,0,1,1) } 50% { transform: translateY(0); animation-timing-function: cubic-bezier(0,0,0.2,1) } }',
            },
            durations: {
                'bounce-low': '1s',
            },
            counts: {
                'bounce-low': 'infinite',
            },
        },
    },
    shortcuts: {
        // Base button class: consolidates default styles + cleaner focus state (no double pink border)
        'btn': 'border-none rounded-btn cursor-pointer transition-all duration-200 outline-none focus:ring-2 focus:ring-primary/50 disabled:opacity-50 disabled:cursor-not-allowed',

        'btn-primary': 'btn bg-primary text-white hover:bg-primary-hover px-4 py-2 flex items-center justify-center gap-2 font-bold shadow-md hover:shadow-lg',
        'btn-outline-primary': 'btn bg-white text-primary border-2 border-primary hover:bg-primary-light px-4 py-2 flex items-center justify-center gap-2 font-bold shadow-sm',
        // 切换模板那类「与主按钮同视觉级别、但用描边区分意图」的满宽大按钮：
        // 属性写死进 shortcut，不依赖层叠顺序。
        'btn-outline-primary-lg': 'btn bg-white text-primary border-2 border-primary hover:bg-primary-light px-5 py-2 flex items-center justify-between gap-2 font-bold text-lg shadow-md hover:shadow-lg',
        'btn-outline-gray': 'btn bg-white text-gray-600 border-2 border-gray-300 hover:bg-gray-50 px-4 py-2 flex items-center justify-center gap-2 font-medium hover:text-gray-800 transition-colors',
        'card-base': 'bg-white dark:bg-gray-800 rounded-std border border-border dark:border-border-dark shadow-sm',
        'input-std': 'rounded-inp border border-gray-300 px-4 py-3 bg-white text-black outline-none focus:border-primary',
        'icon-btn': 'p-1 rounded bg-gray-100 hover:bg-primary-light transition-colors text-gray-600 hover:text-primary',

        // /hangla 原型：不走 btn 家族的控件（胶囊开关 / 图标键 / 输入框同伴）共用一套四态 token。
        // 与上面 btn 用的是同一套：悬停深一档、聚焦 2px 粉环、禁用半透明 + 禁用光标。
        // 只补状态，不绑定形状、字号、色板 —— 各控件的形状仍由自身 class 决定。
        'hg-ctl': 'outline-none cursor-pointer transition-colors focus:ring-2 focus:ring-primary/50 disabled:opacity-50 disabled:cursor-not-allowed',
        // 胶囊/标签类开关的「关 / 开」两态底色：关是灰阶一档、开用主色（深色组用 gray-800）
        'hg-chip-off': 'bg-gray-100 text-gray-600 hover:bg-gray-200',
        'hg-chip-on': 'bg-primary text-white hover:bg-primary-hover',
        'hg-chip-dark-on': 'bg-gray-800 text-white hover:bg-gray-700',

        // /hangla 原型：内容列的宽度上限。整个原型是按 390 设计的，宽屏（≥1280）下
        // 不加约束就会把层级行、卡片、主按钮一起拉成视口宽度（1440 实测层级行 1424、
        // 结果卡 469×751，而结果区只有 403 高 —— 一屏放不下一行）。
        // 这里只声明「到宽屏才生效」的 max-width + 居中：xl 断点以下一个声明都不进样式表，
        // 390 视口的渲染逐像素不变。`w-full` 必须显式写 —— 只给 max-width + 自动外边距时，
        // flex 子项的 width:auto 会退回 fit-content（收缩到内容宽），而不是撑满再被夹住。
        'hg-shell': 'xl:w-full xl:max-w-[1024px] xl:mx-auto',
    }
})
