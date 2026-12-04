/**
 * 请求体读取公共件（Pages Functions 用，不是路由：文件名在 `_lib/` 下）。
 *
 * 匿名可写的接口不能直接 `await request.json()`：那样请求体有多大就解析多大，
 * 内存与 CPU 都由客户端决定。这里在字节上限内读取，超限立即停止并取消流。
 *
 * 只信 `Content-Length` 不够：它可以缺失，也可以撒谎（分块传输）。
 * 所以先按声明长度快速拒绝，再边读边计数，任何一步超限都立刻停。
 */
export type BodyReadResult =
    | { ok: true; text: string }
    | { ok: false; reason: 'too-large' | 'unreadable' };

export async function readBodyWithLimit(
    request: Request,
    maxBytes: number,
): Promise<BodyReadResult> {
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
