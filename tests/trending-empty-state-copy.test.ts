// @vitest-environment node
/**
 * 热榜空态文案守卫
 *
 * 「暂无数据」什么都没说：用户不知道是坏了、是没人用、还是自己被针对。
 * 热榜的空态必须解释「为什么空」（k=3 的隐私门槛）并给出下一步（换周期/模板榜）。
 * 同时不能让文案承诺「马上就有」，也不能出现「暂无数据」这种回到原点的写法。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const SEARCH = path.join(ROOT, 'src/components/Search.vue')
const source = fs.readFileSync(SEARCH, 'utf8')

describe('热榜空态文案（Search.vue）', () => {
    it('不再使用「暂无数据」', () => {
        expect(source).not.toContain('暂无数据')
    })

    it('说清门槛：至少 3 位独立参与者，且说明是为了隐私', () => {
        expect(source).toContain('榜单正在积累数据')
        expect(source).toContain('至少 3 位独立参与者')
        expect(source).toContain('没人能从榜上看出')
    })

    it('给出下一步（周榜/总榜、模板榜），不是把用户留在空白里', () => {
        expect(source).toContain('周榜')
        expect(source).toContain('模板榜')
    })

    it('文案里没有「马上」「立刻」这类承诺（数据要等真人才会攒够）', () => {
        const copy = source.slice(source.indexOf('榜单正在积累数据'), source.indexOf('模板榜'))
        expect(copy).not.toContain('马上')
        expect(copy).not.toContain('立刻')
    })
})
