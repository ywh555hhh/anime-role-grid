// @vitest-environment node
/**
 * `/api/save` 的幂等键（重试不双写）
 *
 * 背景：这个接口匿名可写，每次请求都 `crypto.randomUUID()` 生成新 id。
 * 网络超时 / 用户重复点击后重试，同一份存档会被写两次（saves + save_items 各两份），
 * 公开统计也被算两遍。现在客户端带 `Idempotency-Key`，服务端用唯一索引收敛：
 * 同一个 key 的第二次请求返回第一次的 id，不再写库。
 *
 * 这个文件守住：
 *   1. 同 key + 同内容两次请求 → 都 200、同 id、saves 只一行、items 只写一批
 *   2. 不带 key（旧客户端）→ 行为不变，两次就是两行
 *   3. key 格式非法 → 400，一次 D1 写入都没有
 *   4. 同 key 换模板 → 409（不能把 A 的 id 当成 B 的结果）
 *   5. 同 key 但内容变了 → 409，且不返回第一条的 id（否则界面以为改动已保存）
 *   6. 并发竞态：存在性查询漏看、batch 撞唯一索引 → 同内容返回先落库的 id、不同内容 409
 *
 * 用最小 FakeDb（内存 Map）模拟 D1，不连真库。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { onRequestPost as saveHandler } from '../functions/api/save'

// ---------------------------------------------------------------- 桩

interface DbCall {
    sql: string
    binds: unknown[]
}

interface SaveRow {
    id: string
    template_id: string
    content_hash: string | null
}

class FakeDb {
    saves: SaveRow[] = []
    batches: DbCall[][] = []
    /** 模拟竞态：这些 key 的第一次存在性查询故意返回 null，但 batch 会撞唯一索引 */
    private blindFirstLookup = new Set<string>()

    blindOnce(key: string): void {
        this.blindFirstLookup.add(key)
    }

    /** 与 saves 一一对应的 key（NULL = 旧客户端没带 key） */
    private keys: (string | null)[] = []

    prepare(sql: string) {
        const execute = (binds: unknown[]) => {
            if (/FROM custom_templates/i.test(sql)) return null
            if (/FROM saves WHERE idempotency_key/i.test(sql)) {
                const key = String(binds[0])
                const index = this.keys.indexOf(key)
                if (index === -1) return null
                if (this.blindFirstLookup.delete(key)) return null
                return { ...this.saves[index] }
            }
            throw new Error(`unexpected first(): ${sql}`)
        }

        return {
            bind: (...binds: unknown[]) => {
                const call: DbCall = { sql, binds }
                return { ...call, first: async () => execute(binds) }
            },
        }
    }

    async batch(statements: DbCall[]): Promise<void> {
        const insertSave = statements.find((s) => /INSERT INTO saves/i.test(s.sql))
        if (insertSave) {
            const [id, templateId] = insertSave.binds as [string, string]
            const key = insertSave.binds[6] as string | null
            const contentHash = insertSave.binds[7] as string | null
            if (key && this.keys.includes(key)) {
                // 整个 batch 是事务：抛错后 items 也不会写进去
                throw new Error('D1_ERROR: UNIQUE constraint failed: saves.idempotency_key: SQLITE_CONSTRAINT')
            }
            this.keys.push(key)
            this.saves.push({ id: String(id), template_id: templateId, content_hash: contentHash })
        }
        this.batches.push(statements)
    }
}

const makeEnv = (db: FakeDb) => ({ DB: db, PRIVACY_SALT: 'test-salt' })

const ctxFor = (request: Request, env: unknown) =>
    ({
        request,
        env,
        params: {},
        waitUntil: () => undefined,
        passThroughOnException: () => undefined,
        next: async () => new Response(null),
        data: {},
    }) as never

const post = (
    env: unknown,
    headers: Record<string, string> = {},
    templateId = 'classic',
    overrides: { customTitle?: string; items?: unknown[] } = {},
) => {
    const request = new Request('https://oshigrid.me/api/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', ...headers },
        body: JSON.stringify({
            templateId,
            customTitle: overrides.customTitle ?? '幂等测试',
            items: overrides.items ?? [
                { character: { name: '角色 A', image: 'https://lain.bgm.tv/pic/crt/l/a.jpg' } },
            ],
        }),
    })
    return saveHandler(ctxFor(request, makeEnv(env)))
}

const KEY = 'b7f3c1d2-4a5e-4f60-9a8b-0123456789ab'

let db: FakeDb

beforeEach(() => {
    db = new FakeDb()
})

describe('/api/save 幂等键', () => {
    it('同 key 两次请求：都 200、同 id、saves 只一行、items 只写一批', async () => {
        const first = await post(db, { 'Idempotency-Key': KEY })
        expect(first.status).toBe(200)
        const firstBody = (await first.json()) as { success: boolean; id: string }

        const second = await post(db, { 'Idempotency-Key': KEY })
        expect(second.status).toBe(200)
        const secondBody = (await second.json()) as { success: boolean; id: string; duplicate?: boolean }

        expect(secondBody.id).toBe(firstBody.id)
        expect(secondBody.duplicate).toBe(true)
        expect(db.saves).toHaveLength(1)
        // 第二批只有一次 batch（第一次的 saves + items），重试没有新增写入
        expect(db.batches).toHaveLength(1)
        expect(db.batches[0].filter((s) => /INSERT INTO save_items/i.test(s.sql))).toHaveLength(1)
    })

    it('不带 key（旧客户端）：行为不变，两次就是两行', async () => {
        const a = (await (await post(db)).json()) as { id: string }
        const b = (await (await post(db)).json()) as { id: string }
        expect(a.id).not.toBe(b.id)
        expect(db.saves).toHaveLength(2)
    })

    it('key 格式非法 → 400，且没有任何 D1 写入', async () => {
        const res = await post(db, { 'Idempotency-Key': 'short' })
        expect(res.status).toBe(400)
        expect(db.saves).toHaveLength(0)
        expect(db.batches).toHaveLength(0)
    })

    it('同 key 换模板 → 409，不把 A 的 id 当成 B 的结果', async () => {
        expect((await post(db, { 'Idempotency-Key': KEY }, 'classic')).status).toBe(200)
        const res = await post(db, { 'Idempotency-Key': KEY }, '9anime')
        expect(res.status).toBe(409)
        expect(db.saves).toHaveLength(1)
    })

    it('同 key、不同 items → 409，且不返回第一条的 id', async () => {
        const first = (await (await post(db, { 'Idempotency-Key': KEY })).json()) as { id: string }

        const res = await post(db, { 'Idempotency-Key': KEY }, 'classic', {
            items: [{ character: { name: '角色 B（改了）', image: 'https://lain.bgm.tv/pic/crt/l/b.jpg' } }],
        })
        expect(res.status).toBe(409)
        const body = (await res.json()) as Record<string, unknown>
        expect(body.id).toBeUndefined()
        expect(JSON.stringify(body)).not.toContain(first.id)
        // 新内容没有被写成第二行（由客户端换 key 后重发，而不是服务端默默丢弃）
        expect(db.saves).toHaveLength(1)
    })

    it('同 key、只改 customTitle → 409（标题也是存档内容）', async () => {
        expect((await post(db, { 'Idempotency-Key': KEY })).status).toBe(200)
        const res = await post(db, { 'Idempotency-Key': KEY }, 'classic', { customTitle: '改过的标题' })
        expect(res.status).toBe(409)
        expect(db.saves).toHaveLength(1)
    })

    it('同一内容、字段顺序不同 → 仍视为相同内容（指纹是规范化的）', async () => {
        const a = await post(db, { 'Idempotency-Key': KEY }, 'classic', {
            items: [{ character: { name: '角色 A', image: 'https://lain.bgm.tv/pic/crt/l/a.jpg' } }],
        })
        expect(a.status).toBe(200)

        // 同一份内容，但 character 内部键顺序与上一请求不同
        const b = await post(db, { 'Idempotency-Key': KEY }, 'classic', {
            items: [{ character: { image: 'https://lain.bgm.tv/pic/crt/l/a.jpg', name: '角色 A' } }],
        })
        expect(b.status).toBe(200)
        const body = (await b.json()) as { duplicate?: boolean }
        expect(body.duplicate).toBe(true)
        expect(db.saves).toHaveLength(1)
    })

    it('并发竞态：存在性查询漏看、batch 撞唯一索引 → 返回先落库的 id 而不是 500', async () => {
        const first = (await (await post(db, { 'Idempotency-Key': KEY })).json()) as { id: string }

        db.blindOnce(KEY) // 模拟另一个请求刚写入、这次查询还没看见
        const res = await post(db, { 'Idempotency-Key': KEY })
        expect(res.status).toBe(200)
        const body = (await res.json()) as { id: string; duplicate?: boolean }
        expect(body.id).toBe(first.id)
        expect(body.duplicate).toBe(true)
        expect(db.saves).toHaveLength(1)
    })

    it('并发竞态 + 内容不同 → 409，不把先落库的 id 当成这次的结果', async () => {
        await post(db, { 'Idempotency-Key': KEY })

        db.blindOnce(KEY)
        const res = await post(db, { 'Idempotency-Key': KEY }, 'classic', {
            items: [{ character: { name: '角色 B（改了）', image: 'https://lain.bgm.tv/pic/crt/l/b.jpg' } }],
        })
        expect(res.status).toBe(409)
        const body = (await res.json()) as Record<string, unknown>
        expect(body.id).toBeUndefined()
        expect(db.saves).toHaveLength(1)
    })

    it('并发竞态 + 换模板 → 409（不是 500），且只保留赢家一行', async () => {
        // 两个同 key、不同合法模板的请求都在首次查询看到空结果，后到的撞唯一索引。
        // 旧补偿分支只处理模板相同的情况，这里会 throw 成 500；客户端会把 500
        // 当故障重试，于是永远落回同一条路径。
        const first = (await (await post(db, { 'Idempotency-Key': KEY })).json()) as { id: string }

        db.blindOnce(KEY)
        const res = await post(db, { 'Idempotency-Key': KEY }, '9anime')
        expect(res.status).toBe(409)
        const body = (await res.json()) as Record<string, unknown>
        expect(body.id).toBeUndefined()
        expect(db.saves).toHaveLength(1)
        expect(db.saves[0].id).toBe(first.id)
    })
})
