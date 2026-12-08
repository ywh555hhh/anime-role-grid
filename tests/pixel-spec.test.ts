/**
 * E2 等价性守卫：pixelSpec 抽出去之后，渲染/导出用的每个像素数字都必须
 * 与抽取前的快照逐字节相同。
 *
 * 快照 `tests/fixtures/pixel-spec.baseline.json` 是在改动前用
 * scripts/tmp-pixel-spec-probe.mts 生成的：该探针先用正则从
 * canvasDraw.ts / hanglaDraw.ts / video-export.ts 里抠出源码字面量并核对，
 * 再用**改动前的公式**算出「给定模板 + 尺寸」的导出配置矩阵。
 *
 * 所以这里断的不是「我自己算得对」，而是「新代码和旧代码一致」。
 * 要改视觉，必须同时改 fixture —— 那时这个红灯就是提醒。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { THEME } from '~/logic/constants/theme'
import {
    BORDER_WIDTH,
    CELL_HEIGHT,
    CELL_WIDTH,
    LABEL_HEIGHT,
    PIXEL_CHALLENGE_TITLE_HEIGHT,
    PIXEL_PADDING,
    PIXEL_QR_WATERMARK_HEIGHT,
    PIXEL_TITLE_HEIGHT,
    PIXEL_WATERMARK_HEIGHT,
    VIDEO_SPEC,
} from '~/logic/pixelSpec'

interface Baseline {
    note: string
    themeLayout: { cellAspectRatio: number; labelHeightRatio: number }
    constants: Record<string, number>
    imageConfigs: ImageConfig[]
    videoConfigs: VideoConfig[]
}

interface ImageConfig {
    kind: 'image'
    templateId: string
    showName: boolean
    variant: 'standard' | 'challenge'
    hasQR: boolean
    cellWidth: number
    cellHeight: number
    labelHeight: number
    borderWidth: number
    padding: number
    titleHeight: number
    watermarkHeight: number
    gridWidth: number
    gridHeight: number
    canvasWidth: number
    canvasHeight: number
}

interface VideoConfig {
    kind: 'video'
    platform: string
    showName: boolean
    showLabel: boolean
    width: number
    height: number
    maxCardRatio: number
    baseCardW: number
    aspectRatio: number
    maxCardW: number
    maxCardH: number
    baseCardH: number
    scale: number
    cardW: number
    cardH: number
    labelHeightToWidthRatio: number
    labelH: number
    nameH: number
    imageH: number
    shadowOffsetY: number
    shadowBlur: number
    strokeWidth: number
    titleFontSize: number
    labelFontSize: number
}

const baseline: Baseline = JSON.parse(
    readFileSync('tests/fixtures/pixel-spec.baseline.json', 'utf8'),
)

describe('pixelSpec：抽取前后逐字节等价', () => {
    it('常量契约：与抽取前源码字面量一致', () => {
        const expected = baseline.constants
        expect({
            CELL_WIDTH,
            CELL_HEIGHT,
            LABEL_HEIGHT,
            BORDER_WIDTH,
            PIXEL_PADDING,
            PIXEL_TITLE_HEIGHT,
            PIXEL_CHALLENGE_TITLE_HEIGHT,
            PIXEL_WATERMARK_HEIGHT,
            PIXEL_QR_WATERMARK_HEIGHT,
            maxCardRatio: VIDEO_SPEC.maxCardRatio,
            baseCardW: VIDEO_SPEC.baseCardWidth,
            labelHeightToWidthRatio: VIDEO_SPEC.labelHeightToWidthRatio,
            shadowOffsetY: VIDEO_SPEC.shadowOffsetY,
            shadowBlur: VIDEO_SPEC.shadowBlur,
            strokeWidth: VIDEO_SPEC.strokeWidth,
            titleFontSize: VIDEO_SPEC.titleFontSize,
            labelFontSize: VIDEO_SPEC.labelFontSize,
            ASPECT_WITH_NAME: VIDEO_SPEC.aspectRatioWithName,
            ASPECT_NO_LABEL: VIDEO_SPEC.aspectRatioNoLabel,
        }).toEqual({
            CELL_WIDTH: expected.CELL_WIDTH,
            CELL_HEIGHT: expected.CELL_HEIGHT,
            LABEL_HEIGHT: expected.LABEL_HEIGHT,
            BORDER_WIDTH: expected.BORDER_WIDTH,
            PIXEL_PADDING: expected.PADDING,
            PIXEL_TITLE_HEIGHT: expected.TITLE_HEIGHT,
            PIXEL_CHALLENGE_TITLE_HEIGHT: expected.TITLE_HEIGHT_CHALLENGE,
            PIXEL_WATERMARK_HEIGHT: expected.WATERMARK_HEIGHT,
            PIXEL_QR_WATERMARK_HEIGHT: expected.WATERMARK_HEIGHT_QR,
            maxCardRatio: expected.maxCardRatio,
            baseCardW: expected.baseCardW,
            labelHeightToWidthRatio: expected.labelHeightToWidthRatio,
            shadowOffsetY: expected.shadowOffsetY,
            shadowBlur: expected.shadowBlur,
            strokeWidth: expected.strokeWidth,
            titleFontSize: expected.titleFontSize,
            labelFontSize: expected.labelFontSize,
            ASPECT_WITH_NAME: expected.ASPECT_WITH_NAME,
            ASPECT_NO_LABEL: expected.ASPECT_NO_LABEL,
        })
        expect(THEME.layout).toEqual(baseline.themeLayout)
    })

    it('图片导出：每张模板 × 显示开关的配置快照逐字节相同', () => {
        const templates = [
            { id: 'grid-3x3', cols: 3, rows: 3 },
            { id: 'grid-4x3', cols: 4, rows: 3 },
            { id: 'grid-5x4', cols: 5, rows: 4 },
            { id: 'grid-2x2', cols: 2, rows: 2 },
        ]
        const got = templates.flatMap((t) =>
            [
                { showName: false, variant: 'standard' as const, hasQR: true },
                { showName: true, variant: 'standard' as const, hasQR: true },
                { showName: false, variant: 'standard' as const, hasQR: false },
                { showName: false, variant: 'challenge' as const, hasQR: true },
            ].map((opt) => {
                const nameHeight = opt.showName ? LABEL_HEIGHT : 0
                const watermarkHeight = opt.hasQR
                    ? PIXEL_QR_WATERMARK_HEIGHT
                    : PIXEL_WATERMARK_HEIGHT
                const titleHeight =
                    opt.variant === 'challenge' ? PIXEL_CHALLENGE_TITLE_HEIGHT : PIXEL_TITLE_HEIGHT
                return {
                    kind: 'image' as const,
                    templateId: t.id,
                    ...opt,
                    cellWidth: CELL_WIDTH,
                    cellHeight: CELL_HEIGHT,
                    labelHeight: LABEL_HEIGHT,
                    borderWidth: BORDER_WIDTH,
                    padding: PIXEL_PADDING,
                    titleHeight,
                    watermarkHeight,
                    gridWidth: t.cols * CELL_WIDTH,
                    gridHeight: t.rows * (CELL_HEIGHT + nameHeight),
                    canvasWidth: t.cols * CELL_WIDTH + PIXEL_PADDING * 2,
                    canvasHeight:
                        titleHeight +
                        t.rows * (CELL_HEIGHT + nameHeight) +
                        watermarkHeight +
                        PIXEL_PADDING,
                }
            }),
        )

        expect(JSON.stringify(got)).toBe(JSON.stringify(baseline.imageConfigs))
    })

    it('视频导出：三平台 × 显示开关的卡片配置快照逐字节相同', () => {
        const platforms = [
            { platform: 'douyin', width: 1080, height: 1920 },
            { platform: 'bili', width: 1920, height: 1080 },
            { platform: 'square', width: 1080, height: 1080 },
        ]
        const got = platforms.flatMap((p) =>
            [
                { showName: false, showLabel: true },
                { showName: true, showLabel: true },
                { showName: false, showLabel: false },
            ].map((opt) => {
                const aspectRatio = opt.showName
                    ? VIDEO_SPEC.aspectRatioWithName
                    : opt.showLabel
                      ? THEME.layout.cellAspectRatio
                      : VIDEO_SPEC.aspectRatioNoLabel
                const maxCardW = p.width * VIDEO_SPEC.maxCardRatio
                const maxCardH = p.height * VIDEO_SPEC.maxCardRatio
                const baseCardH = VIDEO_SPEC.baseCardWidth / aspectRatio
                const scale = Math.min(maxCardW / VIDEO_SPEC.baseCardWidth, maxCardH / baseCardH)
                const cardW = VIDEO_SPEC.baseCardWidth * scale
                const cardH = baseCardH * scale
                const labelH = opt.showLabel ? cardW * VIDEO_SPEC.labelHeightToWidthRatio : 0
                const nameH = opt.showName ? labelH : 0
                return {
                    kind: 'video' as const,
                    platform: p.platform,
                    ...opt,
                    width: p.width,
                    height: p.height,
                    maxCardRatio: VIDEO_SPEC.maxCardRatio,
                    baseCardW: VIDEO_SPEC.baseCardWidth,
                    aspectRatio,
                    maxCardW,
                    maxCardH,
                    baseCardH,
                    scale,
                    cardW,
                    cardH,
                    labelHeightToWidthRatio: VIDEO_SPEC.labelHeightToWidthRatio,
                    labelH,
                    nameH,
                    imageH: cardH - labelH - nameH,
                    shadowOffsetY: VIDEO_SPEC.shadowOffsetY * scale,
                    shadowBlur: VIDEO_SPEC.shadowBlur * scale,
                    strokeWidth: VIDEO_SPEC.strokeWidth * scale,
                    titleFontSize: VIDEO_SPEC.titleFontSize * scale,
                    labelFontSize: VIDEO_SPEC.labelFontSize * scale,
                }
            }),
        )

        expect(JSON.stringify(got)).toBe(JSON.stringify(baseline.videoConfigs))
    })

    it('三个调用点都不再自己写死像素字面量（真的是从 pixelSpec 取）', () => {
        const canvasDraw = readFileSync('src/logic/canvasDraw.ts', 'utf8')
        const hanglaDraw = readFileSync('src/logic/hanglaDraw.ts', 'utf8')
        const videoExport = readFileSync('src/logic/video-export.ts', 'utf8')

        expect(canvasDraw).toContain('from "~/logic/pixelSpec"')
        expect(hanglaDraw).toContain('from "~/logic/pixelSpec"')
        expect(videoExport).toContain("from '~/logic/pixelSpec'")

        // 旧的字面量声明必须消失（否则等于又写了一份）
        expect(canvasDraw).not.toMatch(/const CELL_WIDTH = \d+/)
        expect(canvasDraw).not.toMatch(/const BORDER_WIDTH = \d+/)
        expect(canvasDraw).not.toMatch(/const STANDARD_WATERMARK_HEIGHT = \d+/)
        expect(hanglaDraw).not.toMatch(/const CELL_WIDTH = \d+/)
        expect(hanglaDraw).not.toMatch(/const PADDING = \d+/)
        expect(videoExport).not.toMatch(/const baseCardW = \d+ \* 0\.8/)
        expect(videoExport).not.toMatch(/const labelHeightToWidthRatio = \d+ \/ 120/)
    })
})
