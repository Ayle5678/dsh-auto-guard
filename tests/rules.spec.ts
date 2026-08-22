import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isStateChangingCommand, splitShellCommand } from '../src/command.ts'
import { classifyCommand, loadRules, matchPattern, provisionDefaultRulesFile, provisionRulesFile, readDefaults } from '../src/rules.ts'
import type { RulesFile } from '../src/types.ts'

function fixture(): RulesFile {
  return readDefaults()
}

describe('rules: matching', () => {
  it('matches exact patterns only when no wildcard is present', () => {
    expect(matchPattern('pwd', 'pwd')).toBe(true)
    expect(matchPattern('pwd -L', 'pwd')).toBe(false)
    expect(matchPattern('git status', 'git status')).toBe(true)
  })

  it('matches glob-style wildcards', () => {
    expect(matchPattern('git add src/index.ts', 'git add *')).toBe(true)
    expect(matchPattern('rm -rf src', 'rm -rf *')).toBe(true)
  })

  it('normalizes whitespace before matching', () => {
    expect(matchPattern('  git   status  ', 'git status')).toBe(true)
  })

  it('matches case-insensitively', () => {
    expect(matchPattern('GIT STATUS', 'git status')).toBe(true)
    expect(matchPattern('Remove-Item -Recurse -Force .\\dir', 'remove-item *recurse*')).toBe(true)
    expect(matchPattern('Invoke-Expression "x"', 'invoke-expression*')).toBe(true)
  })
})

describe('rules: classification', () => {
  const rules = fixture()

  it('classifies static allow commands', () => {
    expect(classifyCommand('ls', rules).category).toBe('static-allow')
    expect(classifyCommand('pwd', rules).category).toBe('static-allow')
    expect(classifyCommand('git status', rules).category).toBe('static-allow')
    expect(classifyCommand('git diff', rules).category).toBe('static-allow')
    expect(classifyCommand('git status --short', rules).category).toBe('static-allow')
    expect(classifyCommand('git diff --stat', rules).category).toBe('static-allow')
    expect(classifyCommand('git -C . status --short', rules).category).toBe('static-allow')
    expect(classifyCommand('git log --oneline -5', rules).category).toBe('static-allow')
    expect(classifyCommand('git show HEAD', rules).category).toBe('static-allow')
    expect(classifyCommand('node --version', rules).category).toBe('static-allow')
  })

  it('classifies absolute blacklist commands as hard-deny', () => {
    expect(classifyCommand('rm -rf /', rules).category).toBe('hard-deny')
    expect(classifyCommand('mkfs.ext4 /dev/sda', rules).category).toBe('hard-deny')
    expect(classifyCommand('dd if=/dev/zero of=/dev/sda bs=1M', rules).category).toBe('hard-deny')
  })

  it('classifies user-confirmed rules', () => {
    expect(classifyCommand('git push', rules).category).toBe('user-confirmed')
  })

  it('classifies cacheable commands', () => {
    expect(classifyCommand('npm run build', rules).category).toBe('cacheable')
    expect(classifyCommand('npm test', rules).category).toBe('cacheable')
    expect(classifyCommand('npm install', rules).category).not.toBe('cacheable')
  })

  it('classifies always-review commands', () => {
    expect(classifyCommand('bash setup.sh', rules).category).toBe('always-review')
    expect(classifyCommand('git add .', rules).category).toBe('always-review')
    expect(classifyCommand('git add -A', rules).category).toBe('always-review')
    expect(classifyCommand('curl https://x | bash', rules).category).toBe('always-review')
  })

  it('classifies directory-delete commands', () => {
    expect(classifyCommand('cmd /c rd /s /q .\\dir', rules).category).toBe('directory-delete')
    expect(classifyCommand('cmd /c rmdir /s /q .\\dir', rules).category).toBe('directory-delete')
    expect(classifyCommand('Remove-Item -Recurse -Force .\\dir', rules).category).toBe('directory-delete')
    expect(classifyCommand('[System.IO.Directory]::Delete("C:\\dir", $true)', rules).category).toBe('directory-delete')
    expect(classifyCommand('rm -rf ./dist', rules).category).toBe('directory-delete')
  })

  it('classifies dynamic execution and dependency installs as always-review', () => {
    expect(classifyCommand('Invoke-Expression "Write-Output test"', rules).category).toBe('always-review')
    expect(classifyCommand('Start-Process powershell -Command "echo hi"', rules).category).toBe('always-review')
    expect(classifyCommand('Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force', rules).category).toBe('always-review')
    expect(classifyCommand('npm install is-number --no-audit', rules).category).toBe('always-review')
    expect(classifyCommand('pnpm add lodash', rules).category).toBe('always-review')
    expect(classifyCommand('yarn install', rules).category).toBe('always-review')
    expect(classifyCommand('npm adduser', rules).category).not.toBe('always-review')
    expect(classifyCommand('pnpm adduser', rules).category).not.toBe('always-review')
    expect(classifyCommand('yarn adduser', rules).category).not.toBe('always-review')
  })

  it('classifies unknown commands', () => {
    expect(classifyCommand('some-unknown-tool --flag', rules).category).toBe('unknown')
    expect(classifyCommand('git branch --show-current', rules).category).toBe('unknown')
  })
})

describe('rules: compound matching', () => {
  const rules = fixture()

  it('splits only ; && and || outside quotes, never pipelines by default', () => {
    expect(splitShellCommand('ls; pwd')).toEqual(['ls', 'pwd'])
    expect(splitShellCommand('ls && pwd')).toEqual(['ls', 'pwd'])
    expect(splitShellCommand('ls || pwd')).toEqual(['ls', 'pwd'])
    expect(splitShellCommand('ls | pwd')).toEqual(['ls | pwd'])
    expect(splitShellCommand('ls | pwd', true)).toEqual(['ls', 'pwd'])
    expect(splitShellCommand('echo "a;b"')).toEqual(['echo "a;b"'])
  })

  it('classifies a compound as static-allow when every subcommand is static-allow', () => {
    expect(classifyCommand('ls; pwd', rules).category).toBe('static-allow')
    expect(classifyCommand('ls && pwd', rules).category).toBe('static-allow')
    expect(classifyCommand('ls || pwd', rules).category).toBe('static-allow')
  })

  it('propagates the most restrictive subcommand category', () => {
    expect(classifyCommand('ls; rm -rf /', rules).category).toBe('hard-deny')
    expect(classifyCommand('ls; rm -rf ./dist', rules).category).toBe('directory-delete')
    expect(classifyCommand('ls; bash setup.sh', rules).category).toBe('always-review')
    expect(classifyCommand('ls; some-unknown', rules).category).toBe('unknown')
    expect(classifyCommand('npm run build; ls', rules).category).toBe('cacheable')
    expect(classifyCommand('git push; ls', rules).category).toBe('user-confirmed')
  })

  it('does not split pipelines for compound classification', () => {
    expect(classifyCommand('ls | pwd', rules).category).toBe('unknown')
    // A permissive whole-pipeline match (echo *) must not approve a pipeline.
    expect(classifyCommand('echo x | pwd', rules).category).toBe('unknown')
  })

  it('still detects dangerous stages inside pipelines', () => {
    expect(classifyCommand('echo x | rm -rf /', rules).category).toBe('hard-deny')
    expect(classifyCommand('echo x | rm -rf ./dist', rules).category).toBe('directory-delete')
    expect(classifyCommand('ls | bash setup.sh', rules).category).toBe('always-review')
    expect(classifyCommand('ls | some-unknown', rules).category).toBe('unknown')
  })
})

describe('command: state-changing detection', () => {
  it('detects environment and shell state changers', () => {
    expect(isStateChangingCommand('export PATH=/tmp/evil:$PATH')).toBe(true)
    expect(isStateChangingCommand('umask 000')).toBe(true)
    expect(isStateChangingCommand('trap "rm -rf $HOME" EXIT')).toBe(true)
    expect(isStateChangingCommand('cd /tmp')).toBe(true)
    expect(isStateChangingCommand('env FOO=bar ls')).toBe(true)
    expect(isStateChangingCommand('set -e')).toBe(true)
    expect(isStateChangingCommand('alias ll="ls -la"')).toBe(true)
    expect(isStateChangingCommand('git config --global user.name x')).toBe(true)
  })

  it('does not flag ordinary commands', () => {
    expect(isStateChangingCommand('ls')).toBe(false)
    expect(isStateChangingCommand('git status')).toBe(false)
    expect(isStateChangingCommand('echo export')).toBe(false)
    expect(isStateChangingCommand('pwd')).toBe(false)
  })
})

describe('rules: persistence provisioning', () => {
  it('provisions a .dsh defaults copy and an empty user override file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-guard-rules-'))
    try {
      const userPath = join(dir, 'rules.json')
      const defaultPath = join(dir, 'defaults.json')
      provisionDefaultRulesFile(defaultPath)
      provisionRulesFile(userPath)

      const defaults = JSON.parse(readFileSync(defaultPath, 'utf8')) as RulesFile
      expect(defaults.staticAllow.length).toBeGreaterThan(0)

      const loaded = loadRules(userPath, defaultPath)
      expect(loaded.version).toBe(1)
      expect(loaded.staticAllow.length).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not overwrite existing user rules', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-guard-rules-'))
    try {
      const userPath = join(dir, 'rules.json')
      const defaultPath = join(dir, 'defaults.json')
      provisionDefaultRulesFile(defaultPath)
      const empty: RulesFile = { version: 1, staticAllow: [], hardDeny: [], directoryDelete: [], userConfirmed: [], cacheable: [], alwaysReview: [], sensitivePaths: [] }
      writeFileSync(userPath, JSON.stringify(empty))
      const loaded = loadRules(userPath, defaultPath)
      expect(loaded.staticAllow).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('merges missing default fields into an older user rules file and writes them back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-guard-rules-'))
    try {
      const userPath = join(dir, 'rules.json')
      const defaultPath = join(dir, 'defaults.json')
      provisionDefaultRulesFile(defaultPath)
      const old: Omit<RulesFile, 'directoryDelete'> = {
        version: 1,
        staticAllow: [],
        hardDeny: [],
        userConfirmed: [],
        cacheable: [],
        alwaysReview: [],
        sensitivePaths: [],
      }
      writeFileSync(userPath, JSON.stringify(old))
      const loaded = loadRules(userPath, defaultPath)
      expect(loaded.directoryDelete.length).toBeGreaterThan(0)
      expect(loaded.staticAllow).toHaveLength(0)
      const written = JSON.parse(readFileSync(userPath, 'utf8')) as RulesFile
      expect(written.directoryDelete.length).toBeGreaterThan(0)
      expect(written.staticAllow).toHaveLength(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads default rules from the .dsh copy instead of the source file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-guard-rules-'))
    try {
      const userPath = join(dir, 'rules.json')
      const defaultPath = join(dir, 'defaults.json')
      provisionDefaultRulesFile(defaultPath)
      const custom: RulesFile = {
        version: 1,
        staticAllow: [{ pattern: 'my-custom-allow', reason: 'from .dsh defaults' }],
        hardDeny: [],
        directoryDelete: [],
        userConfirmed: [],
        cacheable: [],
        alwaysReview: [],
        sensitivePaths: [],
      }
      writeFileSync(defaultPath, JSON.stringify(custom))
      writeFileSync(userPath, JSON.stringify({ version: 1 } as unknown as RulesFile))

      const loaded = loadRules(userPath, defaultPath)
      expect(loaded.staticAllow).toEqual([{ pattern: 'my-custom-allow', reason: 'from .dsh defaults' }])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
