/**
 * 分享用的「可传播地址」。
 *
 * 为什么要单独定一个域名：**QQ / 微信内置浏览器会拦截 `oshigrid.me`**
 * （自定义域名在那边被判风险，直接点开往往是"已停止访问该网页"）。
 * 但 Cloudflare Pages 的 `*.pages.dev` 域名能正常打开。
 *
 * 而站点的主要传播方式是**扫码**（导出图片右下角那张二维码），
 * 所以二维码里必须编「能打开的地址」，否则扫了等于白扫 ——
 * 一张图被转进微信群，谁扫都打不开，传播链就断在第一步。
 *
 * 注意：这里**只影响二维码**。页面内的路由、分享按钮、复制链接仍然用
 * 当前 origin（`oshigrid.me`），因为站内跳转不受 QQ/微信拦截影响。
 */
export const SHARE_QR_ORIGIN = 'https://anime-role-grid.pages.dev'

/**
 * 二维码目标：`<SHARE_QR_ORIGIN>/t/<templateId>`。
 *
 * 没有 templateId 时退回 `SHARE_QR_ORIGIN` 首页 —— 绝不编出 `/t/undefined`。
 * 传 `origin` 只用于测试与本地预览（默认就是 SHARE_QR_ORIGIN）。
 */
export function resolveQrTarget(
    templateId: string | undefined | null,
    origin: string = SHARE_QR_ORIGIN,
): string {
    return templateId ? `${origin}/t/${templateId}` : origin
}
