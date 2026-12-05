import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api } from '../services/api'
import { STATS_API_VERSION } from '../types'
import { STATS_SNAPSHOT_VERSION } from '../../shared/stats-publish'

// Mock the global fetch
global.fetch = vi.fn()

describe('API Service', () => {
    beforeEach(() => {
        vi.resetAllMocks()
    })

    it('searchBangumi should call the correct proxy endpoint', async () => {
        // Mock successful response
        const mockResponse = {
            data: [
                { id: 1, name: 'Naruto', images: { large: 'url' } }
            ]
        }

            ; (global.fetch as any).mockResolvedValue({
                ok: true,
                json: async () => mockResponse,
            })

        const result = await api.searchBangumi('Naruto', 'character')

        // Expect items to be returned
        expect(result).toHaveLength(1)
        expect(result[0]?.name).toBe('Naruto')

        // Verify fetch arguments (Proxy Check)
        const callArgs = (global.fetch as any).mock.calls[0];
        expect(callArgs[0]).toBe('/api/search');

        // Assert Authorization header is NOT sent from client
        const headers = callArgs[1].headers;
        expect(headers).not.toHaveProperty('Authorization');

        expect(callArgs[1]).toEqual(expect.objectContaining({
            method: 'POST',
            body: expect.stringContaining('"keyword":"Naruto"'),
        }))
    })

    it('searchBangumi should throw error on 401', async () => {
        ; (global.fetch as any).mockResolvedValue({
            ok: false,
            status: 401,
            statusText: 'Unauthorized'
        })

        await expect(api.searchBangumi('test')).rejects.toThrow('API 认证失败 (401)')
    })
})

describe('getTemplateStats 的缓存版本', () => {
    beforeEach(() => {
        vi.resetAllMocks()
    })

    it('URL 带 v 参数，且与服务端的快照版本一致（换口径就换浏览器缓存键）', async () => {
        ;(global.fetch as any).mockResolvedValue({ ok: true, json: async () => ({}) })

        await api.getTemplateStats('classic', 'all')

        const [url] = (global.fetch as any).mock.calls[0]
        expect(url).toMatch(/^\/api\/stats\/classic\?period=all&v=\d+$/)
        expect(url).toContain(`v=${STATS_API_VERSION}`)

        // 前端常量必须与服务端快照版本同号：漏改一个，浏览器就会继续命中旧响应
        expect(STATS_API_VERSION).toBe(STATS_SNAPSHOT_VERSION)
    })
})
