import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveQrTarget, SHARE_QR_ORIGIN } from '~/logic/share'

/**
 * 二维码必须指向「这张格子对应的模板页」`/t/<templateId>`，不是站点首页。
 *
 * 2026-12-09 之前：`exportGridAsImage()` 的 `qrCodeUrl` 由调用方传 `undefined`，
 * 兜底是 `QRCode.toDataURL(window.location.origin)` —— 扫码只回首页，
 * 回不到同一个模板。这里把"二维码编的是什么"钉成可断言的东西。
 */
describe('二维码目标地址', () => {
    const origin = 'https://oshigrid.me'
    // 二维码**默认**编的是 pages.dev（QQ/微信能打开），不是当前 origin —— 见 logic/share.ts

    it('默认域名是 pages.dev（QQ/微信可打开），不是 oshigrid.me', () => {
        expect(SHARE_QR_ORIGIN).toBe('https://anime-role-grid.pages.dev')
        expect(resolveQrTarget('oshi-2026')).toBe('https://anime-role-grid.pages.dev/t/oshi-2026')
    })

    it('显式传 origin 时按传入值拼（测试/本地预览用）', () => {
        expect(resolveQrTarget('oshi-2026', origin)).toBe('https://oshigrid.me/t/oshi-2026')
        expect(resolveQrTarget('classic', origin)).toBe('https://oshigrid.me/t/classic')
        expect(resolveQrTarget('custom-uuid-123', origin)).toBe('https://oshigrid.me/t/custom-uuid-123')
    })

    it('不再编码首页（这是原来那个 bug）', () => {
        expect(resolveQrTarget('oshi-2026', origin)).not.toBe(origin)
    })

    it('没有 templateId → 退回 origin，且绝不出现 /t/undefined', () => {
        for (const empty of ['', undefined, null]) {
            const url = resolveQrTarget(empty as never, origin)
            expect(url).toBe(origin)
            expect(url).not.toContain('/t/')
        }
    })

    it('export.ts 里调用的是 templateId（而不是 window.location.href / origin 当参数）', () => {
        const src = readFileSync(resolve(__dirname, '../logic/export.ts'), 'utf8')
        expect(src).toContain('resolveQrTarget(templateId)') /* 不带 origin → 用默认 pages.dev */
    })
})

describe('二维码旁的小字', () => {
    it('水印里画了「扫码获取同样模板！」', async () => {
        const { readFileSync } = await import('node:fs')
        const { resolve } = await import('node:path')
        const src = readFileSync(resolve(__dirname, '../logic/canvasDraw.ts'), 'utf8')
        expect(src).toContain('扫码获取同样模板！')
        // 文案必须紧跟在 drawImage(qr, ...) 之后，否则它可能被画到别处
        const qrDraw = src.indexOf('this.ctx.drawImage(qr, qrX, qrY, qrSize, qrSize)')
        const caption = src.indexOf('fillText(QR_CAPTION')  // 取使用处，不是常量定义处
        expect(qrDraw).toBeGreaterThan(-1)
        expect(caption).toBeGreaterThan(qrDraw)
    })
})
