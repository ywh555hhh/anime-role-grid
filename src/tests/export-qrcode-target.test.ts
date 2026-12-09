import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveQrTarget } from '~/logic/export'

/**
 * 二维码必须指向「这张格子对应的模板页」`/t/<templateId>`，不是站点首页。
 *
 * 2026-12-09 之前：`exportGridAsImage()` 的 `qrCodeUrl` 由调用方传 `undefined`，
 * 兜底是 `QRCode.toDataURL(window.location.origin)` —— 扫码只回首页，
 * 回不到同一个模板。这里把"二维码编的是什么"钉成可断言的东西。
 */
describe('二维码目标地址', () => {
    const origin = 'https://oshigrid.me'

    it('有 templateId → /t/<id>', () => {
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
        expect(src).toContain('resolveQrTarget(templateId, window.location.origin)')
    })
})
