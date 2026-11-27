import { describe, it, expect } from "vitest";
import { bgmThumb, needsProxy, proxyImage } from "~/logic/imageUrl";

/**
 * 图片地址处理
 * ============
 *
 * 站里有两种图片来源：
 *   - Bangumi 的图（lain.bgm.tv）→ 走同源代理 /api/img
 *   - **用户自己上传的图**（dataURL）→ 必须原样放行
 *
 * 第二条是 /hangla「自定义上传」的前提：
 * 上传的图存成 base64 dataURL，它要能一路走到导出画布上，
 * 中间任何一步把它改写或拦下，导出的图里就是一块空白。
 */
const DATA_URL =
    "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

describe("dataURL（用户上传的图）", () => {
    it("needsProxy 判定为不需要代理", () => {
        expect(needsProxy(DATA_URL)).toBe(false);
    });

    it("proxyImage 原样放行 —— 不能被改写成 /api/img?url=...", () => {
        expect(proxyImage(DATA_URL)).toBe(DATA_URL);
    });

    it("bgmThumb 原样放行 —— 不能去改它的 pathname", () => {
        // bgmThumb 内部会 new URL(url) 再改 pathname。
        // dataURL 也必须能安全地过这一关（不能抛异常、不能被改）。
        expect(bgmThumb(DATA_URL, 400)).toBe(DATA_URL);
    });

    it("空值安全", () => {
        expect(proxyImage("")).toBe("");
        expect(proxyImage(undefined)).toBe("");
        expect(needsProxy(undefined)).toBe(false);
    });
});

describe("Bangumi 的图", () => {
    const BGM = "https://lain.bgm.tv/r/400/pic/cover/l/53/5a/1310_9lYV.jpg";

    it("需要走代理", () => {
        expect(needsProxy(BGM)).toBe(true);
        expect(proxyImage(BGM)).toBe(`/api/img?url=${encodeURIComponent(BGM)}`);
    });

    it("bgmThumb 派生缩略图", () => {
        expect(bgmThumb(BGM, 200)).toContain("/r/200/");
    });

    it("已经是缩略图的不重复叠加", () => {
        const once = bgmThumb(BGM, 200);
        expect(bgmThumb(once, 200)).toBe(once);
    });
});

describe("站内与其它来源", () => {
    it("站内路径原样放行", () => {
        expect(proxyImage("/logo.png")).toBe("/logo.png");
    });

    it("blob URL 原样放行", () => {
        expect(proxyImage("blob:http://localhost/x")).toBe("blob:http://localhost/x");
    });

    it("非 Bangumi 的第三方图原样放行（不越权代理）", () => {
        const other = "https://example.com/a.jpg";
        expect(needsProxy(other)).toBe(false);
        expect(proxyImage(other)).toBe(other);
    });
});
