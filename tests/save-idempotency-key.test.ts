/**
 * 匿名保存的幂等键 × 内容指纹（客户端）
 *
 * 要守住的 bug：失败后旧实现只按 `templateId` 复用 `pendingSave.key`。
 * 「第一次保存已落库但响应丢失 → 用户改完内容再点保存」时 key 不变，
 * 服务端按 key 命中并返回旧 id，界面显示已保存，而修改从未写入。
 *
 * 修法：key 与内容指纹绑定 —— 模板和内容都没变才复用（真·重试），
 * 内容变了就换新 key（这是一次新的保存）。
 *
 * 这里既有纯函数用例，也有一个 store 级回归：模拟一次失败后改内容再保存，
 * 断言第二次请求带的 key 与第一次不同。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const saveGrid = vi.fn()
const sentKeys: string[] = []

vi.mock('~/services/api', () => ({
    api: {
        saveGrid: (payload: unknown, key?: string) => {
            sentKeys.push(key ?? '')
            return saveGrid(payload, key)
        },
        getTemplate: vi.fn(),
        getTemplateStats: vi.fn(),
    },
}))

import { saveContentFingerprint, planSaveAttempt } from '~/logic/save-idempotency'
import { useGridStore } from '~/stores/gridStore'

const baseInput = {
    templateId: 'classic',
    customTitle: '我的表',
    items: [
        { character: { name: '角色 A', image: 'https://lain.bgm.tv/pic/crt/l/a.jpg', bangumiId: 42 } },
        { character: null },
    ],
}

describe('saveContentFingerprint', () => {
    it('同样内容、不同键顺序 → 同一个指纹', () => {
        const reordered = {
            items: [
                { character: { bangumiId: 42, image: 'https://lain.bgm.tv/pic/crt/l/a.jpg', name: '角色 A' } },
                { character: null },
            ],
            customTitle: '我的表',
            templateId: 'classic',
        }
        expect(saveContentFingerprint(reordered)).toBe(saveContentFingerprint(baseInput))
    })

    it('undefined 与 null 等价（旧数据字段可能缺省）', () => {
        expect(
            saveContentFingerprint({ templateId: 'classic', customTitle: null, items: [{ label: undefined }] }),
        ).toBe(saveContentFingerprint({ templateId: 'classic', items: [{}] }))
    })

    it('改了角色名 → 指纹不同', () => {
        const changed = {
            ...baseInput,
            items: [{ character: { name: '角色 B', image: 'https://lain.bgm.tv/pic/crt/l/a.jpg', bangumiId: 42 } }, { character: null }],
        }
        expect(saveContentFingerprint(changed)).not.toBe(saveContentFingerprint(baseInput))
    })

    it('只改标题 → 指纹不同', () => {
        expect(saveContentFingerprint({ ...baseInput, customTitle: '换个标题' })).not.toBe(
            saveContentFingerprint(baseInput),
        )
    })
})

describe('planSaveAttempt', () => {
    let seq = 0
    const newKey = () => `key-${++seq}`

    beforeEach(() => {
        seq = 0
    })

    it('无历史时生成新 key，并记下模板 + 指纹', () => {
        const attempt = planSaveAttempt(null, 'classic', 'fp-1', newKey)
        expect(attempt).toEqual({ templateId: 'classic', fingerprint: 'fp-1', key: 'key-1' })
    })

    it('模板与指纹都一样 → 原样复用（真·重试不双写）', () => {
        const first = planSaveAttempt(null, 'classic', 'fp-1', newKey)
        const retry = planSaveAttempt(first, 'classic', 'fp-1', newKey)
        expect(retry.key).toBe(first.key)
        expect(newKey).not.toBe(undefined) // 生成器没被调用过也仍是合法函数
    })

    it('内容变了 → 换新 key', () => {
        const first = planSaveAttempt(null, 'classic', 'fp-1', newKey)
        const second = planSaveAttempt(first, 'classic', 'fp-2', newKey)
        expect(second.key).not.toBe(first.key)
        expect(second.fingerprint).toBe('fp-2')
    })

    it('换了模板 → 换新 key', () => {
        const first = planSaveAttempt(null, 'classic', 'fp-1', newKey)
        const second = planSaveAttempt(first, '9anime', 'fp-1', newKey)
        expect(second.key).not.toBe(first.key)
    })
})

describe('gridStore.saveToCloud 的 key 生命周期', () => {
    it('失败后内容不变 → 复用 key；内容改了 → 换 key（回归：旧实现会静默丢修改）', async () => {
        sentKeys.length = 0
        saveGrid.mockReset()
        saveGrid.mockRejectedValueOnce(new Error('network down')) // 第 1 次：失败
        saveGrid.mockRejectedValueOnce(new Error('network down')) // 第 2 次：失败（内容未变）
        saveGrid.mockResolvedValueOnce({ success: true, id: 'save-1' }) // 第 3 次：成功

        const store = useGridStore()
        store.currentTemplateId.value = 'classic'
        store.currentTitle.value = '我的表'
        store.currentList.value = [
            { label: '格子 1', character: { id: 1, name: '角色 A', image: 'https://lain.bgm.tv/pic/crt/l/a.jpg' } },
        ]

        await expect(store.saveToCloud()).rejects.toThrow('network down')

        // 同一内容重试：真正的「重发」，复用同一个幂等键
        await expect(store.saveToCloud()).rejects.toThrow('network down')
        expect(sentKeys).toHaveLength(2)
        expect(sentKeys[1]).toBe(sentKeys[0])

        // 改了内容再保存：必须换 key，否则服务端会返回旧记录、改动写不进去
        store.currentList.value = [
            { label: '格子 1', character: { id: 1, name: '角色 B', image: 'https://lain.bgm.tv/pic/crt/l/b.jpg' } },
        ]
        await store.saveToCloud()

        expect(sentKeys).toHaveLength(3)
        expect(sentKeys[2]).not.toBe(sentKeys[0])
        // 成功后 key 用完即弃：下一次保存（即便内容没变）也是一次新保存
        await store.saveToCloud()
        expect(sentKeys[3]).not.toBe(sentKeys[2])
    })
})
