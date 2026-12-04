interface Env {
    DB: D1Database;
    /** 隐私盐：与 functions/api/save.ts 共用，绝不能在代码里硬编码 */
    PRIVACY_SALT?: string;
}

interface CreateTemplateRequest {
    title: string;
    type?: 'grid' | 'bingo' | 'tier';
    config: {
        cols: number;
        items: string[];
    };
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
        const body = await request.json() as CreateTemplateRequest;

        if (!body.title || !body.config || !Array.isArray(body.config.items)) {
            return new Response(JSON.stringify({ error: 'Invalid payload' }), { status: 400 });
        }

        const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
        // 与 save.ts 同源：盐只能来自环境变量，缺失就拒绝写入（硬编码盐等于把 IPv4 哈希变成可穷举）
        const SALT = env.PRIVACY_SALT;
        if (!SALT) {
            return new Response(JSON.stringify({ error: 'PRIVACY_SALT is not configured' }), { status: 500 });
        }
        const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip + SALT));
        const authorHash = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

        let id = generateShortId();
        let retries = 3;
        while (retries > 0) {
            try {
                await env.DB.prepare(
                    'INSERT INTO custom_templates (id, type, title, author_ip_hash, config, created_at) VALUES (?, ?, ?, ?, ?, ?)'
                ).bind(
                    id,
                    body.type || 'grid',
                    body.title,
                    authorHash,
                    JSON.stringify(body.config),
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
            return new Response(JSON.stringify({ error: 'Failed to generate ID' }), { status: 500 });
        }

        return new Response(JSON.stringify({ success: true, id }), {
            headers: { 'Content-Type': 'application/json' }
        });

    } catch (e: any) {
        // 不把内部错误原文回给客户端（会泄露表名/SQL/依赖版本）
        console.error('[api/template/create]', e);
        return new Response(JSON.stringify({ error: 'Internal error' }), { status: 500 });
    }
}
