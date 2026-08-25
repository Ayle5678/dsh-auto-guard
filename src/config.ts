/**
 * Configuration loading and persistence for DSH Auto Guard.
 *
 * Config lives at `~/.dsh/auto-guard/config.json` as the legacy/fallback
 * store. When DSH's settings service is available, the `auto-guard` namespace
 * in the DSH settings document becomes the primary source; legacy values are
 * imported once and the settings scope is kept in sync.
 *
 * DSH manages provider credentials through its own LLM/credentials services;
 * this config also supports a direct OpenAI-compatible endpoint (`apiBase`) and
 * a locally stored API key (`apiKey`, secret-role in DSH settings).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { settingsNamespace } from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import { expandHome } from './command.ts'
import type { GuardConfig } from './types.ts'

export const AUTO_GUARD_DIR = join(expandHome('~'), '.dsh', 'auto-guard')
export const DEFAULT_CONFIG_PATH = join(AUTO_GUARD_DIR, 'config.json')
export const GUARD_SETTINGS_NAMESPACE = settingsNamespace('auto-guard')

export const DEFAULT_CONFIG: GuardConfig = {
  rulesPath: join(AUTO_GUARD_DIR, 'rules.json'),
  defaultRulesPath: join(AUTO_GUARD_DIR, 'defaults.json'),
  cachePath: join(AUTO_GUARD_DIR, 'cache.json'),
  apiBase: '',
  apiKeyEnv: 'DEEPSEEK_API_KEY',
  apiKey: '',
  apiKeyMasked: '',
  provider: 'deepseek-official',
  model: 'deepseek-v4-flash',
  reasoningEffort: 'off',
  fallbackProvider: 'deepseek-official',
  fallbackModel: 'deepseek-v4-flash',
  timeoutMs: 15000,
  lowRiskTtlDays: 30,
  mediumRiskTtlDays: 7,
  onTimeout: 'deny',
  headlessMode: 'deny',
  notifyCacheHit: true,
  notifyLlmDecision: true,
  notifyAllow: 'page',
  notifyDeny: 'context',
  notifyAsk: 'context',
  fileTrackerDefault: 'ask',
  fileTrackerWindowSec: 5,
  sessionCacheSize: 256,
  alwaysReviewCacheTtlMinutes: 30,
  examineEnabled: false,
  auditDbPath: join(AUTO_GUARD_DIR, 'audit.db'),
  auditPassword: '',
  auditPasswordMasked: '',
  historyEnabled: false,
  autoAnalyzeEnabled: false,
  historyDays: 60,
  historyMinTotal: 4,
  historyMinLlm: 1,
  learnedCacheableMinTotal: 8,
  analyzeIntervalDays: 15,
  learnedRulesPath: join(AUTO_GUARD_DIR, 'learned-rules.json'),
  learnedBackupPath: join(AUTO_GUARD_DIR, 'learned-rules.backup.json'),
  analyzeStatePath: join(AUTO_GUARD_DIR, 'analyze-state.json'),
}

/** Build the non-secret masked display value for a secret string. */
export function maskSecret(value: string): string {
  if (!value) return ''
  if (value.length <= 8) return '已配置'
  return `${value.slice(0, 5)}*****${value.slice(-3)}`
}

/** Build the non-secret masked display value for a locally stored API key. */
export function maskApiKey(apiKey: string): string {
  return maskSecret(apiKey)
}

const CONFIG_KEYS: Array<keyof GuardConfig> = [
  'rulesPath',
  'defaultRulesPath',
  'cachePath',
  'apiBase',
  'apiKeyEnv',
  'apiKey',
  'apiKeyMasked',
  'provider',
  'model',
  'reasoningEffort',
  'fallbackProvider',
  'fallbackModel',
  'timeoutMs',
  'lowRiskTtlDays',
  'mediumRiskTtlDays',
  'onTimeout',
  'headlessMode',
  'notifyCacheHit',
  'notifyLlmDecision',
  'notifyAllow',
  'notifyDeny',
  'notifyAsk',
  'fileTrackerDefault',
  'fileTrackerWindowSec',
  'sessionCacheSize',
  'alwaysReviewCacheTtlMinutes',
  'examineEnabled',
  'auditDbPath',
  'auditPassword',
  'auditPasswordMasked',
  'historyEnabled',
  'autoAnalyzeEnabled',
  'historyDays',
  'historyMinTotal',
  'historyMinLlm',
  'learnedCacheableMinTotal',
  'analyzeIntervalDays',
  'learnedRulesPath',
  'learnedBackupPath',
  'analyzeStatePath',
  'configMigrated',
]

/** User-facing settings keys: everything except internal file paths and the migration marker. */
export const USER_CONFIG_KEYS: Array<keyof GuardConfig> = [
  'apiBase',
  'apiKeyEnv',
  'apiKey',
  'provider',
  'model',
  'reasoningEffort',
  'fallbackProvider',
  'fallbackModel',
  'timeoutMs',
  'lowRiskTtlDays',
  'mediumRiskTtlDays',
  'onTimeout',
  'headlessMode',
  'notifyCacheHit',
  'notifyLlmDecision',
  'notifyAllow',
  'notifyDeny',
  'notifyAsk',
  'fileTrackerDefault',
  'fileTrackerWindowSec',
  'sessionCacheSize',
  'alwaysReviewCacheTtlMinutes',
  'examineEnabled',
  'auditPassword',
  'historyEnabled',
  'autoAnalyzeEnabled',
  'historyDays',
  'historyMinTotal',
  'historyMinLlm',
  'learnedCacheableMinTotal',
  'analyzeIntervalDays',
]

/** DSH settings schema for the `auto-guard` namespace. */
export const GUARD_SETTINGS_SCHEMA = z.object({
  apiBase: z.string().default(''),
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY'),
  apiKey: z.string().role('secret').default(''),
  apiKeyMasked: z.string().default(''),
  provider: z.string().default('deepseek-official'),
  model: z.string().default('deepseek-v4-flash'),
  reasoningEffort: z.string().default('off'),
  fallbackProvider: z.string().default('deepseek-official'),
  fallbackModel: z.string().default('deepseek-v4-flash'),
  timeoutMs: z.number().min(1).default(15000),
  lowRiskTtlDays: z.number().min(1).default(30),
  mediumRiskTtlDays: z.number().min(1).default(7),
  onTimeout: z.union(['deny', 'ask']).default('deny'),
  headlessMode: z.union(['deny', 'allow']).default('deny'),
  notifyCacheHit: z.boolean().default(true),
  notifyLlmDecision: z.boolean().default(true),
  notifyAllow: z.union(['page', 'context', 'off']).default('page'),
  notifyDeny: z.union(['page', 'context', 'off']).default('context'),
  notifyAsk: z.union(['page', 'context', 'off']).default('context'),
  fileTrackerDefault: z.union(['ask', 'deny']).default('ask'),
  fileTrackerWindowSec: z.number().min(1).default(5),
  sessionCacheSize: z.number().min(1).default(256),
  alwaysReviewCacheTtlMinutes: z.number().min(1).default(30),
  examineEnabled: z.boolean().default(false),
  auditPassword: z.string().role('secret').default(''),
  auditPasswordMasked: z.string().default(''),
  historyEnabled: z.boolean().default(false),
  autoAnalyzeEnabled: z.boolean().default(false),
  historyDays: z.number().min(1).default(60),
  historyMinTotal: z.number().min(1).default(4),
  historyMinLlm: z.number().min(1).default(1),
  learnedCacheableMinTotal: z.number().min(1).default(8),
  analyzeIntervalDays: z.number().min(1).default(15),
  configMigrated: z.boolean().default(false),
})

/** True when a legacy private config file exists on disk. */
export function hasLegacyConfig(userPath: string = DEFAULT_CONFIG_PATH): boolean {
  return existsSync(userPath)
}

/**
 * Load config from `userPath` (default `~/.dsh/auto-guard/config.json`).
 *
 * `patch` is the static config supplied by `cordis.patch.yml`; it seeds a
 * missing config file and fills fields absent from an existing file. Once a
 * field is written to the config file it wins on later loads, so runtime
 * setting-page updates can persist changes in fallback mode.
 */
export function loadConfig(userPath: string = DEFAULT_CONFIG_PATH, patch: Partial<GuardConfig> = {}): GuardConfig {
  const seeded = { ...DEFAULT_CONFIG, ...patch }
  if (!existsSync(userPath)) {
    mkdirSync(dirname(userPath), { recursive: true })
    writeFileSync(userPath, `${JSON.stringify(seeded, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    return { ...seeded }
  }
  const raw = readFileSync(userPath, 'utf8')
  const stored = JSON.parse(raw) as Partial<GuardConfig>
  let changed = false
  for (const key of CONFIG_KEYS) {
    if (stored[key] === undefined) {
      ;(stored as Record<string, unknown>)[key] = seeded[key]
      changed = true
    }
  }
  const config = stored as GuardConfig
  const masked = maskApiKey(config.apiKey ?? '')
  if (config.apiKeyMasked !== masked) {
    config.apiKeyMasked = masked
    changed = true
  }
  const auditMasked = maskSecret(config.auditPassword ?? '')
  if (config.auditPasswordMasked !== auditMasked) {
    config.auditPasswordMasked = auditMasked
    changed = true
  }
  if (changed) saveConfig(config, userPath)
  return config
}

/** Persist config to `userPath` (default `~/.dsh/auto-guard/config.json`). */
export function saveConfig(config: GuardConfig, userPath: string = DEFAULT_CONFIG_PATH): void {
  mkdirSync(dirname(userPath), { recursive: true })
  const next: Record<string, unknown> = {}
  for (const key of CONFIG_KEYS) next[key] = config[key]
  writeFileSync(userPath, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8' })
}

/** Build the migration patch from a legacy config, skipping values equal to defaults. */
function legacyMigrationPatch(legacy: GuardConfig): Partial<GuardConfig> {
  const patch: Record<string, unknown> = { configMigrated: true }
  for (const key of USER_CONFIG_KEYS) {
    const value = legacy[key]
    if (value !== DEFAULT_CONFIG[key]) patch[key] = value
  }
  if (legacy.apiKey) patch.apiKeyMasked = maskApiKey(legacy.apiKey)
  if (legacy.auditPassword) patch.auditPasswordMasked = maskSecret(legacy.auditPassword)
  return patch as Partial<GuardConfig>
}

/**
 * Wire the DSH settings namespace into a mutable runtime config object.
 *
 * When the settings service is available this registers `auto-guard`, imports
 * legacy config values once, and keeps `config` updated from the resolved
 * scope. When it is unavailable the handle stays in fallback mode and callers
 * should keep using `saveConfig`.
 */
export function installGuardSettings(
  ctx: Context,
  config: GuardConfig,
  patchConfig: Partial<GuardConfig> = {},
  legacyPath: string = DEFAULT_CONFIG_PATH,
): {
  available: boolean
  get(): GuardConfig
  update(patch: Partial<GuardConfig>): Promise<void>
  syncFromSettings(): void
} {
  let available = false
  let scope: any
  let migrated = false

  const handle = {
    get available() {
      return available
    },
    get(): GuardConfig {
      return scope ? scope.get() : config
    },
    async update(patch: Partial<GuardConfig>): Promise<void> {
      if (!scope) {
        Object.assign(config, patch)
        if ('apiKey' in patch) config.apiKeyMasked = maskApiKey(patch.apiKey ?? '')
        if ('auditPassword' in patch) config.auditPasswordMasked = maskSecret(patch.auditPassword ?? '')
        saveConfig(config, legacyPath)
        return
      }
      const next = { ...patch }
      if ('apiKey' in next) next.apiKeyMasked = maskApiKey(next.apiKey ?? '')
      if ('auditPassword' in next) next.auditPasswordMasked = maskSecret(next.auditPassword ?? '')
      await scope.update(next)
      handle.syncFromSettings()
    },
    syncFromSettings(): void {
      if (!scope) return
      Object.assign(config, scope.get())
      const masked = maskApiKey(config.apiKey ?? '')
      if (config.apiKeyMasked !== masked) {
        config.apiKeyMasked = masked
        void scope.update({ apiKeyMasked: masked }).catch(() => {
          // Best-effort sync; the next settings watch will retry.
        })
      }
      const auditMasked = maskSecret(config.auditPassword ?? '')
      if (config.auditPasswordMasked !== auditMasked) {
        config.auditPasswordMasked = auditMasked
        void scope.update({ auditPasswordMasked: auditMasked }).catch(() => {
          // Best-effort sync; the next settings watch will retry.
        })
      }
    },
  }

  ;(ctx as unknown as { inject(deps: string[], callback: (sctx: any) => void): void }).inject(['settings'], (sctx) => {
    const ns = GUARD_SETTINGS_NAMESPACE
    const entry = { ...DEFAULT_CONFIG, ...patchConfig }
    scope = sctx.settings.register(ns, GUARD_SETTINGS_SCHEMA, { base: entry })
    available = true

    // One-time migration from the legacy private config into the user settings layer.
    if (!migrated && hasLegacyConfig(legacyPath)) {
      migrated = true
      const descriptor = sctx.settings.describe({ redactSecrets: true }).find((d: any) => d.ns === ns)
      const user = descriptor?.user as Record<string, unknown> | undefined
      if (!user || Object.keys(user).length === 0) {
        const legacy = loadConfig(legacyPath)
        const patch = legacyMigrationPatch(legacy)
        void scope.update(patch).catch(() => {
          // Migration is best-effort; keep running on the composition/base values.
        })
      }
    }

    handle.syncFromSettings()
    scope.watch(() => {
      handle.syncFromSettings()
    })
  })

  return handle
}
