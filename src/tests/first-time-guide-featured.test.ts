import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TEMPLATES } from '~/logic/templates'

/**
 * 每天首次弹出的「推荐模板」框（FirstTimeGuide）。
 *
 * 2026-12-09 用户要求：
 *  1. 推荐换成年内新推的 + 两个常青模板：`oshi-2026` / `classic` / `9comic`
 *  2. 手机友好（卡片够大、字够大）
 *  3. 点一下要**真的切到那个模板** —— 以前三个按钮是硬编码的，点了只关弹窗
 */
const src = readFileSync(resolve(__dirname, '../components/FirstTimeGuide.vue'), 'utf8').replace(/\r\n/g, '\n')

describe('首页每日弹窗的推荐模板', () => {
    it('推荐的是 oshi-2026 / classic / 9comic 这三个', () => {
        const m = src.match(/const FEATURED_IDS = \[([^\]]+)\]/)
        expect(m).toBeTruthy()
        const ids = (m![1] ?? '').split(',').map((x) => x.trim().replace(/['"]/g, ''))
        expect(ids).toEqual(['oshi-2026', 'classic', '9comic'])
    })

    it('这三个 id 在模板表里都真实存在（不会渲染出空卡）', () => {
        for (const id of ['oshi-2026', 'classic', '9comic']) {
            expect(TEMPLATES.some((t) => t.id === id)).toBe(true)
        }
    })

    it('点击是切模板，不是只关弹窗', () => {
        expect(src).toContain("emit('select', tpl.id)")
        expect(src).toContain("defineEmits(['close', 'select'])")
    })

    it('不再硬编码模板名（改成从 TEMPLATES 取）', () => {
        expect(src).not.toContain('构成我人生的<br>9')
        expect(src).not.toContain('Bro 懂我的')
        expect(src).toContain('TEMPLATES.find')
    })

    it('手机友好：卡片最小高度 >= 96px，名字字号 >= 13px', () => {
        expect(src).toContain('min-h-[96px]')
        expect(src).toMatch(/text-\[13px\][^>]*font-bold/)
        // 触控反馈
        expect(src).toContain('active:scale-[0.98]')
    })
})
