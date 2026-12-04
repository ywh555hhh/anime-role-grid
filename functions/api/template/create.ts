import { z } from 'zod';
import { readBodyWithLimit } from '../../_lib/request-body';
import { serverError } from '../../_lib/api-error';
import { hashIpForPurpose } from '../../_lib/privacy';

interface Env {
    DB: D1Database;
    /**
     * 隐私盐：与 functions/api/save.ts 共用同一个环境变量，绝不能在代码里硬编码。
     * 哈希时按用途（save / ugc）加前缀派生，两张表的哈希互不可比。
     */
    PRIVACY_SALT?: string;
}

/**
 * 请求体硬上限：超过就拒，连 JSON 都不解析。
 * 正常建模板是「40 字标题 + 60 个格子标签」，几十 KB 都算宽裕。
 */
const MAX_BODY_BYTES = 64 * 1024;

/** 落库文本上限：超出截断（用户输入长一点不该整单失败），但绝不无限存 */
const MAX_TITLE_LENGTH = 40;
const MAX_ITEM_LENGTH = 40;
const MAX_CREATOR_LENGTH = 40;
const MAX_TEMPLATE_NAME_LENGTH = 40;

/** 网格规模：UI 允许 1~6 列，格子最多 60 个（6×10） */
const MIN_COLS = 1;
const MAX_COLS = 6;
const MAX_ITEMS = 60;

/** 模板类型只允许这三种（与 src/types/grid.ts 的 CustomTemplate['type'] 对齐） */
const TEMPLATE_TYPES = ['grid', 'bingo', 'tier'] as const;

/** zod 粗筛阶段允许的单字段长度；落库前还会按上面的上限截断 */
const MAX_RAW_TEXT_LENGTH = MAX_BODY_BYTES;

/**
 * 建模板节流参数。导出是为了让回归测试直接引用同一组数字。
 *
 * 计数在 isolate 内存里，跨 colo/isolate 不共享，是**近似**限流 ——
 * 与 /api/search、/api/save 的取舍相同：目标是挡住「一个脚本反复建模板」，
 * 而不是精确配额；也不值得为每次建模板多读写一次 D1。
 */
export const CREATE_RATE_LIMIT = {
    /** 单个 IP 每小时最多建多少个模板（正常手动制表远用不到） */
    perIpPerHour: 10,
    /** 本 isolate 每小时最多建多少个 */
    perIsolatePerHour: 100,
    /** 窗口长度：1 小时 */
    windowMs: 3_600_000,
    /** 每 IP 计数表的软上限，超过就顺手清理过期条目 */
    maxTrackedIps: 5_000,
} as const;

interface RateWindow {
    count: number;
    resetAt: number;
}

const perIpWindows = new Map<string, RateWindow>();
let isolateWindow: RateWindow = { count: 0, resetAt: 0 };

/** 惰性清理：只在表变大时扫一遍，避免每个请求都做全表遍历 */
function pruneIpWindows(now: number): void {
    if (perIpWindows.size <= CREATE_RATE_LIMIT.maxTrackedIps) return;
    for (const [ip, window] of perIpWindows) {
        if (window.resetAt <= now) perIpWindows.delete(ip);
    }
}

/** 取一个配额；先检查后自增，被拒的请求不消耗配额 */
function takeCreateQuota(ip: string, now: number): boolean {
    const { perIpPerHour, perIsolatePerHour, windowMs } = CREATE_RATE_LIMIT;

    const ipWindow = perIpWindows.get(ip);
    if (ipWindow && ipWindow.resetAt > now && ipWindow.count >= perIpPerHour) return false;
    if (isolateWindow.resetAt > now && isolateWindow.count >= perIsolatePerHour) return false;

    if (!ipWindow || ipWindow.resetAt <= now) {
        perIpWindows.set(ip, { count: 1, resetAt: now + windowMs });
    } else {
        ipWindow.count++;
    }

    if (isolateWindow.resetAt <= now) {
        isolateWindow = { count: 1, resetAt: now + windowMs };
    } else {
        isolateWindow.count++;
    }

    pruneIpWindows(now);
    return true;
}

/**
 * 建模板请求体。
 *
 * 为什么必须校验：这个接口匿名可建，旧实现只检查了 `title` 与 `config.items`
 * 存在，然后把整个 `config` 原样 `JSON.stringify` 落库 —— title 可以无限长、
 * `items` 可以无限多、`type` 可以是任意字符串，建多少个也没有任何约束。
 *
 * 未知字段（旧实现会原样存下来）在这里被 zod 的默认 strip 丢掉：
 * 配置只保留服务端认识的形状，避免 custom_templates.config 变成任意 JSON 垃圾桶。
 */
const createRequestSchema = z.object({
    title: z.string().min(1).max(MAX_RAW_TEXT_LENGTH),
    type: z.enum(TEMPLATE_TYPES).optional(),
    config: z.object({
        cols: z.number().int().min(MIN_COLS).max(MAX_COLS),
        items: z.array(z.string().max(MAX_RAW_TEXT_LENGTH)).min(1).max(MAX_ITEMS),
        creator: z.string().max(MAX_RAW_TEXT_LENGTH).optional(),
        templateName: z.string().max(MAX_RAW_TEXT_LENGTH).optional(),
        voting: z.object({ enabled: z.boolean().optional() }).optional(),
    }),
});

type CreateTemplateRequest = z.infer<typeof createRequestSchema>;

function jsonResponse(
    status: number,
    payload: unknown,
    extraHeaders: Record<string, string> = {},
): Response {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json', ...extraHeaders },
    });
}

/** 按码点截断，避免把代理对（emoji）切成半个字符 */
function clampText(value: string, max: number): string {
    const chars = Array.from(value);
    return chars.length > max ? chars.slice(0, max).join('') : value;
}

function normalizeConfig(config: CreateTemplateRequest['config']) {
    const normalized: Record<string, unknown> = {
        cols: config.cols,
        items: config.items.map((item) => clampText(item, MAX_ITEM_LENGTH)),
    };
    if (config.creator !== undefined) normalized.creator = clampText(config.creator, MAX_CREATOR_LENGTH);
    if (config.templateName !== undefined) {
        normalized.templateName = clampText(config.templateName, MAX_TEMPLATE_NAME_LENGTH);
    }
    if (config.voting !== undefined) normalized.voting = { enabled: config.voting.enabled === true };
    return normalized;
}

function generateShortId(length = 5): string {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const limit = Math.floor(256 / chars.length) * chars.length; // 248：丢掉 >=248 的字节，避免取模偏置
    let result = '';
    while (result.length < length) {
        const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
        for (const b of bytes) {
            if (b < limit && result.length < length) result += chars[b % chars.length];
        }
    }
    return result;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
    const { request, env } = context;

    try {
        // 0. 体积：解析之前就把过大的请求挡掉
        const bodyResult = await readBodyWithLimit(request, MAX_BODY_BYTES);
        if (!bodyResult.ok) {
            return bodyResult.reason === 'too-large'
                ? jsonResponse(413, { error: 'Payload too large' })
                : jsonResponse(400, { error: 'Unreadable request body' });
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(bodyResult.text);
        } catch {
            return jsonResponse(400, { error: 'Invalid JSON payload' });
        }

        const validation = createRequestSchema.safeParse(parsed);
        if (!validation.success) {
            return jsonResponse(400, { error: 'Invalid payload' });
        }
        const body: CreateTemplateRequest = validation.data;

        const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';

        // 1. 限流：放在格式校验之后、任何 D1 / 哈希计算之前
        if (!takeCreateQuota(ip, Date.now())) {
            console.warn('[api/template/create] rate limited');
            return jsonResponse(
                429,
                { error: 'Too Many Requests' },
                {
                    'Retry-After': String(Math.ceil(CREATE_RATE_LIMIT.windowMs / 1000)),
                    'Cache-Control': 'no-store',
                },
            );
        }

        // 与 save.ts 同源：盐只能来自环境变量，缺失就拒绝写入（硬编码盐等于把 IPv4 哈希变成可穷举）
        const SALT = env.PRIVACY_SALT;
        if (!SALT) {
            return jsonResponse(500, { error: 'PRIVACY_SALT is not configured' });
        }
        // 用途前缀 `ugc`：与 saves.user_hash 不可互查，避免从模板作者反查到其存档（反之亦然）
        const authorHash = await hashIpForPurpose(ip, SALT, 'ugc');

        const title = clampText(body.title, MAX_TITLE_LENGTH);
        const config = normalizeConfig(body.config);

        let id = generateShortId();
        let retries = 3;
        while (retries > 0) {
            try {
                await env.DB.prepare(
                    'INSERT INTO custom_templates (id, type, title, author_ip_hash, config, created_at) VALUES (?, ?, ?, ?, ?, ?)'
                ).bind(
                    id,
                    body.type || 'grid',
                    title,
                    authorHash,
                    JSON.stringify(config),
                    Math.floor(Date.now() / 1000)
                ).run();
                break;
            } catch (e: any) {
                if (e.message && e.message.includes('UNIQUE constraint failed')) {
                    id = generateShortId();
                    retries--;
                } else {
                    throw e;
                }
            }
        }

        if (retries === 0) {
            return jsonResponse(500, { error: 'Failed to generate ID' });
        }

        return jsonResponse(200, { success: true, id }, { 'Cache-Control': 'no-store' });

    } catch (e: any) {
        // 不把内部错误原文回给客户端（会泄露表名/SQL/依赖版本）
        return serverError('api/template/create', e);
    }
}
