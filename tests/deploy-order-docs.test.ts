// @vitest-environment node
/**
 * `docs/DEPLOY-ORDER.md` 的存在性 / 关键结论守卫
 *
 * 为什么值得写测试：这份文档就是今天这批改动的**上线前提**。两个快照版本号的
 * 部署方向相反（统计 Pages 先、热榜 Worker 先），弄反分别会导致「1~2 票候选
 * 重新泄露」和「榜变空」。文档被删掉、或者有人把方向写反，代码测试全绿也发现
 * 不了 —— 所以在这里钉住那几句结论。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const DOC = path.join(ROOT, 'docs/DEPLOY-ORDER.md')
const README = path.join(ROOT, 'README.md')

const doc = fs.existsSync(DOC) ? fs.readFileSync(DOC, 'utf8') : ''
const readme = fs.readFileSync(README, 'utf8')

describe('上线顺序文档', () => {
    it('存在，且被 README 链接', () => {
        expect(fs.existsSync(DOC), 'docs/DEPLOY-ORDER.md 不见了（上线前提）').toBe(true)
        expect(doc.length).toBeGreaterThan(1000)
        expect(readme).toContain('docs/DEPLOY-ORDER.md')
    })

    it('复核指引存在、被 README 链接，且指向三处必验代码与两条上线顺序', () => {
        const guide = path.join(ROOT, 'docs/REVIEW-GUIDE.md')
        expect(fs.existsSync(guide), 'docs/REVIEW-GUIDE.md 不见了（30 分钟复核入口）').toBe(true)
        const text = fs.readFileSync(guide, 'utf8')
        expect(readme).toContain('docs/REVIEW-GUIDE.md')
        expect(text).toContain('buildTemplateStatsSql')
        expect(text).toContain('STATS_SNAPSHOT_UPSERT_SQL')
        expect(text).toContain('STATS_API_VERSION')
        // 两条方向相反的部署顺序必须在复核指引里再出现一次
        expect(text).toContain('Pages 先')
        expect(text).toContain('Worker 先')
    })

    it('两个方向都写清楚，且方向不能反', () => {
        // 统计：Pages 先、Worker 后
        expect(doc).toMatch(/统计[^\n]*Pages[^\n]*先/i)
        expect(doc).toMatch(/21?\.1|1\.1/)
        // 热榜：Worker 先、读端后
        expect(doc).toMatch(/热榜[^\n]*Worker[^\n]*先/i)
        // 弄反的后果必须写出来（旧读端不认识 v4 → 用模板级逻辑重算并覆盖回 v3）
        expect(doc).toContain('v4')
        expect(doc).toContain('v3')
        expect(doc).toMatch(/模板级/)
    })

    it('4.5.8 写明写入时序已修（A + 采样后移），且三条修法都在', () => {
        expect(doc).toContain('已修（A + 采样后移）')
        expect(doc).toContain('开始时刻 ≠ 聚合读取时刻')
        expect(doc).toContain('不再写抑制快照')
        expect(doc).toContain('readAt')
        expect(doc).toContain('json_type')
        // 修法 B 暂缓的理由必须写明（不是忘了）
        expect(doc).toContain('修法 B（数据版本令牌）暂不做')
    })

    it('产品结论三选项 + 建议都在（Wayne 要拍的那条）', () => {
        expect(doc).toContain('几乎看不到统计')
        expect(doc).toContain('0.2%')
        expect(doc).toContain('降 k 到 2')
        expect(doc).toContain('稳定匿名身份')
        expect(doc).toContain('建议')
    })

    it('顶部有「上线前必须由人确认的 4 条」，且四条都在', () => {
        const top = doc.slice(0, doc.indexOf('## 0. 这次变了什么'))
        expect(top).toContain('上线前必须由人确认的 4 条')
        expect(top).toContain('存量模板统计全部 suppressed')
        expect(top).toContain('yes/no 预言机')
        expect(top).toContain('17.7%')
        expect(top).toContain('禁止单独回滚 Worker')
        // 必须是可勾的确认项，不是叙述
        expect((top.match(/- \[ \]/g) ?? []).length).toBe(4)
    })

    it('记录「抗差分推断：不做」的拍板与理由（防止半年后有人按「顺手加强」翻案）', () => {
        expect(doc).toContain('抗差分推断')
        expect(doc).toContain('推不出投票者与具体选择的对应关系')
        expect(readme).toContain('推不出投票者与具体选择的对应关系')
    })

    it('冒烟检查覆盖 `其他` 桶的形状（other 标记与合计 >= k）', () => {
        expect(doc).toContain('other: true')
        expect(doc).toContain('CANDIDATE-BUCKET-RISK.md')
    })

    it('「已知边界」节回答了四个问题（绕过路径 / 桶会不会永远不出来 / rows_read / 结论）', () => {
        expect(doc).toContain('已知边界')
        expect(doc).toContain('独立 IP') // ① user_hash 用的是 IP
        expect(doc).toContain('成员猜测') // 残余：已知目标 + 2 IP 的 yes/no 预言机
        expect(doc).toContain('哈希') // merged_users 与 0008 的关系
        expect(doc).toContain('34.2%') // rows_read 上界（含临时表）
        // 单模板物化峰值：必须有实测数，不能只写「应该安全」
        expect(doc).toContain('235,777')
        // 热榜只看当前哈希版本 → 上线后长期偏空，必须写进文档免得被当故障回滚
        expect(doc).toContain('hash_version = 2')
        expect(doc).toContain('per_cand_user')
    })

    it('包含上线当天要盯的指标、回滚步骤与检查清单', () => {
        expect(doc).toContain('rows_read')
        expect(doc).toMatch(/回滚/)
        expect(doc).toMatch(/\[ \]/) // 可勾选清单
        expect(doc).toContain('STATS_SNAPSHOT_VERSION')
        expect(doc).toContain('TRENDING_SNAPSHOT_VERSION')
    })
})
