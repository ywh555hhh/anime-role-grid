// @vitest-environment node
/**
 * 匿名写入的隐私关联面：Referer 只落域名 + IP 哈希按用途分离
 *
 * 背景（backlog `save.ts:61`）：
 *   1. `saves.referer` 存的是完整 Referer（带路径、查询串，分享链接里可能有用户标识），
 *      与同一行的 `user_hash` 一起就成了「谁、从哪个具体页面来」的可关联记录。
 *   2. `/api/save` 与 `/api/template/create` 都用 `SHA-256(ip + PRIVACY_SALT)`：
 *      同一份盐、同一个算法，两张表的哈希可以互相验证 —— 从模板作者能反查其存档。
 *
 * 这个文件守住：
 *   1. 落库的 referer 只有主机名：无路径 / 查询串 / 端口 / 凭据（验收项）
 *   2. 非 http(s)、非 URL 的自定义值、IPv6 字面量、超长主机名 → 落 NULL
 *   3. 同一个 IP + 同一个盐：save 与 ugc 两处哈希不同，且都不等于旧的 `ip + salt` 哈希
 *   4. 哈希本身是确定的（同 IP + 同用途 → 同值），换 IP 或换用途都会变
 *
 * 用最小 FakeDb（只记 SQL 与 binds），不连真库。
 */
import { describe, expect, it } from 'vitest'
import { onRequestPost as saveHandler } from '../functions/api/save'
import { onRequestPost as createHandler } from '../functions/api/template/create'
import { extractRefererHost, hashIpForPurpose } from '../functions/_lib/privacy'

// ---------------------------------------------------------------- 桩

interface DbCall {
    sql: string
    binds: unknown[]
}

interface FakeEnv {
    env: {
        DB: {
            prepare: (sql: string) => {
                bind: (...binds: unknown[]) => DbCall & {
                    first?: () => Promise<unknown>
                    run?: () => Promise<unknown>
                }
            }
            batch?: (statements: DbCall[]) => Promise<void>
        }
        PRIVACY_SALT: string
    }
    calls: DbCall[]
}

/**
 * 同时能应付两个端点的最小 D1：
 * - save 会查 `custom_templates`（内置模板不会）并用 `batch` 写入
 * - create 只用 `run` 写入
 * 所有调用都记进 `calls`，按 SQL 前缀就能取出要断言的 binds。
 */
function makeEnv(): FakeEnv {
    const calls: DbCall[] = []

    const env = {
        PRIVACY_SALT: 'test-salt',
        DB: {
            prepare(sql: string) {
                return {
                    bind(...binds: unknown[]) {
                        const call = { sql, binds }
                        return {
                            ...call,
                            async first() {
                                if (/FROM custom_templates/i.test(sql)) return null
                                if (/FROM saves WHERE idempotency_key/i.test(sql)) return null
                                throw new Error(`unexpected first(): ${sql}`)
                            },
                            async run() {
                                calls.push(call)
                                return { success: true }
                            },
                        }
                    },
                }
            },
            async batch(statements: DbCall[]) {
                calls.push(...statements)
            },
        },
    }

    return { env, calls }
}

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

/** 不同用例用不同 IP，避免撞上 handler 模块级的每小时限流 */
let ipSeed = 0
const nextIp = () => `198.51.100.${++ipSeed}`

function postSave(
    fake: FakeEnv,
    options: { ip?: string; referer?: string | null } = {},
): Promise<Response> {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': options.ip ?? nextIp(),
    }
    if (options.referer !== undefined && options.referer !== null) {
        headers.Referer = options.referer
    }

    const request = new Request('https://oshigrid.me/api/save', {
        method: 'POST',
        headers,
        body: JSON.stringify({
            templateId: 'classic',
            items: [{ character: { name: '角色 A', image: 'https://lain.bgm.tv/pic/crt/l/a.jpg' } }],
        }),
    })
    return saveHandler(ctxFor(request, fake.env))
}

function postCreate(fake: FakeEnv, ip: string): Promise<Response> {
    const request = new Request('https://oshigrid.me/api/template/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({
            title: '隐私测试模板',
            type: 'grid',
            config: { cols: 2, items: ['甲', '乙'] },
        }),
    })
    return createHandler(ctxFor(request, fake.env))
}

const saveInsert = (fake: FakeEnv): DbCall => {
    const insert = fake.calls.find((call) => /INSERT INTO saves/i.test(call.sql))
    if (!insert) throw new Error('没有写入 saves')
    return insert
}

const templateInsert = (fake: FakeEnv): DbCall => {
    const insert = fake.calls.find((call) => /INSERT INTO custom_templates/i.test(call.sql))
    if (!insert) throw new Error('没有写入 custom_templates')
    return insert
}

/** 旧实现的哈希：SHA-256(ip + salt)。用来证明新值不能再和旧数据/另一张表对齐 */
async function legacyHash(ip: string, salt: string): Promise<string> {
    const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(ip + salt),
    )
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

// ---------------------------------------------------------------- 验收项

describe('Referer 只落域名', () => {
    it('完整 URL → 只存主机名，路径/查询串/片段全部丢弃', async () => {
        const fake = makeEnv()
        const res = await postSave(fake, {
            referer: 'https://oshigrid.me/share/abc?from=qq&uid=123#top',
        })

        expect(res.status).toBe(200)
        const referer = saveInsert(fake).binds[5]
        expect(referer).toBe('oshigrid.me')
        expect(String(referer)).not.toContain('/')
        expect(String(referer)).not.toContain('?')
        expect(String(referer)).not.toContain('#')
        expect(String(referer)).not.toContain('uid')
    })

    it('大小写、端口、尾点都归一化掉', async () => {
        const fake = makeEnv()
        await postSave(fake, { referer: 'https://WWW.Bilibili.com.:8443/video/BV1?spm=1' })

        expect(saveInsert(fake).binds[5]).toBe('www.bilibili.com')
    })

    it('带凭据的 URL → 整条来源丢弃（NULL），不落用户名密码', async () => {
        const fake = makeEnv()
        const res = await postSave(fake, {
            referer: 'https://alice:secret@oshigrid.me/path',
        })

        expect(res.status).toBe(200)
        expect(saveInsert(fake).binds[5]).toBeNull()
    })

    it('非 http(s) / 非 URL 的自定义值 → NULL', async () => {
        for (const referer of [
            'qrcode',
            'javascript:alert(document.cookie)',
            'data:text/html,<script>x</script>',
            'file:///etc/passwd',
        ]) {
            const fake = makeEnv()
            const res = await postSave(fake, { referer })
            expect(res.status).toBe(200)
            expect(saveInsert(fake).binds[5]).toBeNull()
        }
    })

    it('没有 Referer 头 → NULL', async () => {
        const fake = makeEnv()
        await postSave(fake)
        expect(saveInsert(fake).binds[5]).toBeNull()
    })
})

describe('extractRefererHost 边界', () => {
    it('IPv6 字面量与超长主机名被拒', () => {
        expect(extractRefererHost('https://[2001:db8::1]/x')).toBeNull()
        expect(extractRefererHost(`https://${'a'.repeat(120)}.com/x`)).toBeNull()
    })

    it('空值与非字符串形态安全返回 null', () => {
        expect(extractRefererHost(null)).toBeNull()
        expect(extractRefererHost(undefined)).toBeNull()
        expect(extractRefererHost('')).toBeNull()
        expect(extractRefererHost('   ')).toBeNull()
    })

    it('http 同样接受（来源未必是 https）', () => {
        expect(extractRefererHost('http://tieba.baidu.com/p/123')).toBe('tieba.baidu.com')
    })
})

describe('IP 哈希按用途分离', () => {
    it('同一 IP + 同一盐：save 与 ugc 的哈希不同，且都不等于旧的 ip+salt 哈希', async () => {
        const ip = nextIp()
        const saveEnv = makeEnv()
        const createEnv = makeEnv()

        expect((await postSave(saveEnv, { ip })).status).toBe(200)
        expect((await postCreate(createEnv, ip)).status).toBe(200)

        const userHash = saveInsert(saveEnv).binds[3]
        const authorHash = templateInsert(createEnv).binds[3]

        expect(userHash).toMatch(/^[0-9a-f]{64}$/)
        expect(authorHash).toMatch(/^[0-9a-f]{64}$/)
        expect(userHash).not.toBe(authorHash)
        expect(userHash).not.toBe(await legacyHash(ip, 'test-salt'))
        expect(authorHash).not.toBe(await legacyHash(ip, 'test-salt'))
    })

    it('哈希是确定的：同 IP + 同用途 → 同值；换 IP 或换用途都会变', async () => {
        const ip = nextIp()
        const salt = 'test-salt'

        const a = await hashIpForPurpose(ip, salt, 'save')
        const b = await hashIpForPurpose(ip, salt, 'save')
        const otherIp = await hashIpForPurpose(nextIp(), salt, 'save')
        const ugc = await hashIpForPurpose(ip, salt, 'ugc')

        expect(a).toBe(b)
        expect(a).not.toBe(otherIp)
        expect(a).not.toBe(ugc)
    })

    it('没有盐就不产生哈希（拒绝写入而不是退化成无盐指纹）', async () => {
        await expect(hashIpForPurpose('203.0.113.9', '', 'save')).rejects.toThrow(
            /PRIVACY_SALT/,
        )
    })
})
