import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

// Two things, both drawing only (what the model reads is untouched):
// 1. Every tool row draws as one line: tool name + the call's own description
//    (Bash/Agent `description`, else file name, pattern, skill ...). The result
//    block is hidden; an error shows its first line, a file change its +N -M.
// 2. The diff block under Edit/Write draws as one dim line (+added -removed),
//    which is what shows when the full view is on.
// `/tools` switches the session between the one-line rows and the engine's own.

type Hunk = { lines: ReadonlyArray<string> }

const full = atom({ plugin: 'diff-oneline', key: 'full' } as const, false)

// Rows whose body is the point of the call; left to the engine.
const KEEP = new Set(['TodoWrite', 'ExitPlanMode', 'AskUserQuestion'])

const countPatch = (hunks: ReadonlyArray<Hunk>) => {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added += 1
      else if (line.startsWith('-')) removed += 1
    }
  }
  return { added, removed }
}

const lineCount = (text: string) =>
  text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)

export const summarize = (output: unknown): string | undefined => {
  if (typeof output !== 'object' || output === null) return undefined
  const o = output as {
    type?: unknown
    content?: unknown
    structuredPatch?: unknown
  }
  if (o.type === 'create' && typeof o.content === 'string') {
    return `new file, ${lineCount(o.content)} lines`
  }
  if (!Array.isArray(o.structuredPatch)) return undefined
  const { added, removed } = countPatch(o.structuredPatch as Hunk[])
  if (added === 0 && removed === 0) return 'no change'
  return `+${added} -${removed}`
}

const firstLine = (text: string) =>
  text.split('\n').map(s => s.trim()).find(s => s !== '') ?? ''

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

// What the row says after the tool name: the model's own description first.
export const describe = (input: unknown): string => {
  if (typeof input !== 'object' || input === null) return ''
  const i = input as Record<string, unknown>
  const pick = (key: string) => (typeof i[key] === 'string' && i[key] !== '' ? (i[key] as string) : undefined)
  const description = pick('description')
  if (description) return description
  const path = pick('file_path') ?? pick('notebook_path')
  if (path) return baseName(path)
  for (const key of ['pattern', 'skill', 'url', 'query', 'command', 'prompt', 'action']) {
    const value = pick(key)
    if (value) return firstLine(value)
  }
  return ''
}

const errorText = (output: unknown): string => {
  if (typeof output === 'string') return firstLine(output)
  if (typeof output === 'object' && output !== null) {
    const o = output as Record<string, unknown>
    for (const key of ['error', 'stderr', 'message', 'content']) {
      if (typeof o[key] === 'string' && o[key] !== '') return firstLine(o[key] as string)
    }
  }
  return 'error'
}

// Cells one character takes; wide (Hangul, CJK) characters count two.
const charCells = (ch: string) => (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1)

// Terminal cells a whole text takes.
export const cellWidth = (text: string): number => {
  let n = 0
  for (const ch of text) n += charCells(ch)
  return n
}

// Cuts to the terminal width; wide (Hangul, CJK) characters count two cells.
export const fit = (text: string, cells: number): string => {
  let used = 0
  let out = ''
  for (const ch of text) {
    const w = charCells(ch)
    if (used + w > cells - 1) return out + '…'
    used += w
    out += ch
  }
  return out
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tools',
      description: 'Tool rows: switch between the one-line view and the full view',
      immediate: true,
    })
    return next(e)
  })

  on('command.run', { command: 'tools' }, async $ => {
    let now = false
    await update($, full, v => (now = !v))
    return { text: now ? 'Tool rows: full view' : 'Tool rows: one-line view' }
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const p = e.props
    if (KEEP.has(p.tool) || p.isInterrupted) return next(e)
    if (await read($, full)) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const columns = e.viewport?.columns ?? 100
    const change = p.isErrored || p.isRunning ? undefined : summarize(p.output)
    const tail = p.isRunning ? ' …' : change ? ` · ${change}` : ''
    // Widths in cells, not characters: a tail with CJK characters is wider than its length.
    const label = fit(describe(p.input), Math.max(10, columns - cellWidth(p.tool) - cellWidth(tail) - 4))
    const dot = p.isErrored ? 'error' : p.isRunning ? 'inactive' : 'success'
    return (
      <Box flexDirection="column">
        <Text>
          <Text color={dot}>● </Text>
          <Text bold>{p.tool}</Text>
          <Text dimColor> {label}{tail}</Text>
        </Text>
        {p.isErrored && <Text color="error">  ⎿  {fit(errorText(p.output), columns - 6)}</Text>}
      </Box>
    )
  })

  // A standalone row draws its result as this separate block: empty while the
  // one-line rows are on (the row above already says what matters).
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (KEEP.has(e.props.tool)) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    if (!(await read($, full))) return <Box />
    if (e.props.isErrored) return next(e)
    const line = summarize(e.props.output)
    if (line === undefined) return next(e)
    return <Text dimColor>  ⎿  {line}</Text>
  })
}
