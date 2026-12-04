/**
 * 统一的服务端错误响应（Pages Functions 用，不是路由：文件名在 `_lib/` 下）。
 *
 * 客户端只拿到稳定机器码与一个 requestId：
 *   `{ "error": { "code": "internal_error", "requestId": "..." } }`
 *
 * 为什么不能回显 `e.message`：D1/SQLite 的报错里带表名、SQL 片段，
 * 运行时与依赖的报错里带内部主机名、版本与堆栈。匿名可写的接口把这些原文
 * 回给客户端，等于把 schema 与基础设施细节免费送出去，错误响应还会变成探测工具。
 *
 * requestId 是唯一的对账线索：日志也只记 requestId + 错误类型（不记 SQL/堆栈），
 * 用户报错时拿 requestId 就能在服务端日志里定位到对应事件。
 */
export function apiError(
    status: number,
    code: string,
    requestId: string = crypto.randomUUID(),
    extraHeaders: Record<string, string> = {},
): Response {
    return new Response(JSON.stringify({ error: { code, requestId } }), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...extraHeaders,
        },
    })
}

/**
 * 5xx 收口：生成 requestId、脱敏记录、返回不含任何异常原文的响应。
 * `scope` 只用于日志（如 `api/save`），不会回给客户端。
 */
export function serverError(
    scope: string,
    error: unknown,
    status = 500,
    code = 'internal_error',
): Response {
    const requestId = crypto.randomUUID()
    const name = error instanceof Error ? error.name : typeof error;
    // 日志同样脱敏：只留错误类型。需要细节时在本地临时打开，别把它带进生产日志管道。
    console.error(`[${scope}] requestId=${requestId} error=${name}`)
    return apiError(status, code, requestId)
}
