// @vitest-environment node
/**
 * 死代码清理的回归守卫
 *
 * 背景：`legacy_html/`（v1 的纯 HTML/JS 版本）和 `src/components/HelloWorld.vue`
 * （create-vue 脚手架示例）在 Vue 3 重写后已经没有任何引用，但一直留在仓库里：
 * 前者带 650KB 的 simple.jpg，且 `legacy_html/html/index.html` 与线上入口同名，
 * 读代码的人容易误以为它还是线上页面；后者是脚手架残留，会让人误以为还有 HMR 示例路由。
 *
 * 这两处已删除（内容仍可从 git 历史检出）。本用例做三件事：
 *   1. 断言文件/目录确实不在了（防误 revert）
 *   2. 静态扫描所有源码与配置，断言没有任何地方再引用它们（防误加回来）
 *   3. 断言 README 里写明了删除原因（backlog 要求的「README 注明」）
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const at = (...p: string[]) => path.join(ROOT, ...p)

/** 需要扫描引用的源码目录（不含 README/docs：那里会写「已删除」的说明）。 */
const CODE_DIRS = ['src', 'functions', 'shared', 'workers', 'scripts', 'tests', 'public']

/** 根目录下会被打包/执行/部署读取的文件。 */
const ROOT_FILES = ['index.html', 'vite.config.ts', 'vitest.config.ts', 'uno.config.ts', 'package.json', 'wrangler.toml']

const EXECUTABLE = /\.(ts|tsx|js|mjs|cjs|vue|json|html|css|toml)$/

/** 本文件自己会提到这两个名字（作为断言字面量），必须跳过。 */
const SELF = fileURLToPath(import.meta.url)

function walk(dir: string, out: string[] = []): string[] {
    if (!fs.existsSync(dir)) return out
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full, out)
        else if (EXECUTABLE.test(entry.name)) out.push(full)
    }
    return out
}

const scannedFiles = [
    ...CODE_DIRS.flatMap((d) => walk(at(d))),
    ...ROOT_FILES.map((f) => at(f)),
].filter((f) => path.resolve(f) !== path.resolve(SELF))

const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')

describe('死代码已删除', () => {
    it('legacy_html/ 与 HelloWorld.vue 不再存在', () => {
        expect(fs.existsSync(at('legacy_html'))).toBe(false)
        expect(fs.existsSync(at('src', 'components', 'HelloWorld.vue'))).toBe(false)
    })

    it('扫描到足够多的文件（防止扫描路径写错导致用例空转通过）', () => {
        expect(scannedFiles.length).toBeGreaterThan(50)
        expect(scannedFiles.map(rel)).toContain('index.html')
        expect(scannedFiles.map(rel)).toContain('src/App.vue')
        expect(scannedFiles.map(rel)).toContain('src/services/api.ts')
    })

    it('源码与配置里没有任何 legacy_html 引用', () => {
        const hits = scannedFiles.filter((f) => fs.readFileSync(f, 'utf8').includes('legacy_html'))
        expect(hits.map(rel)).toEqual([])
    })

    it('源码与配置里没有任何 HelloWorld 引用（含 import 与路由）', () => {
        const hits = scannedFiles.filter((f) => /HelloWorld/.test(fs.readFileSync(f, 'utf8')))
        expect(hits.map(rel)).toEqual([])
    })

    it('README 写明了删除原因，避免后人以为是漏提交', () => {
        const readme = fs.readFileSync(at('README.md'), 'utf8')
        expect(readme).toContain('legacy_html')
        expect(readme).toContain('HelloWorld.vue')
        // 必须说明「可以从 git 历史找回」，否则等于把资料删没了
        expect(readme).toMatch(/git 历史/)
    })
})
