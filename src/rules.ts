/**
 * Rule file loading, defaults provisioning, pattern matching and command
 * classification.
 *
 * Rules live outside the repo: defaults are copied to the user rules file on
 * first run and afterwards only the user file is read.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalizeCommand } from './command.ts'
import type { CommandCategory, PatternRule, RulesFile } from './types.ts'

export const RULES_ROOT = 'defaults'
export const DEFAULT_RULES_FILE = join(import.meta.dirname, '..', RULES_ROOT, 'rules.json')

/** Read the shipped default rules. Throws when the bundled file is missing. */
export function readDefaults(): RulesFile {
  const raw = readFileSync(DEFAULT_RULES_FILE, 'utf8')
  return JSON.parse(raw) as RulesFile
}

/** Copy the shipped defaults to a user path on first run (no-op after that). */
export function provisionRulesFile(userPath: string): void {
  if (existsSync(userPath)) return
  mkdirSync(dirname(userPath), { recursive: true })
  const defaults = JSON.stringify(readDefaults(), null, 2)
  writeFileSync(userPath, `${defaults}\n`, { encoding: 'utf8', flag: 'wx' })
}

/** Load rules, copying defaults first when the user file is missing. */
export function loadRules(userPath: string): RulesFile {
  provisionRulesFile(userPath)
  const raw = readFileSync(userPath, 'utf8')
  return JSON.parse(raw) as RulesFile
}

function globToRegExp(pattern: string): RegExp {
  // Escape all regex metacharacters, then replace `*` with `.*`.
  const escaped = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${escaped}$`)
}

/** Match a normalized command against a single rule pattern. */
export function matchPattern(command: string, pattern: string): boolean {
  const normalizedCommand = normalizeCommand(command)
  const normalizedPattern = normalizeCommand(pattern)
  if (!normalizedPattern.includes('*')) return normalizedCommand === normalizedPattern
  return globToRegExp(normalizedPattern).test(normalizedCommand)
}

/** Match a command against a list of rules, returning the first match. */
export function matchRule(command: string, rules: PatternRule[]): PatternRule | undefined {
  return rules.find((rule) => matchPattern(command, rule.pattern))
}

export interface Classification {
  category: CommandCategory
  rule?: PatternRule
}

/**
 * Classify a normalized command.
 *
 * Order matters: hard-deny rules run before static allow so a command that is
 * both dangerous and allowlisted is still denied by the monotonic guard.
 */
export function classifyCommand(command: string, rules: RulesFile): Classification {
  const normalized = normalizeCommand(command)

  const hardDeny = matchRule(normalized, rules.hardDeny)
  if (hardDeny) return { category: 'hard-deny', rule: hardDeny }

  const alwaysReview = matchRule(normalized, rules.alwaysReview)
  if (alwaysReview) return { category: 'always-review', rule: alwaysReview }

  const staticAllow = matchRule(normalized, rules.staticAllow)
  if (staticAllow) return { category: 'static-allow', rule: staticAllow }

  const userConfirmed = matchRule(normalized, rules.userConfirmed)
  if (userConfirmed) return { category: 'user-confirmed', rule: userConfirmed }

  const cacheable = matchRule(normalized, rules.cacheable)
  if (cacheable) return { category: 'cacheable', rule: cacheable }

  return { category: 'unknown' }
}
