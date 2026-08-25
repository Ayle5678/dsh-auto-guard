import { describe, expect, it, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG, loadConfig, maskApiKey, maskSecret, saveConfig } from '../src/config.ts'

const dirs: string[] = []
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'dsh-guard-cfg-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('config: loading', () => {
  it('creates a default config file when missing', () => {
    const path = join(tmp(), 'config.json')
    const config = loadConfig(path)
    expect(existsSync(path)).toBe(true)
    expect(config).toEqual(DEFAULT_CONFIG)
  })

  it('defaults notify routing to allow=page, deny/ask=context', () => {
    expect(DEFAULT_CONFIG.notifyAllow).toBe('page')
    expect(DEFAULT_CONFIG.notifyDeny).toBe('context')
    expect(DEFAULT_CONFIG.notifyAsk).toBe('context')
    expect(DEFAULT_CONFIG.apiKeyMasked).toBe('')
  })

  it('defaults history/learned switches off and thresholds to PI defaults', () => {
    expect(DEFAULT_CONFIG.examineEnabled).toBe(false)
    expect(DEFAULT_CONFIG.auditPassword).toBe('')
    expect(DEFAULT_CONFIG.historyEnabled).toBe(false)
    expect(DEFAULT_CONFIG.autoAnalyzeEnabled).toBe(false)
    expect(DEFAULT_CONFIG.historyDays).toBe(60)
    expect(DEFAULT_CONFIG.historyMinTotal).toBe(4)
    expect(DEFAULT_CONFIG.historyMinLlm).toBe(1)
    expect(DEFAULT_CONFIG.learnedCacheableMinTotal).toBe(8)
    expect(DEFAULT_CONFIG.analyzeIntervalDays).toBe(15)
    expect(DEFAULT_CONFIG.learnedRulesPath).toContain('learned-rules.json')
    expect(DEFAULT_CONFIG.learnedBackupPath).toContain('learned-rules.backup.json')
    expect(DEFAULT_CONFIG.analyzeStatePath).toContain('analyze-state.json')
  })

  it('masks API keys as first 5 + ***** + last 3', () => {
    expect(maskApiKey('sk-1234567890abc321')).toBe('sk-12*****321')
    expect(maskApiKey('short')).toBe('已配置')
    expect(maskApiKey('')).toBe('')
  })

  it('masks audit passwords independently from API keys', () => {
    expect(maskSecret('audit-secret-123456')).toBe('audit*****456')
    expect(maskSecret('short')).toBe('已配置')
    expect(maskSecret('')).toBe('')
  })

  it('recomputes apiKeyMasked when loading a stored apiKey', () => {
    const path = join(tmp(), 'config.json')
    writeFileSync(path, JSON.stringify({ apiKey: 'sk-1234567890abc321' }), 'utf8')
    const config = loadConfig(path)
    expect(config.apiKeyMasked).toBe('sk-12*****321')
    const written = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    expect(written.apiKeyMasked).toBe('sk-12*****321')
  })

  it('recomputes auditPasswordMasked when loading a stored auditPassword', () => {
    const path = join(tmp(), 'config.json')
    writeFileSync(path, JSON.stringify({ auditPassword: 'audit-secret-123456' }), 'utf8')
    const config = loadConfig(path)
    expect(config.auditPasswordMasked).toBe('audit*****456')
    const written = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    expect(written.auditPasswordMasked).toBe('audit*****456')
  })

  it('fills missing fields from defaults and writes them back', () => {
    const path = join(tmp(), 'config.json')
    writeFileSync(path, JSON.stringify({ model: 'x' }), 'utf8')
    const config = loadConfig(path)
    expect(config.model).toBe('x')
    expect(config.cachePath).toBe(DEFAULT_CONFIG.cachePath)
    const written = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    expect(written.cachePath).toBe(DEFAULT_CONFIG.cachePath)
  })

  it('keeps only known keys on save (no leakage of internal fields)', () => {
    const path = join(tmp(), 'config.json')
    const config = { ...DEFAULT_CONFIG, extraField: 'should-not-persist' } as unknown as typeof DEFAULT_CONFIG
    saveConfig(config, path)
    const written = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    expect(written.extraField).toBeUndefined()
    expect(written.model).toBe(DEFAULT_CONFIG.model)
  })

  it('drops the legacy enabled master switch (preset is the only toggle)', () => {
    const path = join(tmp(), 'config.json')
    const config = loadConfig(path) as unknown as Record<string, unknown>
    config.enabled = false
    saveConfig(config as unknown as typeof DEFAULT_CONFIG, path)
    const reloaded = loadConfig(path) as unknown as Record<string, unknown>
    expect(reloaded.enabled).toBeUndefined()
    const written = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    expect(written.enabled).toBeUndefined()
  })

  it('seeds a missing config file from patch config', () => {
    const path = join(tmp(), 'config.json')
    const config = loadConfig(path, { model: 'custom-model' })
    expect(config.model).toBe('custom-model')
    expect(loadConfig(path).model).toBe('custom-model')
  })
})
