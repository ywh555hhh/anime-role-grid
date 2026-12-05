import type { SaveGridPayload, CustomTemplate } from '~/types/grid'
import { STATS_API_VERSION, type BgmSearchResultItem } from '~/types'

/**
 * Service Layer: Centralizes all network communication.
 * Components should NEVER call fetch() directly.
 */
export const api = {
    // --- Grid Operations ---

    /**
     * @param idempotencyKey 同一份存档重试时原样重发，服务端据此去重（不双写）；
     *                       没有它就退化成旧行为（每次新 id）。
     */
    async saveGrid(
        payload: SaveGridPayload,
        idempotencyKey?: string,
    ): Promise<{ success: boolean; id?: string; duplicate?: boolean }> {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
        const res = await fetch('/api/save', {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
        })
        if (!res.ok) {
            throw new Error(`Save failed: ${res.statusText}`)
        }
        return res.json()
    },

    // --- Template Operations ---

    async createTemplate(data: { title: string; config: any }): Promise<{ success: boolean; id: string }> {
        const res = await fetch('/api/template/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
        })
        if (!res.ok) throw new Error('Create template failed')
        return res.json()
    },

    async getTemplate(id: string): Promise<CustomTemplate> {
        const res = await fetch(`/api/template/${id}`)
        // if (!res.ok) throw new Error('Template not found')
        // 暂时隐藏旧模板错误提示，直接跳转首页
        if (!res.ok) {
            window.location.href = '/'
            return Promise.reject()
        }
        return res.json()
    },

    // --- External / Search ---

    async searchBangumi(keyword: string, type: string = 'character', year?: string, offset: number = 0): Promise<BgmSearchResultItem[]> {
        // 1. Prepare Auth (Moved to Server)

        // 2. Determine Mode & API Path Strategy
        const isPerson = type === 'person'
        const isCharacter = type === 'character'

        let searchMode = 'subject'
        if (isCharacter) searchMode = 'character'
        if (isPerson) searchMode = 'person'

        // 3. Construct Payload
        // Filter Type IDs: 1=Book, 2=Anime, 3=Music, 4=Game, 6=Real
        let filterType: number[] = [1]
        switch (type) {
            case 'character': filterType = [1]; break;
            case 'person': filterType = [1]; break;
            case 'anime': filterType = [2]; break;
            case 'manga': filterType = [1]; break;
            case 'novel': filterType = [1]; break; // Book
            case 'game': filterType = [4]; break;
            case 'music': filterType = [3]; break;
            case 'real': filterType = [6]; break;
        }

        // 4. Send Request via Proxy
        // ALWAYS use /api/search, never direct URL
        const res = await fetch('/api/search', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                keyword,
                filter: { type: filterType },
                offset,
                limit: 20,
                searchMode
            })
        })

        if (!res.ok) {
            if (res.status === 401) throw new Error('API 认证失败 (401)')
            throw new Error(`API 请求失败: ${res.status}`)
        }

        const result = await res.json()
        let items = (result.data || []) as any[]

        // 5. Client-side Post-Filtering (Legacy Logic Ported)
        if (!isCharacter && !isPerson) {
            items = items.filter(item => {
                // Year Filter
                if (year) {
                    if (!item.date || !item.date.startsWith(year)) return false
                }
                // Platform Filter (Manga vs Novel)
                if (type === 'manga') return item.platform === '漫画'
                if (type === 'novel') return item.platform === '小说'

                return true
            })
        }

        return items
    },

    async getTrending(period: string = '24h'): Promise<any[]> {
        const res = await fetch(`/api/trending?period=${period}`)
        if (!res.ok) throw new Error('Fetch trending failed')
        const data = await res.json()
        return data.results || []
    },

    async getTrendingTemplates(): Promise<{ id: string, count: number }[]> {
        try {
            const res = await fetch('/api/trending-templates')
            if (!res.ok) return []
            const data = await res.json()
            return data.results || []
        } catch (e) {
            console.warn('Failed to fetch trending templates', e)
            return []
        }
    },

    async getTemplateStats(templateId: string, period: '24h' | 'week' | 'all' = 'all') {
        // `v` 只用于浏览器缓存键：发布口径变了就换 URL，避免用户在 300 秒内继续
        // 用旧响应（见 src/types.ts 的 STATS_API_VERSION）。服务端忽略这个参数。
        const url = `/api/stats/${templateId}?period=${period}&v=${STATS_API_VERSION}`
        const res = await fetch(url)
        if (!res.ok) throw new Error(`Failed to load stats: ${res.status} ${res.statusText}`)
        return res.json()
    }
}
