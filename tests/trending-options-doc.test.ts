// @vitest-environment node
/**
 * `docs/TRENDING-OPTIONS.md` 的决策材料守卫
 *
 * 这份文档要交给产品拍板。最容易腐化的地方不是叙述，而是：
 *   - 三条方案被删成一条，或者把「不推荐 C」悄悄改掉；
 *   - 四个评估维度（恢复时间/隐私/成本/回滚）少了一个，导致拍板时信息不对称；
 *   - 结论只剩「A 比较好」而没有理由。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const DOC = path.join(ROOT, 'docs/TRENDING-OPTIONS.md')
const doc = fs.existsSync(DOC) ? fs.readFileSync(DOC, 'utf8') : ''

describe('docs/TRENDING-OPTIONS.md', () => {
    it('三个方案都在，且方案名与口径一致', () => {
        expect(doc).toContain('A. 模板热度榜')
        expect(doc).toContain('B. 稳定匿名身份')
        expect(doc).toContain('C. 降 k 到 2')
    })

    it('每个方案都覆盖四个评估维度', () => {
        for (const dimension of ['恢复时间', '隐私影响', '实现成本', '回滚难度']) {
            expect(doc, `缺少维度：${dimension}`).toContain(dimension)
        }
    })

    it('C 明确标注不推荐，并写出不可回滚的隐私损失', () => {
        expect(doc).toContain('不推荐')
        expect(doc).toContain('收不回来')
        // 不能把 k=2 说成"立刻有内容"的既定事实（未实测）
        expect(doc).toContain('今天没有实测')
    })

    it('推荐顺序与理由都有，不是一句「A 比较好」', () => {
        expect(doc).toContain('## 推荐')
        expect(doc).toContain('不需要动 k')
        expect(doc).toContain('26 天后')
    })

    it('引用实测数字与相关脚本，避免方案脱离现状', () => {
        expect(doc).toContain('48')
        expect(doc).toContain('0')
        expect(doc).toContain('diagnose-trending.mjs')
        expect(doc).toContain('trending-templates')
    })
})
