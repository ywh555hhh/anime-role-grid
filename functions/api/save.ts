import { z } from 'zod';

interface Env {
    DB: D1Database;
    /** 隐私盐：只来自环境变量，缺失时拒绝写入 */
    PRIVACY_SALT?: string;
}

/** 请求体硬上限：超过就拒，连 JSON 都不解析（64 KiB 足够 30 个槽位的正常存档） */
const MAX_BODY_BYTES = 64 * 1024;

/** 一次提交最多槽位数（3x3 ~ 5x6 的网格都够用） */
const MAX_ITEMS = 30;

/** 落库文本的长度上限：超出截断而不是拒绝（用户输入不该因为长一点就整个失败） */
const MAX_LABEL_LENGTH = 60;
const MAX_NAME_LENGTH = 80;
const MAX_TITLE_LENGTH = 100;

/** 单条图片地址落库上限；超过的地址直接丢弃（data:image 本来就丢弃） */
const MAX_STORED_URL_LENGTH = 2048;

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
    templateId: z.string().min(1).max(64),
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

function jsonResponse(status: number, payload: unknown): Response {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function clampText(value: string, max: number): string {
    return value.length > max ? value.slice(0, max) : value;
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

        // 1. Collect Metadata
        const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
        const userAgent = request.headers.get('User-Agent');
        const referer = request.headers.get('Referer');

        // 2. Compute Privacy Data
        const userHash = await generateUserHash(ip, env);
        const deviceType = getDeviceType(userAgent);

        // 3. Generate ID
        const saveId = crypto.randomUUID();

        // 4. Prepare Database Ops
        const statements = [];

        // Insert Main Record with Analytics Data
        statements.push(
            env.DB.prepare(
                'INSERT INTO saves (id, template_id, custom_title, user_hash, device_type, referer) VALUES (?, ?, ?, ?, ?, ?)'
            ).bind(
                saveId,
                templateId,
                customTitle ? clampText(customTitle, MAX_TITLE_LENGTH) : null,
                userHash,
                deviceType,
                referer || null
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
                        clampText(item.label ?? '', MAX_LABEL_LENGTH),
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
            await env.DB.batch(statements);
        }

        return jsonResponse(200, { success: true, id: saveId });

    } catch (e: any) {
        return jsonResponse(500, { error: e.message });
    }
}
