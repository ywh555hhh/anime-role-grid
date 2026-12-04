// @vitest-environment node
/**
 * `/api/template/create` → `/api/template/[id]` → `/api/save` 的往返
 *
 * 背景：`scripts/test-api.ts` 原本是唯一覆盖「建模板 → 读回来 → 存一份格子」这条
 * 主链路的测试，但它要另开一个 `npm run dev:full`（wrangler pages dev）才能跑，
 * 实际上没人跑得起来，等于没有覆盖。这里用最小 FakeDb（内存 Map）把同一条链路
 * 搬进 vitest：不连真库、不起服务，`npx vitest run` 就能验证。
 *
 * 这个文件守住：
 *   1. create 落库的 config 是 JSON 字符串，读回来时被解析成对象（前端直接用）
 *   2. 不存在的 id → 404，且不产生任何 D1 写入
 *   3. 刚建的模板能保存格子（槽位标签校验通过），写入 saves + save_items
 *   4. 保存到不存在的模板 → 400，且一次 batch 都没有
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestPost as createHandler } from '../functions/api/template/create'
import { onRequestGet as getTemplate } from '../functions/api/template/[id]'
import { onRequestPost as saveHandler } from '../functions/api/save'

// ---------------------------------------------------------------- 桩

interface DbCall {
    sql: string
    binds: unknown[]
}

interface TemplateRow {
    type: string
    title: string
    config: string
    created_at: number
}

/** 最小 D1：只认这几个接口用到的 SQL，多余的一律抛错（改坏 SQL 会被测试立刻发现） */
class FakeDb {
    templates = new Map<string, TemplateRow>()
    batches: DbCall[][] = []

    prepare(sql: string) {
        const db = this
        const statements = (binds: unknown[]) => {
            const call: DbCall = { sql, binds }
            return {
                ...call,
                async run() {
                    if (/INSERT INTO custom_templates/i.test(sql)) {
                        const [id, type, title, , config, createdAt] = binds
                        db.templates.set(String(id), {
                            type: String(type),
                            title: String(title),
                            config: String(config),
                            created_at: Number(createdAt),
                        })
                        return { success: true }
                    }
                    throw new Error(`unexpected run(): ${sql}`)
                },
                async first() {
                    if (/FROM custom_templates WHERE id/i.test(sql)) {
                        const row = db.templates.get(String(binds[0]))
                        return row ? { ...row } : null
                    }
                    if (/FROM saves WHERE idempotency_key/i.test(sql)) return null
                    throw new Error(`unexpected first(): ${sql}`)
                },
            }
        }
        const bound = (...binds: unknown[]) => statements(binds)
        return { bind: bound, ...statements([]) }
    }

    async batch(statements: DbCall[]): Promise<void> {
        this.batches.push(statements)
    }

    /** 所有 batch 里的 SQL，方便断言「写了什么 / 什么都没写」 */
    get batchedSql(): string[] {
        return this.batches.flat().map((s) => s.sql)
    }
}

const env = () => ({ DB: new FakeDb(), PRIVACY_SALT: 'test-salt' }) as any

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}): Request {
    return new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
    })
}

async function create(envObj: any, body: unknown, ip: string): Promise<{ status: number; json: any }> {
    const res = await createHandler({
        request: jsonRequest('https://example.com/api/template/create', body, { 'CF-Connecting-IP': ip }),
        env: envObj,
        params: {},
    } as any)
    return { status: res.status, json: await res.json() }
}

async function get(envObj: any, id: string): Promise<{ status: number; json: any }> {
    const res = await getTemplate({
        request: new Request(`https://example.com/api/template/${id}`),
        env: envObj,
        params: { id },
    } as any)
    return { status: res.status, json: await res.json() }
}

async function save(envObj: any, body: unknown, ip: string): Promise<{ status: number; json: any }> {
    const res = await saveHandler({
        request: jsonRequest('https://example.com/api/save', body, {
            'CF-Connecting-IP': ip,
            Origin: 'https://oshigrid.me',
        }),
        env: envObj,
        params: {},
    } as any)
    return { status: res.status, json: await res.json() }
}

/** 每个用例换一个 IP，避免 isolate 内存里的限流计数串味 */
let ipSeq = 0
const nextIp = () => `203.0.113.${++ipSeq % 250}`

let e: any
beforeEach(() => {
    e = env()
})

// ---------------------------------------------------------------- 用例

const TEMPLATE_BODY = {
    title: '往返测试模板',
    config: { cols: 3, items: ['A', 'B', 'C'], creator: 'Tester', templateName: 'Probe' },
}

describe('模板主链路（create → get → save）', () => {
    it('create 写入 custom_templates，返回 id', async () => {
        const { status, json } = await create(e, TEMPLATE_BODY, nextIp())
        expect(status).toBe(200)
        expect(typeof json.id).toBe('string')
        expect(e.DB.templates.get(json.id)?.title).toBe('往返测试模板')
    })

    it('get 读回来的是解析后的 config 对象（不是 JSON 字符串）', async () => {
        const created = await create(e, TEMPLATE_BODY, nextIp())
        const { status, json } = await get(e, created.json.id)
        expect(status).toBe(200)
        expect(json.title).toBe('往返测试模板')
        expect(json.config).toEqual({ cols: 3, items: ['A', 'B', 'C'], creator: 'Tester', templateName: 'Probe' })
    })

    it('get 不存在的 id → 404，且没有任何写入', async () => {
        const { status, json } = await get(e, 'nope1')
        expect(status).toBe(404)
        expect(JSON.stringify(json)).toContain('not found')
        expect(e.DB.templates.size).toBe(0)
        expect(e.DB.batches).toHaveLength(0)
    })

    it('保存到刚建的模板：槽位标签校验通过，写 saves + save_items', async () => {
        const created = await create(e, TEMPLATE_BODY, nextIp())
        const { status } = await save(
            e,
            {
                templateId: created.json.id,
                customTitle: '我的往返存档',
                items: [
                    { label: 'A', character: { name: '角色一', bangumiId: 1 } },
                    { label: 'B', character: { name: '角色二', bangumiId: 2 } },
                ],
            },
            nextIp(),
        )
        expect(status).toBe(200)
        expect(e.DB.batchedSql.some((s) => /INSERT INTO saves/i.test(s))).toBe(true)
        expect(e.DB.batchedSql.filter((s) => /INSERT INTO save_items/i.test(s))).toHaveLength(2)
    })

    it('6×6 = 36 格模板能存完整槽位数组（存档上限与建模板对齐）', async () => {
        // 回归：/api/save 曾把 items 卡在 30 条，而建模板允许 60 格、UI 能建 6×6=36 格，
        // 于是 31 格以上的模板哪怕只填一格也永远存不进云端。
        const labels = Array.from({ length: 36 }, (_, i) => `格子${i + 1}`)
        const created = await create(
            e,
            { title: '六乘六模板', config: { cols: 6, items: labels } },
            nextIp(),
        )
        expect(created.status).toBe(200)

        const items = labels.map((label, i) => ({
            label,
            character: { name: `角色${i + 1}`, bangumiId: i + 1, category: 'character', subjectType: 'anime' },
        }))
        const { status, json } = await save(e, { templateId: created.json.id, items }, nextIp())

        expect(status).toBe(200)
        expect(json.success).toBe(true)
        expect(e.DB.batchedSql.filter((s) => /INSERT INTO save_items/i.test(s))).toHaveLength(36)
    })

    it('保存到不存在的模板 → 400，一次 batch 都没有', async () => {
        const { status } = await save(
            e,
            { templateId: 'nope1', items: [{ label: 'A', character: { name: 'X' } }] },
            nextIp(),
        )
        expect(status).toBe(400)
        expect(e.DB.batches).toHaveLength(0)
    })
})
