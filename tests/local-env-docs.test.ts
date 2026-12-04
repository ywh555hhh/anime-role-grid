// @vitest-environment node
/**
 * 本地环境变量文档与实现的一致性守卫
 *
 * 背景：本地跑起来需要两个文件，README 只说「复制 .example」，没说怎么生成、
 * 哪个文件给谁读、少了会怎样。而这类文档最容易烂：代码加了 `env.NEW_SECRET`，
 * 文档还停在旧变量名；或者 `.dev.vars.example` 里躺着一个早就没人读的键。
 *
 * 这个文件守住：
 *   1. README 给出两个文件各自的生成命令，并写明 `PRIVACY_SALT` 必填（缺失即 500）
 *   2. `functions/` 真正读的每个环境变量都在 README 与 `.dev.vars.example` 里出现
 *   3. `.dev.vars.example` 里没有代码不读的死键（防止一边加一边漏）
 *   4. `.env` 的 `VITE_*` 确实只剩探针脚本在用：前端 bundle 不再读 `import.meta.env`
 *   5. `.gitignore` 忽略真实文件，但示例文件可提交
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const at = (...p: string[]) => path.join(ROOT, ...p)
const read = (...p: string[]) => fs.readFileSync(at(...p), 'utf8')

/** 目录里指定后缀的所有文件（递归，跳过 node_modules）。 */
function walk(dir: string, match: RegExp): string[] {
    const out: string[] = []
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walk(full, match))
        else if (match.test(entry.name)) out.push(full)
    }
    return out
}

/** `KEY=VALUE` 形式的文件里的键（忽略空行与注释）。 */
function envKeys(file: string): string[] {
    return read(file)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '' && !line.startsWith('#') && line.includes('='))
        .map((line) => line.slice(0, line.indexOf('=')).trim())
}

/** `functions/` 通过 `env.X` 读到的名字。`DB` 是 wrangler 绑定，不是本地变量。 */
function serverEnvVars(): Set<string> {
    const bindings = new Set(['DB', 'ASSETS', 'KV'])
    const found = new Set<string>()
    for (const file of walk(at('functions'), /\.ts$/)) {
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/\benv\.([A-Z][A-Z0-9_]*)\b/g)) {
            if (!bindings.has(m[1])) found.add(m[1])
        }
    }
    return found
}

const README = () => read('README.md')

describe('本地环境变量文档', () => {
    it('README 给出两个文件从 .example 生成的命令', () => {
        const readme = README()
        expect(readme).toContain('cp .dev.vars.example .dev.vars')
        expect(readme).toContain('cp .env.example .env')
        // 盐要能自己生成，否则读者只会写 change-me-to-a-long-random-string
        expect(readme).toMatch(/randomBytes\(32\)/)
    })

    it('README 说明 PRIVACY_SALT 必填且缺失时拒绝写入', () => {
        const readme = README()
        expect(readme).toMatch(/PRIVACY_SALT[^\n]*必填/)
        expect(readme).toContain('500')
        // 纯 vite dev 会把 /api 代理到线上，这条不写清楚会让人以为改了本地后端
        expect(readme).toContain('dev:full')
        expect(readme).toContain('import.meta.env')
    })

    it('functions/ 实际读取的环境变量都在 README 与 .dev.vars.example 里', () => {
        const vars = [...serverEnvVars()].sort()
        // 扫描本身要有产出，否则这条用例会空转通过
        expect(vars).toContain('PRIVACY_SALT')
        expect(vars).toContain('BANGUMI_TOKEN')

        const readme = README()
        const example = envKeys('.dev.vars.example')
        for (const name of vars) {
            expect(readme, `README 缺少 ${name}`).toContain(name)
            expect(example, `.dev.vars.example 缺少 ${name}`).toContain(name)
        }
    })

    it('.dev.vars.example 里没有代码不读的死键', () => {
        const vars = serverEnvVars()
        const stale = envKeys('.dev.vars.example')
            .filter((name) => !vars.has(name))
            .sort()
        expect(stale).toEqual([])
    })

    it('.env 的 VITE_* 只服务探针脚本，前端 bundle 不读 import.meta.env', () => {
        const example = envKeys('.env.example')
        expect(example.length).toBeGreaterThan(0)
        // 环境变量名互相不重合：服务端变量不该出现在 .env，反之亦然
        expect(example.filter((name) => serverEnvVars().has(name))).toEqual([])

        const srcHits = walk(at('src'), /\.(ts|tsx|vue)$/)
            .filter((file) => fs.readFileSync(file, 'utf8').includes('import.meta.env'))
            .map((file) => path.relative(ROOT, file))
        expect(srcHits).toEqual([])

        // 不建 .env 也能构建：唯一的消费者是手工探针
        const probe = read('scripts/probe-search.ts')
        expect(probe).toContain("import 'dotenv/config'")
        for (const name of example) expect(probe).toContain(name)
    })

    it('.gitignore 忽略真实文件但保留示例', () => {
        const check = (file: string) => {
            const res = spawnSync('git', ['check-ignore', '-q', '--', file], { cwd: ROOT })
            if (res.error) return null // 没有 git（例如 tarball 解压）就跳过
            return res.status === 0
        }
        for (const file of ['.dev.vars', '.env']) {
            const ignored = check(file)
            if (ignored !== null) expect(ignored, `${file} 必须被忽略`).toBe(true)
        }
        for (const file of ['.dev.vars.example', '.env.example']) {
            const ignored = check(file)
            if (ignored !== null) expect(ignored, `${file} 必须可提交`).toBe(false)
        }
        const gitignore = read('.gitignore')
        expect(gitignore).toMatch(/^\.dev\.vars$/m)
        expect(gitignore).toMatch(/^\.env$/m)
    })
})
