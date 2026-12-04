// @vitest-environment node
/**
 * 手工探针脚本的收敛守卫
 *
 * 背景：`scripts/` 里曾经躺着 7 个各测一类的手工脚本（test-all-search / test-api /
 * test-book-search / test-game-search / test-person-search / test-subject-search /
 * test-year-filter），同一段 fetch 复制了六份，改一处要改六份；其中 test-api.ts
 * 还要另开 wrangler dev 才能跑。现在收敛为：
 *   - `scripts/probe-search.ts`：唯一的 Bangumi 搜索探针（打真实 API，手工跑）
 *   - `tests/template-roundtrip.test.ts`：原来 test-api.ts 的主链路，搬进 vitest
 *
 * 这个文件守住两件事：
 *   1. 没有新的 `scripts/test-*.ts` 复活（要写测试请写 vitest）
 *   2. probe-search.ts 仍然覆盖全部 3 个端点 / 5 种 subject 类型（加过 type 别悄悄丢）
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = fileURLToPath(new URL('../scripts/', import.meta.url))
const PROBE = path.join(SCRIPTS, 'probe-search.ts')

describe('scripts/ 手工脚本收敛', () => {
    it('不再有 scripts/test-*.ts', () => {
        const leftovers = fs.readdirSync(SCRIPTS).filter((f) => /^test-.*\.(ts|mjs|js)$/.test(f))
        expect(leftovers).toEqual([])
    })

    it('probe-search.ts 存在且覆盖 3 个端点', () => {
        expect(fs.existsSync(PROBE)).toBe(true)
        const src = fs.readFileSync(PROBE, 'utf8')
        for (const endpoint of ['persons', 'characters', 'subjects']) {
            expect(src).toContain(`'${endpoint}'`)
        }
    })

    it('probe-search.ts 覆盖 5 种 subject 类型（book/anime/music/game/real）', () => {
        const src = fs.readFileSync(PROBE, 'utf8')
        for (const [name, type] of [
            ['book', 1],
            ['anime', 2],
            ['music', 3],
            ['game', 4],
            ['real', 6],
        ] as const) {
            expect(src).toContain(`${name}: ${type}`)
        }
        // 年份过滤用例（旧 test-year-filter.ts 的等价物）
        expect(src).toContain('year-filter')
    })
})
