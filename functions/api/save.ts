import { z } from 'zod';
import { TEMPLATES } from '../../src/logic/templates/index';
import { readBodyWithLimit } from '../_lib/request-body';
import { serverError } from '../_lib/api-error';
import { extractRefererHost, hashIpForPurpose } from '../_lib/privacy';
import { SAVE_HASH_VERSION } from '../../shared/stats-publish';

interface Env {
    DB: D1Database;
    /** 隐私盐：只来自环境变量，缺失时拒绝写入 */
    PRIVACY_SALT?: string;
}

/** 请求体硬上限：超过就拒，连 JSON 都不解析（64 KiB 足够 60 个槽位的正常存档） */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * 一次提交最多槽位数：与建模板（`template/create.ts` 的 60 格）对齐。
 *
 * 这里只是「不可能更长的数组」的粗筛；真正的上限是目标模板的槽位数，
 * 后面会按 `resolveTemplateSlotLabels()` 的结果再卡一次（超出的按错位槽位拒掉）。
 * 历史教训：这里曾经写 30，而 UI 能建 6×6=36 格，于是 31 格以上的模板
 * 永远存不进云端（哪怕只填一格，前端也会提交完整槽位数组）。
 */
const MAX_ITEMS = 60;

/**
 * templateId 允许的字符：内置模板（`classic`、`char_1x1`、**`oshi-2026`**）与自定义模板
 * （`custom_<行>x<列>`）都在这个范围内。先挡格式，避免把任意字符串送进 D1 查询。
 *
 * **必须包含 `-`**：2026-12-09 上线后实测，`oshi-2026` 因这条正则被拒 400，
 * 新模板的存档/分享直接不可用。`-` 在缓存键与 D1 主键里都安全。
 */
const TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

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

// ---------------------------------------------------------------- 幂等内容指纹

/**
 * 内容指纹的规范化（未摘要的明文字符串）。
 *
 * 为什么不直接 `JSON.stringify(validation.data)`：对象键顺序取决于解析实现，
 * 而这里要的是「同一份存档永远得到同一个串」。所以显式列出服务端真正关心的字段，
 * 顺序固定，可选字段统一成 `null`（缺省与显式 null 必须等价）。
 *
 * 采集范围 = 落库语义：`templateId`、`customTitle`、每个槽位的 label/imgUrl/
 * character 五项。`imageId` 这类纯客户端字段不在其中（zod 本来也会剥掉）。
 */
function canonicalSaveContent(payload: SaveRequest): string {
    const items = payload.items.map((item) => ({
        label: item.label ?? null,
        imgUrl: item.imgUrl ?? null,
        character: item.character
            ? {
                name: item.character.name ?? null,
                image: item.character.image ?? null,
                bangumiId: item.character.bangumiId ?? null,
                category: item.character.category ?? null,
                subjectType: item.character.subjectType ?? null,
            }
            : null,
    }));

    return JSON.stringify({
        templateId: payload.templateId,
        customTitle: payload.customTitle ?? null,
        items,
    });
}

/** SHA-256(规范化内容)，十六进制小写。 */
async function hashSaveContent(payload: SaveRequest): Promise<string> {
    const bytes = new TextEncoder().encode(canonicalSaveContent(payload));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 幂等键命中时要从 saves 里读回的字段 */
interface SaveHit {
    id: string;
    template_id: string;
    content_hash: string | null;
}

/**
 * 命中同一幂等键时，这次提交是否和已落库的那一份内容相同。
 *
 * `content_hash` 为 NULL = 0007 之前写入的行（有 key、没指纹），无法证明内容相同，
 * 按「不同」处理并返回 409。宁可让客户端显式失败一次，
 * 也不能用旧 id 冒充「新内容已保存」。
 */
function isSameSaveContent(hit: SaveHit, contentHash: string): boolean {
    return hit.content_hash !== null && hit.content_hash === contentHash;
}

/**
 * 同一个 Idempotency-Key 已经落库时怎么回答。
 *
 * 两条路径共用：顺序重试的首次查询，与并发竞态下撞唯一索引后的补偿查询。
 * 旧实现的补偿分支只处理「模板相同」，同 key 不同模板会重新抛出、被外层
 * catch 变成 500；客户端把 500 当故障重试，就永远落回这条路径。
 *
 * 模板不符 / 内容不符都是 409，且响应里不带存档 id。
 * 返回 null 表示没命中（调用方继续自己的分支）。
 */
function resolveIdempotencyHit(
    existing: SaveHit | null | undefined,
    templateId: string,
    contentHash: string,
): Response | null {
    if (!existing) return null;
    if (existing.template_id !== templateId) {
        // key 被复用到另一份存档：拒绝，避免把 A 的 id 当 B 的结果返回
        return jsonResponse(409, { error: 'Idempotency-Key reused for a different template' });
    }
    if (!isSameSaveContent(existing, contentHash)) {
        // 内容变了（或旧行没有指纹、无法证明相同）：让客户端显式失败，
        // 而不是回答 200 让界面以为新内容已经保存。
        return jsonResponse(409, { error: 'Idempotency-Key reused for different content' });
    }
    return jsonResponse(200, { success: true, id: existing.id, duplicate: true });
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
 * IP 哈希：盐来自环境变量，并按用途（save）派生。
 *
 * 与建模板（ugc）共用同一个 PRIVACY_SALT，但摘要输入带用途前缀，
 * 两处哈希不能互相验证（见 functions/_lib/privacy.ts）。
 */
async function generateUserHash(ip: string, env: Env): Promise<string> {
    if (!env || !env.PRIVACY_SALT) {
        throw new Error('FATAL: PRIVACY_SALT is not configured. refusing to save data.');
    }
    return hashIpForPurpose(ip, env.PRIVACY_SALT, 'save');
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

        // 内容指纹：同一个幂等键只对应一份内容。
        // 光有 key 只能证明「是同一次提交的重试」，证明不了「内容没改」。
        // 场景：第一次保存已落库但响应丢了 → 用户改了内容再点保存 → 客户端若复用旧 key，
        // 服务端直接把旧 id 返回，界面显示已保存而新内容从未写入（静默丢数据）。
        const contentHash = await hashSaveContent({ templateId, customTitle, items });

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
        // Referer 只留主机名：完整值带路径/查询串，和 user_hash 同行就成了可关联记录。
        // 非法/非 http(s)/带凭据的来源一律丢弃（null），不进 D1。
        const refererHost = extractRefererHost(request.headers.get('Referer'));

        // 2. 限流：放在格式校验之后、任何 D1 访问之前
        if (!takeSaveQuota(ip, Date.now())) {
            // 隐私：日志不能写明文 IP。429 与同一时间窗内 D1 里的 user_hash、device_type
            // 放在一起看，等于把刚去掉的「谁」重新引回来（IPv6 更是整段前缀）。
            // 只留限流事件 + requestId，排障时按 requestId 对账。
            const requestId = crypto.randomUUID();
            console.warn(`[Save] rate limited requestId=${requestId}`);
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
        //    命中后还要比对内容指纹：同 key 不同内容一律 409，绝不把旧 id 当成功返回。
        if (idempotencyKey) {
            const existing = await env.DB.prepare(
                'SELECT id, template_id, content_hash FROM saves WHERE idempotency_key = ?'
            )
                .bind(idempotencyKey)
                .first<SaveHit>();
            if (existing) {
                const hit = resolveIdempotencyHit(existing, templateId, contentHash);
                if (hit) return hit;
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
                'INSERT INTO saves (id, template_id, custom_title, user_hash, device_type, referer, idempotency_key, content_hash, hash_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).bind(
                saveId,
                templateId,
                customTitle ? clampText(customTitle, MAX_TITLE_LENGTH) : null,
                userHash,
                deviceType,
                refererHost,
                idempotencyKey,
                contentHash,
                SAVE_HASH_VERSION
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
                    'SELECT id, template_id, content_hash FROM saves WHERE idempotency_key = ?'
                )
                    .bind(idempotencyKey)
                    .first<SaveHit>();
                if (!existing) throw e;
                // 与顺序路径同一套判定：模板不符 / 内容不符都回 409，
                // 绝不把别人的 id 当成本次结果，也不把 409 变成 500。
                const hit = resolveIdempotencyHit(existing, templateId, contentHash);
                if (!hit) throw e;
                return hit;
            }
        }

        return jsonResponse(200, { success: true, id: saveId });

    } catch (e: any) {
        // 不回显异常原文：D1 的 message 里带表名与 SQL 片段
        return serverError('api/save', e);
    }
}
