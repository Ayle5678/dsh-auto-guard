/**
 * Command/path normalization and argument extraction helpers.
 */

/** Collapse whitespace/newlines and trim a command to a canonical shape. */
export function normalizeCommand(command: string): string {
  return command.replace(/\s+/g, ' ').trim()
}

function readStringArg(value: unknown, key: string): string | undefined {
  if (typeof value === 'object' && value !== null && key in value) {
    const raw: unknown = (value as Record<string, unknown>)[key]
    if (typeof raw === 'string') return raw
  }
  return undefined
}

export interface ShellArgs {
  command: string
}

/** Extract a `command` string from a tool call's parsed arguments (bash/pwsh). */
export function shellCommandFromArgs(args: unknown): ShellArgs | undefined {
  const command = readStringArg(args, 'command')
  if (command === undefined) return undefined
  return { command }
}

export interface FileArgs {
  filePath: string
  content?: string
}

/** Extract the file path (and optional content) from write/edit arguments. */
export function filePathFromArgs(args: unknown): FileArgs | undefined {
  const filePath = readStringArg(args, 'file_path')
  const content = readStringArg(args, 'content')
  if (filePath === undefined) return undefined
  return content === undefined ? { filePath } : { filePath, content }
}

/** Normalize a filesystem path for matching (keep case on Windows). */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/')
}

/** Best-effort expansion of a `~` prefix to the OS home directory. */
export function expandHome(path: string): string {
  if (path === '~') return process.env.HOME ?? process.env.USERPROFILE ?? '~'
  if (path.startsWith('~/') || path.startsWith('~\\')) {
    const home = process.env.HOME ?? process.env.USERPROFILE
    if (home) return `${home}/${path.slice(2)}`
  }
  return path
}
