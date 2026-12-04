// @vitest-environment node
/**
 * `scripts/probe-search.ts` 的分页参数回归
 *
 * 背景（backlog `scripts/probe-search.ts:99`）：探针把 `limit` 放进 POST body，
 * 但 Bangumi v0 的搜索只认 URL 查询参数（代理 `functions/api/search.ts:308`
 * 也是这么写的）。于是 `--limit 5` 只是把打印条数写成 5，上游仍按默认页长返回，
 * 探针结果与代理行为对不上。
 *
 * 这个文件守住：
 *   1. `limit` 只出现在 URL 查询参数里，body 不含它（三个端点都覆盖）
 *   2. fetch 桩下实跑 `main(['--limit','5'])`，真正发出的请求带 `limit=5`
 *   3. 非法 `--limit`（0 / 越界 / 非整数 / 缺值）在发请求之前退出 1
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CASES, buildSearchRequest, main, parseLimit } from '../scripts/probe-search'

afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

describe('probe-search 的 --limit', () => {
    it('只接受 1~20 的整数（与 /api/search 的 MAX_LIMIT 对齐）', () => {
        expect(parseLimit('5')).toEqual({ ok: true, value: 5 })
        expect(parseLimit('1')).toEqual({ ok: true, value: 1 })
        expect(parseLimit('20')).toEqual({ ok: true, value: 20 })

        for (const bad of [undefined, '', '  ', '0', '21', 'abc', '2.5', '-1', '1e2']) {
            expect(parseLimit(bad).ok).toBe(false)
        }
    })

    it('三个端点的请求都把 limit 放 URL、不放 body', () => {
        const endpoints = new Set<string>()
        for (const c of CASES) {
            endpoints.add(c.endpoint)

            const { url, init } = buildSearchRequest(c, 5)
            const parsed = new URL(url)
            expect(parsed.origin + parsed.pathname).toBe(
                `https://api.bgm.tv/v0/search/${c.endpoint}`,
            )
            expect(parsed.searchParams.get('limit')).toBe('5')

            const body = JSON.parse(String(init.body)) as Record<string, unknown>
            expect(body).not.toHaveProperty('limit')
            expect(body.keyword).toBe(c.keyword)
            if (c.endpoint === 'subjects') {
                expect(body.filter).toEqual({ type: [c.subjectType] })
            }
        }
        expect([...endpoints].sort()).toEqual(['characters', 'persons', 'subjects'])
    })

    it('fetch 桩：--limit 5 实跑一个用例，发出的 URL 带 limit=5、body 不含 limit', async () => {
        const calls: Array<{ url: string; body: Record<string, unknown> }> = []
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                calls.push({
                    url: String(input),
                    body: JSON.parse(String(init?.body)) as Record<string, unknown>,
                })
                return new Response(
                    JSON.stringify({ data: [{ id: 1, name: '花泽香菜' }] }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } },
                )
            }),
        )
        vi.spyOn(console, 'log').mockImplementation(() => {})
        vi.spyOn(console, 'error').mockImplementation(() => {})

        const code = await main(['--case', 'person-voice-actor', '--limit', '5'])

        expect(code).toBe(0)
        expect(calls).toHaveLength(1)
        expect(new URL(calls[0].url).searchParams.get('limit')).toBe('5')
        expect(calls[0].body).not.toHaveProperty('limit')
    })

    it('非法 --limit 在发请求之前退出 1，一个 fetch 都不发', async () => {
        const fetchMock = vi.fn()
        vi.stubGlobal('fetch', fetchMock)
        vi.spyOn(console, 'error').mockImplementation(() => {})

        for (const bad of ['0', '21', 'abc', '2.5', '']) {
            expect(await main(['--limit', bad])).toBe(1)
        }

        expect(fetchMock).not.toHaveBeenCalled()
    })
})
