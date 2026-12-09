import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 二维码**默认必须有**（2026-12 用户验收原话：
 * 「除非刻意去关闭，不然都是默认有二维码的」）。
 *
 * 现状是对的（`GridEditor.vue` 里 `showQRCode = ref(true)`，`exportGridAsImage` 的形参
 * 默认 `= true`），这一轮不加功能，只把它**锁死**：以后谁把默认值翻成 false、
 * 或者把 `!== false` 的判据写成 `=== true`，这里就红。
 */

const src = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

describe('二维码默认开着（源码守卫）', () => {
    const gridEditor = () => src('components/GridEditor.vue')
    const exportLogic = () => src('logic/export.ts')
    const canvasDraw = () => src('logic/canvasDraw.ts')

    it('GridEditor 的 showQRCode 初值是 true', () => {
        expect(gridEditor()).toContain('const showQRCode = ref(true)')
        expect(gridEditor()).not.toContain('const showQRCode = ref(false)')
    })

    it('exportGridAsImage 的 showQRCode 形参默认 true', () => {
        expect(exportLogic()).toMatch(/showQRCode:\s*boolean\s*=\s*true/)
    })

    it('GridEditor 调 exportGridAsImage 时把 showQRCode 传下去了（没被丢掉）', () => {
        const s = gridEditor()
        const call = s.slice(s.indexOf('exportGridAsImage('), s.indexOf('exportGridAsImage(') + 400)
        expect(call).toContain('showQRCode.value')
    })

    it('canvasDraw 的判据是「没被显式关掉」而不是「被显式打开」', () => {
        const s = canvasDraw()
        // 两处：算页脚高度 + 画水印
        expect(s.match(/showQRCode !== false/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
        expect(s).not.toContain('showQRCode === true')
    })

    it('三种 variant 里只有 challenge 走另一条 QR 分支，standard/未传都不排除二维码', () => {
        const s = canvasDraw()
        expect(s).toContain('options.variant !== "challenge"')
        expect(s).toContain('isStandard && showQRCode !== false && !!qrCodeUrl')
    })
})

describe('已知路径（不改代码，只钉住现状）', () => {
    it('challenge（自定义模板）没有 qrCodeUrl 时用 location.href —— 首页就指首页', () => {
        const s = src('logic/export.ts')
        // 这是**已知行为**，不是 bug：自定义模板没有稳定的 /t/<id> 可指。
        // 相关说明写在 docs/page-shell.md「二维码」一节。
        expect(s).toContain("variant === 'challenge' && !qrCodeUrl")
        expect(s).toContain('QRCode.toDataURL(window.location.href')
    })

    it('视频导出那条路本来就没有水印/二维码（逐格动画，没有页脚区域）', () => {
        const s = src('logic/video-export.ts')
        expect(s).not.toMatch(/qrCode|QRCode|showQRCode/)
    })
})
