// @vitest-environment node
/**
 * 前端搜索不再直连 Bangumi（token 不进公开 bundle）
 *
 * 背景：旧实现 `src/logic/search.ts` 直接读 `VITE_BANGUMI_ACCESS_TOKEN`、
 * 浏览器直连 `api.bgm.tv`，token 会被打进 `dist/assets/*.js`（公开可下载）。
 * 现在搜索统一走 `src/services/api.ts` → `/api/search` 代理（token 只在服务端），
 * 那个直连模块已经没有任何引用，已删除。
 *
 * 这个文件守住：
 *   1. `src/` 里不再出现 Bangumi token 环境变量，也不再出现 `api.bgm.tv/v0` 直连地址
 *   2. 所有 searchType 都映射到 `/api/search` 的正确 searchMode / filter，
 *      不会有人为了某个类型又把直连逻辑加回来
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { api } from '../src/services/api'

const SRC_DIR = fileURLToPath(new URL('../src', import.meta.url))

function walk(dir: string): string[] {
    const out: string[] = []
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walk(full))
        else if (/\.(ts|tsx|vue)$/.test(entry.name)) out.push(full)
    }
    return out
}

describe('前端不直连 Bangumi', () => {
    it('src/ 里没有 token 环境变量，也没有 api.bgm.tv/v0 直连', () => {
        const offenders: string[] = []

        for (const file of walk(SRC_DIR)) {
            const text = fs.readFileSync(file, 'utf8')
            if (/VITE_BANGUMI_(ACCESS_TOKEN|USER_AGENT)/.test(text)) {
                offenders.push(`${path.relative(SRC_DIR, file)}: token env`)
            }
            if (/api\.bgm\.tv\/v0/.test(text)) {
                offenders.push(`${path.relative(SRC_DIR, file)}: direct api.bgm.tv`)
            }
        }

        expect(offenders).toEqual([])
    })
})

describe('api.searchBangumi 全部走 /api/search', () => {
    interface FetchCall {
        url: string
        body: Record<string, unknown>
    }

    let calls: FetchCall[]

    beforeEach(() => {
        calls = []
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
                calls.push({
                    url: String(input),
                    body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
                })
                return new Response(JSON.stringify({ data: [] }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
            }),
        )
    })

    afterEach(() => {
        vi.unstubAllGlobals()
    })

    const cases: Array<{
        type: string
        searchMode: 'character' | 'subject' | 'person'
        filterType: number
    }> = [
        { type: 'character', searchMode: 'character', filterType: 1 },
        { type: 'person', searchMode: 'person', filterType: 1 },
        { type: 'anime', searchMode: 'subject', filterType: 2 },
        { type: 'manga', searchMode: 'subject', filterType: 1 },
        { type: 'novel', searchMode: 'subject', filterType: 1 },
        { type: 'game', searchMode: 'subject', filterType: 4 },
        { type: 'music', searchMode: 'subject', filterType: 3 },
        { type: 'real', searchMode: 'subject', filterType: 6 },
    ]

    for (const { type, searchMode, filterType } of cases) {
        it(`${type} → searchMode=${searchMode} / type=${filterType}`, async () => {
            await api.searchBangumi('saber', type, undefined, 0)

            expect(calls).toHaveLength(1)
            expect(calls[0].url).toBe('/api/search')
            expect(calls[0].body.searchMode).toBe(searchMode)
            expect(calls[0].body.filter).toEqual({ type: [filterType] })
            expect(calls[0].body.keyword).toBe('saber')
        })
    }
})
