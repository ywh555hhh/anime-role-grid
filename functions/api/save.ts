import { z } from 'zod';
import { TEMPLATES } from '../../src/logic/templates';

interface Env {
    DB: D1Database;
    /** 隐私盐：只来自环境变量，缺失时拒绝写入 */
    PRIVACY_SALT?: string;
}

/** 请求体硬上限：超过就拒，连 JSON 都不解析（64 KiB 足够 30 个槽位的正常存档） */
const MAX_BODY_BYTES = 64 * 1024;

/** 一次提交最多槽位数（3x3 ~ 5x6 的网格都够用） */
const MAX_ITEMS = 30;

/**
 * templateId 允许的字符：内置模板（`classic`、`char_1x1`）与自定义模板
 * （5 位字母数字）都在这个范围内。先挡格式，避免把任意字符串送进 D1 查询。
 */
const TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_]{1,64}$/;

/** 落库文本的长度上限：超出截断而不是拒绝（用户输入不该因为长一点就整个失败） */
const MAX_LABEL_LENGTH = 60;
const MAX_NAME_LENGTH = 80;
const MAX_TITLE_LENGTH = 100;

/** 单条图片地址落库上限；超过的地址直接丢弃（data:image 本来就丢弃） */
const MAX_STORED_URL_LENGTH = 2048;

/**
 * 幂等键格式（客户端生成，重试时原样重发）。
 * 只允许 URL 安全字符，长度限定在 8~64：既能容纳 UUID，也能挡住任意长字符串。
 */
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * zod 的「粗筛」上限：只用来挡住异常大的单字段，
 * 真正落库前还会用上面的常量截断。给 data:image 留出请求体上限的空间。
 */
const MAX_RAW_TEXT_LENGTH = MAX_BODY_BYTES;

const characterSchema = z.object({
    name: z.string().max(MAX_RAW_TEXT_LENGTH).optional(),
    image: z.string().max(MAX_RAW_TEXT_LENGTH).optional(),
    bangumiId: z.number().int().nonnegative().optional(),
    category: z.string().max(MAX_RAW_TEXT_LENGTH).optional(),
    subjectType: z.string().max(MAX_RAW_TEXT_LENGTH).optional(),
});

const itemSchema = z.object({
    label: z.string().max(MAX_RAW_TEXT_LENGTH).optional(),
    imgUrl: z.string().max(MAX_RAW_TEXT_LENGTH).optional(),
    character: characterSchema.optional().nullable(),
});

/**
 * 请求体形状。这里只做类型与量级校验，业务规则（截断、丢 data:image）在下面处理。
 *
 * 为什么必须校验：`/api/save` 是匿名可写的，之前 `await request.json()` 之后
 * 只检查了 `Array.isArray(items)`，于是字段类型、长度、条数全由客户端决定，
 * 既能一次写入上万条记录，也能把任意类型的值塞进 D1。
 */
const saveRequestSchema = z.object({
    templateId: z.string().min(1).max(64).regex(TEMPLATE_ID_PATTERN),
    customTitle: z.string().max(MAX_RAW_TEXT_LENGTH).optional(),
    items: z.array(itemSchema).max(MAX_ITEMS),
});

type SaveRequest = z.infer<typeof saveRequestSchema>;

type BodyReadResult =
    | { ok: true; text: string }
    | { ok: false; reason: 'too-large' | 'unreadable' };

/**
 * 在字节上限内读取请求体。
 *
 * 只信 `Content-Length` 不够：它可以缺失，也可以撒谎（分块传输）。
 * 所以先按声明长度快速拒绝，再边读边计数，任何一步超限都立刻停。
 */
async function readBodyWithLimit(request: Request, maxBytes: number): Promise<BodyReadResult> {
    const declared = request.headers.get('Content-Length');
    if (declared) {
        const value = Number(declared);
        if (Number.isFinite(value) && value > maxBytes) return { ok: false, reason: 'too-large' };
    }

    if (!request.body) return { ok: true, text: '' };

    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;

            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => undefined);
                return { ok: false, reason: 'too-large' };
            }
            chunks.push(value);
        }
    } catch {
        return { ok: false, reason: 'unreadable' };
    } finally {
        reader.releaseLock();
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return { ok: true, text: new TextDecoder().decode(merged) };
}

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

function clampText(value: string, max: number): string {
    return value.length > max ? value.slice(0, max) : value;
}

// ---------------------------------------------------------------- 模板白名单

/**
 * 内置模板的槽位标签（id → 每一格的默认问题）。
 *
 * 为什么服务端要自己持有一份：`/api/save` 匿名可写，旧实现把客户端给的 `label`
 * 原样写进 `save_items.slot_label`，而公开统计正是按 slot_label 分组 ——
 * 任何人提交任意标签，都能凭空在榜单里造出一个新「格子」。
 * 这里直接复用前端同一份模板定义，服务端与前端不会漂移。
 */
const BUILTIN_TEMPLATE_LABELS = new Map<string, string[]>(
    TEMPLATES.map((template) => [template.id, template.items]),
);

interface CustomTemplateRow {
    config: string | null;
}

/**
 * 取模板的槽位标签（按 index 对齐）。
 *
 * 返回 null 表示模板不存在或配置损坏，调用方按 400 处理：
 * 先在写库前把「不存在的模板」和「越界槽位」挡掉，而不是先写进去再让统计去消化脏数据。
 * 内置模板走内存表；自定义模板读 custom_templates（主键查询，读取量为常数级）。
 */
async function resolveTemplateSlotLabels(
    env: Env,
    templateId: string,
): Promise<string[] | null> {
    const builtin = BUILTIN_TEMPLATE_LABELS.get(templateId);
    if (builtin) return builtin;

    const row = await env.DB.prepare('SELECT config FROM custom_templates WHERE id = ?')
        .bind(templateId)
        .first<CustomTemplateRow>();
    if (!row || typeof row.config !== 'string') return null;

    let config: unknown;
    try {
        config = JSON.parse(row.config);
    } catch {
        return null;
    }
    if (typeof config !== 'object' || config === null || Array.isArray(config)) return null;

    const rawItems = (config as { items?: unknown }).items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) return null;
    if (!rawItems.every((label): label is string => typeof label === 'string')) return null;
    return rawItems;
}

// ---------------------------------------------------------------- 限流

/**
 * 保存节流参数。导出是为了让回归测试直接引用同一组数字。
 *
 * 计数在 isolate 内存里，跨 colo/isolate 不共享，是**近似**限流 ——
 * 与 /api/search 的取舍相同：目标是挡住「一个脚本一遍遍提交」，
 * 而不是精确配额；也不值得为每次保存多读写一次 D1。
 */
export const SAVE_RATE_LIMIT = {
    /** 单个 IP 每小时最多保存多少次（正常手动点保存远用不到） */
    perIpPerHour: 30,
    /** 本 isolate 每小时最多保存多少次 */
    perIsolatePerHour: 600,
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
    if (perIpWindows.size <= SAVE_RATE_LIMIT.maxTrackedIps) return;
    for (const [ip, window] of perIpWindows) {
        if (window.resetAt <= now) perIpWindows.delete(ip);
    }
}

/** 取一个配额；先检查后自增，被拒的请求不消耗配额 */
function takeSaveQuota(ip: string, now: number): boolean {
    const { perIpPerHour, perIsolatePerHour, windowMs } = SAVE_RATE_LIMIT;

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
 * Identify device type from User Agent
 */
function getDeviceType(userAgent: string | null): string {
    if (!userAgent) return 'Unknown';
    if (/mobile|android|iphone|ipad|ipod/i.test(userAgent)) {
        return 'Mobile';
    }
    return 'Desktop';
}

/**
 * Generate privacy-preserving hash from IP
 * Uses SHA-256 with a static salt
 */
async function generateUserHash(ip: string, env: any): Promise<string> {
    if (!env || !env.PRIVACY_SALT) {
        throw new Error('FATAL: PRIVACY_SALT is not configured. refusing to save data.');
    }
    const SALT = env.PRIVACY_SALT;
    const msgBuffer = new TextEncoder().encode(ip + SALT);
    const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
    const { request, env } = context;

    try {
        // 0. 体积与类型：解析之前就把过大的请求挡掉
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

        const validation = saveRequestSchema.safeParse(parsed);
        if (!validation.success) {
            return jsonResponse(400, { error: 'Invalid payload' });
        }

        const { templateId, customTitle, items }: SaveRequest = validation.data;

        // 幂等键：可选（旧客户端没有），有就必须合法。
        // 匿名写库没有登录态，网络超时后客户端重试会再写一条一模一样的存档；
        // 带同一个 Idempotency-Key 的重试由服务端收敛到同一行 saves。
        const rawIdempotencyKey = request.headers.get('Idempotency-Key');
        if (rawIdempotencyKey !== null && !IDEMPOTENCY_KEY_PATTERN.test(rawIdempotencyKey)) {
            return jsonResponse(400, { error: 'Invalid Idempotency-Key' });
        }
        const idempotencyKey = rawIdempotencyKey;

        // 1. Collect Metadata
        const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
        const userAgent = request.headers.get('User-Agent');
        const referer = request.headers.get('Referer');

        // 2. 限流：放在格式校验之后、任何 D1 访问之前
        if (!takeSaveQuota(ip, Date.now())) {
            console.warn(`[Save] rate limited ip=${ip}`);
            return jsonResponse(
                429,
                { error: 'Too Many Requests' },
                {
                    'Retry-After': String(Math.ceil(SAVE_RATE_LIMIT.windowMs / 1000)),
                    'Cache-Control': 'no-store',
                },
            );
        }

        // 3. 幂等：同一个 key 已经落过库就直接返回原来的 id（不再写一行）。
        //    必须放在限流之后，保证匿名请求不能靠重复 key 绕过限流去打 D1。
        if (idempotencyKey) {
            const existing = await env.DB.prepare(
                'SELECT id, template_id FROM saves WHERE idempotency_key = ?'
            )
                .bind(idempotencyKey)
                .first<{ id: string; template_id: string }>();
            if (existing) {
                if (existing.template_id !== templateId) {
                    // key 被复用到另一份存档：拒绝，避免把 A 的 id 当 B 的结果返回
                    return jsonResponse(409, { error: 'Idempotency-Key reused for a different template' });
                }
                return jsonResponse(200, { success: true, id: existing.id, duplicate: true });
            }
        }

        // 4. 模板与槽位服务端校验：不存在 / 越界一律在写库前拒绝。
        //    slot_label 也改为从模板定义取，不再采信客户端提交的标签。
        const slotLabels = await resolveTemplateSlotLabels(env, templateId);
        if (!slotLabels) {
            return jsonResponse(400, { error: 'Unknown template' });
        }
        if (items.length > slotLabels.length) {
            return jsonResponse(400, { error: 'Slot index out of range' });
        }

        // 5. Compute Privacy Data
        const userHash = await generateUserHash(ip, env);
        const deviceType = getDeviceType(userAgent);

        // 6. Generate ID
        const saveId = crypto.randomUUID();

        // 7. Prepare Database Ops
        const statements = [];

        // Insert Main Record with Analytics Data
        statements.push(
            env.DB.prepare(
                'INSERT INTO saves (id, template_id, custom_title, user_hash, device_type, referer, idempotency_key) VALUES (?, ?, ?, ?, ?, ?, ?)'
            ).bind(
                saveId,
                templateId,
                customTitle ? clampText(customTitle, MAX_TITLE_LENGTH) : null,
                userHash,
                deviceType,
                referer || null,
                idempotencyKey
            )
        );

        // Insert Items
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (item.character && item.character.name) {
                let imgUrl = item.imgUrl || item.character.image || null;

                // OPTIMIZATION: Do not save Base64 data to D1 to save space
                if (imgUrl && imgUrl.startsWith('data:image')) {
                    imgUrl = null;
                }
                // 超长地址不落库：正常图床地址远小于这个上限
                if (imgUrl && imgUrl.length > MAX_STORED_URL_LENGTH) {
                    imgUrl = null;
                }

                // V3 Analytics Data
                const bangumiId = item.character.bangumiId || null;
                const category = item.character.category
                    ? clampText(item.character.category, 20)
                    : null;
                const subjectType = item.character.subjectType
                    ? clampText(item.character.subjectType, 20)
                    : null;

                statements.push(
                    env.DB.prepare(
                        'INSERT INTO save_items (save_id, slot_index, slot_label, character_name, img_url, bangumi_id, item_category, subject_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
                    ).bind(
                        saveId,
                        i,
                        // 槽位标签来自模板定义，不是客户端提交值：
                        // 公开统计按 slot_label 分组，采信客户端就能凭空造新格子。
                        clampText(slotLabels[i], MAX_LABEL_LENGTH),
                        clampText(item.character.name, MAX_NAME_LENGTH),
                        imgUrl,
                        bangumiId,
                        category,
                        subjectType
                    )
                );
            }
        }

        // Execute
        if (statements.length > 0) {
            try {
                await env.DB.batch(statements);
            } catch (e: any) {
                // 并发重试：两个请求同时通过了上面的存在性查询，后到的那个会在
                // 唯一索引上失败（整个 batch 是事务，items 也不会写进去）。
                // 这时把先落库的那一行返回给客户端，结果与命中已有记录一致。
                const conflict = idempotencyKey && /UNIQUE constraint failed: saves\.idempotency_key/i.test(String(e?.message));
                if (!conflict) throw e;

                const existing = await env.DB.prepare(
                    'SELECT id, template_id FROM saves WHERE idempotency_key = ?'
                )
                    .bind(idempotencyKey)
                    .first<{ id: string; template_id: string }>();
                if (existing && existing.template_id === templateId) {
                    return jsonResponse(200, { success: true, id: existing.id, duplicate: true });
                }
                throw e;
            }
        }

        return jsonResponse(200, { success: true, id: saveId });

    } catch (e: any) {
        return jsonResponse(500, { error: e.message });
    }
}
