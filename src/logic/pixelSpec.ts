/**
 * 渲染 / 导出的像素规格（单一真相源）
 * ==================================
 *
 * 图片导出（`canvasDraw.ts`）、/hangla 导出（`hanglaDraw.ts`）、视频导出
 * （`video-export.ts`）原本各写一份同样的尺寸常量。这里只是把它们**搬到一处**，
 * 数值逐字不变（等价性由 `tests/pixel-spec.test.ts` 对照
 * `tests/fixtures/pixel-spec.baseline.json` 守着，该 fixture 是抽之前的快照）。
 *
 * 规矩：**只搬运，不改数值**。要动视觉，单独一轮，并同时更新 fixture。
 */
import { THEME } from './constants/theme'

/** 单元格宽度（主站高分辨率静态导出固定 300） */
export const CELL_WIDTH = 300

/** 单元格高度：由 THEME 的 120/187 长宽比算出 = 467.5 */
export const CELL_HEIGHT = CELL_WIDTH / THEME.layout.cellAspectRatio

/** 名字条高度：467.5 × 25/187 = 62.5 */
export const LABEL_HEIGHT = CELL_HEIGHT * THEME.layout.labelHeightRatio

/** 描边宽度 */
export const BORDER_WIDTH = 4

/** 画布内边距 */
export const PIXEL_PADDING = 60

/** 标题区高度（standard） */
export const PIXEL_TITLE_HEIGHT = 160

/** 标题区高度（challenge，多一行副标题） */
export const PIXEL_CHALLENGE_TITLE_HEIGHT = 250

/** 底部水印区高度（纯文字） */
export const PIXEL_WATERMARK_HEIGHT = 60

/** 底部水印区高度（带二维码） */
export const PIXEL_QR_WATERMARK_HEIGHT = 180

/**
 * 视频导出的设计 token。
 *
 * 相对基线画布（1080 宽的 0.8 倍）定义，再按 `scale` 缩放；
 * `baseCardWidth = 1080 * 0.8` 是「卡宽基准」，与平台无关。
 */
export const VIDEO_SPEC = {
    /** 卡片最多占画布的 0.8（宽、高各一次） */
    maxCardRatio: 0.8,
    /** 卡宽基准：1080 × 0.8 = 864 */
    baseCardWidth: 1080 * 0.8,
    /** 标签条高 / 卡宽 = 25 / 120 = 0.208333… */
    labelHeightToWidthRatio: 25 / 120,
    /** 卡片投影偏移（× scale） */
    shadowOffsetY: 10,
    /** 卡片投影模糊（× scale） */
    shadowBlur: 20,
    /** 描边宽度（× scale） */
    strokeWidth: 10,
    /** 类别标题字号（× scale） */
    titleFontSize: 80,
    /** 标签字号（× scale） */
    labelFontSize: 80,
    /** 显示名字时的卡片长宽比 120 / 212 */
    aspectRatioWithName: 120 / 212,
    /** 名字、标签都不显示时的长宽比 120 / 187 */
    aspectRatioNoLabel: 120 / 187,
} as const
