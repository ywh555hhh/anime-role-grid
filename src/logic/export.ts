import QRCode from 'qrcode'

/**
 * 二维码该指向哪里：这张格子对应的模板页（`/t/<templateId>`）。
 * 没有 templateId 时退回 origin —— 绝不编出 `/t/undefined`。
 * 抽成纯函数是为了可测：扫码回不到同一模板这个 bug 曾经存在过（编码的是首页）。
 */
export function resolveQrTarget(templateId: string | undefined | null, origin: string): string {
    return templateId ? `${origin}/t/${templateId}` : origin
}
import { CanvasGenerator } from './canvasDraw'
import type { ExportTemplateConfig, GridItem } from '~/types'

export async function exportGridAsImage(
    list: GridItem[],
    templateId: string,
    customTitle: string,
    fileName: string,
    showName: boolean = false,
    templateConfig?: ExportTemplateConfig,
    qrCodeUrl?: string,
    variant?: 'standard' | 'challenge',
    templateName?: string,
    showLabel: boolean = true,
    showQRCode: boolean = true,
) {
    try {
        if (variant === 'challenge' && !qrCodeUrl) {
            try {
                qrCodeUrl = await QRCode.toDataURL(window.location.href, { margin: 1 })
            } catch (e) {
                console.warn('QR Code generation failed', e)
            }
        }

        if (variant === 'standard' && showQRCode && !qrCodeUrl) {
            try {
                // 二维码指向「这张格子对应的模板页」，不是站点首页：扫码后能回到同一个模板
                // （拿到模板 id 才能拼；没有 id 时退回首页，避免编出 /t/undefined）
                const qrTarget = resolveQrTarget(templateId, window.location.origin)
                qrCodeUrl = await QRCode.toDataURL(qrTarget, { margin: 1, width: 200 })
            } catch (e) {
                console.warn('QR Code generation failed', e)
            }
        }

        const generator = new CanvasGenerator()
        const dataUrl = await generator.generate({
            list,
            templateId,
            customTitle,
            showName,
            templateConfig,
            qrCodeUrl,
            variant,
            templateName,
            showLabel,
            showQRCode,
        })

        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as any).MSStream

        if (isIOS) {
            const win = window.open()
            if (win) {
                const img = win.document.createElement('img')
                img.src = dataUrl
                img.style.width = '100%'
                win.document.body.replaceChildren(img)
                win.document.title = '长按保存图片'
            }
        } else {
            const link = document.createElement('a')
            link.download = `${fileName}-${Date.now()}.png`
            link.href = dataUrl
            link.click()
        }

        return dataUrl
    } catch (error) {
        console.error('Export failed:', error)
        throw error
    }
}
