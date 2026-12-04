// @vitest-environment node
/**
 * 入口页「加载失败」兜底的回归守卫
 *
 * 背景：index.html 里内联了一段兜底逻辑，任何 `<script>` / `<link>` 加载失败都会
 * 显示「页面没能加载出来」。Cloudflare 会在响应里注入跨域的
 * `static.cloudflareinsights.com/beacon.min.js`（Web Analytics）；它被广告拦截器
 * 或网络屏蔽挡掉时，兜底会误报致命错误 —— Vue 随后挂载成功又把提示撤掉，
 * 用户看到的就是一闪而过的错误页。
 *
 * 修法：只有**同源**资源失败才算致命。本用例把那段函数从 HTML 里取出来直接跑，
 * 确保跨域脚本（beacon / Google Fonts）永远不会再触发错误页。
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')

/** 从 HTML 里抠出 isCriticalAsset 的实现（它在内联脚本里，没有模块导出）。 */
function loadIsCriticalAsset(): (node: { src?: string; href?: string }) => boolean {
    const match = html.match(/function isCriticalAsset\(node\) \{[\s\S]*?\n {6}\}/)
    expect(match, 'index.html 里找不到 isCriticalAsset —— 兜底逻辑被改写了？').not.toBeNull()
    const factory = new Function(
        'location',
        `${match![0]}\nreturn isCriticalAsset;`,
    ) as (loc: { href: string; origin: string }) => (node: { src?: string; href?: string }) => boolean
    return factory({ href: 'https://oshigrid.me/some/page', origin: 'https://oshigrid.me' })
}

describe('index.html 加载失败兜底', () => {
    it('跨域资源失败不算致命（Cloudflare beacon / Google Fonts）', () => {
        const isCritical = loadIsCriticalAsset()
        expect(isCritical({ src: 'https://static.cloudflareinsights.com/beacon.min.js' })).toBe(false)
        expect(isCritical({ href: 'https://fonts.googleapis.com/css2?family=Noto+Serif+SC' })).toBe(false)
    })

    it('本站资源失败仍然报错', () => {
        const isCritical = loadIsCriticalAsset()
        expect(isCritical({ src: 'https://oshigrid.me/assets/index-abc.js' })).toBe(true)
        expect(isCritical({ src: '/assets/index-abc.js' })).toBe(true)
        expect(isCritical({ href: '/assets/index-abc.css' })).toBe(true)
    })

    it('error 监听器过滤后才调用 failBecause', () => {
        const handler = html.match(/addEventListener\('error',[\s\S]*?\}, true\)/)
        expect(handler, '找不到 error 监听器').not.toBeNull()
        expect(handler![0]).toContain('isCriticalAsset')
        // 只盯着 SCRIPT / LINK，别把图片失败也当成整页失败
        expect(handler![0]).toContain("tagName === 'SCRIPT'")
        expect(handler![0]).toContain("tagName === 'LINK'")
    })
})
