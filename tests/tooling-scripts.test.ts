// @vitest-environment node
/**
 * `typecheck` / `lint` 脚本的守卫
 *
 * 背景：以前只能 `npm run build` 才知道类型错在哪（它还顺带跑 vite 打包，
 * 慢且输出吵），而仓库根本没有 lint 入口。现在加了两个脚本：
 *
 *   - `typecheck`: `vue-tsc -b`（只做类型检查，不打包）
 *   - `lint`: `oxlint <源码目录 + 根配置>`（零配置的 Rust linter，本地依赖）
 *
 * 这个文件守住：
 *   1. 两个脚本存在，且 `typecheck` 不偷偷夹带 `vite build`
 *   2. `lint` 的扫描范围覆盖所有手写代码目录与根配置（不只是一两个目录）
 *   3. oxlint 在 devDependencies 里、二进制可用，且**当前代码库是绿的**
 *      （脚本一加进来就是红的 = 没人会用）
 *   4. README 的本地开发步骤提到这两个命令，否则等于只有作者知道
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const at = (...p: string[]) => path.join(ROOT, ...p)
const pkg = JSON.parse(fs.readFileSync(at('package.json'), 'utf8')) as {
    scripts: Record<string, string>
    devDependencies: Record<string, string>
}

/** `lint` 必须覆盖的目录：手写代码都在这里。 */
const CODE_DIRS = ['src', 'functions', 'shared', 'workers', 'scripts', 'tests']

/** 根目录下的配置文件同样会被执行/部署，别让它们逃过检查。 */
const ROOT_CONFIGS = ['vite.config.ts', 'vitest.config.ts', 'uno.config.ts']

function oxlintBin(): string {
    const name = process.platform === 'win32' ? 'oxlint.cmd' : 'oxlint'
    return at('node_modules', '.bin', name)
}

describe('package.json 的类型检查与静态检查脚本', () => {
    it('typecheck 只做类型检查，不夹带打包', () => {
        const cmd = pkg.scripts.typecheck
        expect(cmd, '缺少 typecheck 脚本').toBeTypeOf('string')
        expect(cmd).toContain('vue-tsc')
        expect(cmd).not.toContain('vite build')
    })

    it('lint 用 oxlint 并覆盖所有手写代码与根配置', () => {
        const cmd = pkg.scripts.lint
        expect(cmd, '缺少 lint 脚本').toBeTypeOf('string')
        expect(cmd).toContain('oxlint')
        for (const dir of CODE_DIRS) expect(cmd, `lint 没扫 ${dir}`).toContain(dir)
        for (const file of ROOT_CONFIGS) expect(cmd, `lint 没扫 ${file}`).toContain(file)
        expect(pkg.devDependencies.oxlint, 'oxlint 应在 devDependencies').toBeTruthy()
    })

    it('当前代码库通过 lint（脚本不能一加进来就是红的）', () => {
        const bin = oxlintBin()
        expect(fs.existsSync(bin), '找不到 oxlint 二进制，先 npm install').toBe(true)

        const args = [...CODE_DIRS, ...ROOT_CONFIGS]
        const res = spawnSync(bin, args, {
            cwd: ROOT,
            encoding: 'utf8',
            shell: process.platform === 'win32',
        })
        expect(res.error, `无法执行 oxlint: ${res.error?.message ?? ''}`).toBeUndefined()
        // 0 = 无 error（warning 允许）；非 0 时把输出带进断言，方便定位
        expect(res.status, (res.stdout || '') + (res.stderr || '')).toBe(0)
    })

    it('README 的本地开发步骤写了这两个命令', () => {
        const readme = fs.readFileSync(at('README.md'), 'utf8')
        expect(readme).toContain('npm run typecheck')
        expect(readme).toContain('npm run lint')
    })
})
