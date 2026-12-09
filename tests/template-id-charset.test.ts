import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TEMPLATES } from '../src/logic/templates'

/**
 * `templateId` 的字符集必须能容纳**所有真实模板 id**。
 *
 * 事故（2026-12-09 上线后 20 分钟内发现）：
 *   `oshi-2026` 是第一个带 `-` 的内置模板 id，而 `/api/save` 与 `/api/stats/:id`
 *   的 `TEMPLATE_ID_PATTERN` 只允许 `[A-Za-z0-9_]`。于是新模板：
 *     - 存档/分享 → 400 `Invalid payload`（用户看到「保存失败」）
 *     - 统计     → 400 `Invalid template ID`
 *   两条都是 400，不是 500，监控里看着像"用户参数错"，实际是服务端字符集漏了一个字符。
 *
 * 这条守卫不去重写正则，而是**从源码里取出正则**，再拿真实模板表逐个试 ——
 * 以后再加带 `-`（或别的符号）的模板 id，这里立刻红。
 */

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n')

/** 从源码里取出 `const TEMPLATE_ID_PATTERN = /.../` 的正则字面量 */
function patternOf(file: string): RegExp {
    const src = read(file)
    const m = src.match(/const TEMPLATE_ID_PATTERN = \/(.+?)\/([a-z]*)/)
    if (!m) throw new Error(`${file} 里找不到 TEMPLATE_ID_PATTERN`)
    return new RegExp(m[1]!, m[2]!)
}

const SAVE = 'functions/api/save.ts'
const STATS = 'functions/api/stats/[templateId].ts'

describe('templateId 字符集（服务端校验）', () => {
    for (const file of [SAVE, STATS]) {
        it(`${file} 的正则接受模板表里每一个 id`, () => {
            const re = patternOf(file)
            const rejected = TEMPLATES.map((t) => t.id).filter((id) => !re.test(id))
            expect(rejected, '这些真实模板 id 会被接口 400 拒掉').toEqual([])
        })

        it(`${file} 的正则接受 oshi-2026（带连字符）`, () => {
            expect(patternOf(file).test('oshi-2026')).toBe(true)
        })

        it(`${file} 仍然挡掉会污染缓存键 / 路径的字符`, () => {
            const re = patternOf(file)
            for (const bad of ['../x', 'a/b', 'a?b', 'a b', 'a#b', '', 'x'.repeat(65)]) {
                expect(re.test(bad), `不该放行：${JSON.stringify(bad)}`).toBe(false)
            }
        })
    }

    it('两处校验用的是同一份字符集（少改一处就是这种事故）', () => {
        expect(patternOf(SAVE).source).toBe(patternOf(STATS).source)
    })
})
