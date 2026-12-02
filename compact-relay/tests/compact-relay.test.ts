import { test, expect, mock } from 'claude-code/testing'
import {
  isAwayFallback,
  isCandidate,
  isHumanPrompt,
  hasReadyMark,
  buildKeep,
  yieldNote,
  COMPACT_DELAY_MS,
  RETRY_MS,
  GRACE_MS,
  KEEP_MARK,
  READY_MARK,
  NUDGE_TEXT,
  RESUME_FAIL_TOAST,
} from '../hooks/register'
import { HUMAN_KINDS } from '../hooks/kinds'

const SID = 'abcdef12-0000-0000-0000-000000000000'
const BASE = 'C:\\Users\\x\\AppData\\Local'
const DIR = `${BASE}\\compact-relay`
const LOG = `${DIR}\\log.txt`
const T0 = Date.UTC(2026, 9, 8)

const SUMMARY = [{ role: 'assistant', text: 'summary', toolUses: [] }]
const COMPOSER = { kind: HUMAN_KINDS[0] }
const REMOTE = { kind: HUMAN_KINDS[1] }

type Opts = {
  cwd?: string
  env?: Record<string, string>
  classify?: 'yes' | 'no' | 'fail' | 'junk'
  slowFirstClassify?: boolean
  compact?: 'ok' | 'throw' | 'skip'
  submitDrop?: 'once' | 'always'
  window?: number
  tokens?: number | undefined
  toolContext?: readonly string[]
}

type Clock = { advance: (ms: number) => Promise<void>; settle: () => Promise<void>; sleep: (ms: number) => Promise<void> }
type World = {
  sid: string
  files: Map<string, string>
  failRead: Set<string>
  toasts: string[]
  compacts: Array<{ instructions?: string; agentId?: string }>
  submits: Array<{ text: string; kind: string }>
  classified: number
  classify: 'yes' | 'no' | 'fail' | 'junk'
  tokens: number | undefined
  window: number
  clock: Clock
}

// The engine beneath the plugin, with a clock that only the test moves.
const world = (on: any, opts: Opts = {}): World => {
  const clock = mock.clock(on, { now: T0 }) as unknown as Clock
  const w: World = {
    sid: SID,
    files: new Map(),
    failRead: new Set(),
    toasts: [],
    compacts: [],
    submits: [],
    classified: 0,
    classify: opts.classify ?? 'no',
    tokens: 'tokens' in opts ? opts.tokens : 10_000,
    window: opts.window ?? 1_000_000,
    clock,
  }
  const env: Record<string, string> = { LOCALAPPDATA: BASE, ...(opts.env ?? {}) }
  let drops = 0
  on('session.cwd', () => ({ value: opts.cwd ?? 'C:\\work\\proj' }))
  on('session.id', () => ({ value: w.sid }))
  on('env.get', ($: unknown, e: { name: string }) => ({ value: env[e.name] }))
  on('fs.read', ($: unknown, e: { path: string }) => {
    if (w.failRead.has(e.path)) return { deny: 'EBUSY' }
    const got = w.files.get(e.path)
    return got === undefined ? { deny: 'ENOENT' } : { value: got }
  })
  on('fs.write', ($: unknown, e: { path: string; text: string }) => {
    w.files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.exists', ($: unknown, e: { path: string }) => ({ value: w.files.has(e.path) }))
  on('ui.toast', ($: unknown, e: { text: string }) => {
    w.toasts.push(e.text)
    return { value: undefined }
  })
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: w.tokens, window: w.window }, rateLimits: [] },
  }))
  on('model.complete', async () => {
    w.classified += 1
    if (opts.slowFirstClassify === true && w.classified === 1) await clock.sleep(5000)
    const c = w.classify
    if (c === 'fail') return { value: { isAnswered: false, reason: 'api-error', status: 500, error: 'x', usage: {} } }
    return { value: { isAnswered: true, text: c === 'junk' ? 'maybe?' : c, usage: {} } }
  })
  on('prompt.submit', ($: unknown, e: { text: string; origin: { kind: string } }) => {
    w.submits.push({ text: e.text, kind: e.origin.kind })
    if (e.text.startsWith('[auto-resume] Context compaction') && opts.submitDrop !== undefined) {
      drops += 1
      if (opts.submitDrop === 'always' || drops === 1) return { drop: 'blocked by hook' }
    }
    return { text: e.text }
  })
  on('session.start', ($: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({
    result: { stdout: '', stderr: '' },
    text: 'ok',
    ...(opts.toolContext === undefined ? {} : { context: opts.toolContext }),
  }))
  on('session.compact', ($: unknown, e: { instructions?: string; agentId?: string }) => {
    w.compacts.push({ instructions: e.instructions, agentId: e.agentId })
    const how = opts.compact ?? 'ok'
    if (how === 'throw') throw new Error('turn running')
    if (how === 'skip') return { skip: 'vetoed' }
    return { messages: SUMMARY, tokensBefore: 312_000, tokensAfter: 71_000 }
  })
  return w
}

const saved = (w: World) => `${DIR}\\${w.sid}.md`

const settle = async (w: World) => {
  for (let i = 0; i < 6; i++) await w.clock.settle()
}

const say = async ($: any, w: World, text: string, origin: { kind: string } = COMPOSER) => {
  await $.prompt.submit({ text, origin, wait: false })
  await settle(w)
}

const tool = ($: any, extra: object = {}) => $.tool.call({ tool: 'Bash', command: 'echo', ...extra })

const turnEnd = ($: any, extra: object = {}) =>
  $.turn.complete({
    answer: `small step done\n${READY_MARK}`,
    durationMs: 1,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
    ...extra,
  })

// Lets the delayed compaction (and its retries) run on the mocked clock.
const drain = async (w: World) => {
  await w.clock.advance(COMPACT_DELAY_MS + 1)
  for (let i = 0; i < 4; i++) await w.clock.advance(RETRY_MS)
  await settle(w)
}

// Past the quiet window that follows a person's input.
const later = (w: World) => w.clock.advance(GRACE_MS + 1)

const logText = (w: World) => w.files.get(LOG) ?? ''
const noteOf = (r: any): string[] => (r.context ?? []).filter((c: string) => c.startsWith('IMPORTANT [compact-relay]'))
const injected = (w: World) => w.submits.filter(s => s.text.startsWith('[auto-resume]'))
const AWAY_TEXT = 'build all of this, I am going home'

// Away (classifier yes), 300k tokens, asked to yield.
const asked = async ($: any, w: World) => {
  w.classify = 'yes'
  await say($, w, AWAY_TEXT)
  await later(w)
  w.tokens = 300_000
  expect(noteOf(await tool($)).length).toBe(1)
}

// ---- candidate and fallback regexes -----------------------------------------------------------

test('fallback regex: false alarms stay off', () => {
  for (const t of ['ugh why does it fail again', 'where is the file we built', 'check what we set up earlier', 'review this before I go home', 'can I leave it running?']) {
    expect(isAwayFallback(t)).toBe(false)
  }
})

test('fallback regex: hand-offs are caught', () => {
  for (const t of ['fix this, I am going home', 'run it, I am leaving now', 'going to sleep, finish it', 'do it on your own', 'handle it by yourself', 'i am stepping away', "don't wait for me", 'afk']) {
    expect(isAwayFallback(t)).toBe(true)
  }
})

test('candidate net is wide and ordinary talk misses it', () => {
  for (const t of ['can I leave it running?', 'ugh, I am going home', 'I hand it over to you', 'going to sleep now', 'do it on your own', 'build this', 'proceed']) {
    expect(isCandidate(t)).toBe(true)
  }
  for (const t of ['why is this happening?', 'so how is this different from compaction', 'ok go with compaction']) expect(isCandidate(t)).toBe(false)
})

test('only a person typing counts as human input', () => {
  expect(isHumanPrompt({ text: 'do it', origin: COMPOSER })).toBe(true)
  expect(isHumanPrompt({ text: 'do it', origin: REMOTE })).toBe(true)
  expect(isHumanPrompt({ text: '[auto-resume] continue', origin: COMPOSER })).toBe(false)
  expect(isHumanPrompt({ text: '  [auto-resume] continue', origin: COMPOSER })).toBe(false)
  expect(isHumanPrompt({ text: '/clear', origin: COMPOSER })).toBe(false)
  expect(isHumanPrompt({ text: 'do it', origin: { kind: 'task-notification' } })).toBe(false)
})

test('the ready marker counts only as the whole last line', () => {
  expect(hasReadyMark(`done\n${READY_MARK}`)).toBe(true)
  expect(hasReadyMark(`done\n  \`${READY_MARK}\`  \n\n`)).toBe(true)
  expect(hasReadyMark(READY_MARK)).toBe(true)
  expect(hasReadyMark(`waiting for approval, so I did not add \`${READY_MARK}\``)).toBe(false)
  expect(hasReadyMark(`${READY_MARK}\nand then more explanation`)).toBe(false)
  expect(hasReadyMark('')).toBe(false)
})

// ---- classifier and away verdict ----------------------------------------------------------------

test('classifier yes turns away on', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  expect(w.classified).toBe(1)
  expect(logText(w)).toContain('away ON (classifier yes)')
})

test('classifier no keeps it off even for hand-off-looking words', async ($, on) => {
  const w = world(on, { classify: 'no', tokens: 400_000 })
  await say($, w, AWAY_TEXT)
  expect(w.classified).toBe(1)
  expect(logText(w)).not.toContain('away ON')
  expect(noteOf(await tool($)).length).toBe(0)
})

test('text that misses the candidate net never calls the model', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, 'why is this happening?')
  expect(w.classified).toBe(0)
})

test('classifier failure or junk falls back to the regex', async ($, on) => {
  const w = world(on, { classify: 'fail' })
  await say($, w, 'fix this, I am going home')
  expect(logText(w)).toContain('away ON (regex fallback yes)')
})

test('classifier junk answer falls back to the regex', async ($, on) => {
  const w = world(on, { classify: 'junk' })
  await say($, w, 'fix this, I am going home')
  expect(logText(w)).toContain('away ON (regex fallback yes)')
})

test('classifier failure + false-alarm text stays off', async ($, on) => {
  const w = world(on, { classify: 'fail' })
  await say($, w, 'ugh, start fails again')
  expect(logText(w)).not.toContain('away ON')
})

test('a plain prompt more than 3 minutes after the hand-off returns to chat', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  await w.clock.advance(GRACE_MS + 1000)
  await say($, w, 'why did you do it this way?')
  expect(logText(w)).toContain('away OFF')
})

test('a plain add-on within 3 minutes of the hand-off changes nothing', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  await w.clock.advance(60_000)
  await say($, w, 'by the way, save the logs separately')
  expect(logText(w)).not.toContain('away OFF')
  await later(w)
  w.tokens = 300_000
  expect(noteOf(await tool($)).length).toBe(1)
})

test('a candidate answered "no" within 3 minutes of the hand-off is an add-on; later it is OFF', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  w.classify = 'no'
  await w.clock.advance(60_000)
  await say($, w, 'also build this')
  expect(logText(w)).toContain('away kept (add-on before leaving)')
  await w.clock.advance(GRACE_MS)
  await say($, w, 'also build this')
  expect(logText(w)).toContain('away OFF')
})

test('a remote (bridge) input can turn away on but never off', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT, REMOTE)
  expect(logText(w)).toContain('away ON')
  await w.clock.advance(GRACE_MS * 3)
  await say($, w, 'how is it going?', REMOTE)
  w.classify = 'no'
  await say($, w, 'also build this', REMOTE)
  expect(logText(w)).not.toContain('away OFF')
  await later(w)
  w.tokens = 300_000
  expect(noteOf(await tool($)).length).toBe(1)
})

test('no note within 3 minutes of a remote input, and again after', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  await later(w)
  w.tokens = 300_000
  await say($, w, 'pause for a moment', REMOTE)
  await w.clock.advance(60_000)
  expect(noteOf(await tool($)).length).toBe(0)
  await later(w)
  expect(noteOf(await tool($)).length).toBe(1)
})

test('no note within 3 minutes of going away, even over the threshold', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  w.tokens = 300_000
  expect(noteOf(await tool($)).length).toBe(0)
  await w.clock.advance(GRACE_MS - 1000)
  expect(noteOf(await tool($)).length).toBe(0)
  await w.clock.advance(2000)
  expect(noteOf(await tool($)).length).toBe(1)
})

test('a verdict is dropped only by a newer candidate input', async ($, on) => {
  const w = world(on, { classify: 'yes', slowFirstClassify: true })
  await $.prompt.submit({ text: AWAY_TEXT, origin: COMPOSER, wait: false })
  await settle(w)
  await $.prompt.submit({ text: 'also build this', origin: COMPOSER, wait: false }) // candidate, answers fast
  await settle(w)
  await w.clock.advance(6000)
  await settle(w)
  expect(logText(w)).toContain('verdict ignored (newer candidate input)')
  expect(logText(w)).toContain('away ON')
})

test('a newer plain input within 3 minutes does not drop the verdict', async ($, on) => {
  const w = world(on, { classify: 'yes', slowFirstClassify: true })
  await $.prompt.submit({ text: AWAY_TEXT, origin: COMPOSER, wait: false })
  await settle(w)
  await $.prompt.submit({ text: 'by the way, keep the logs separate', origin: COMPOSER, wait: false })
  await settle(w)
  await w.clock.advance(6000)
  await settle(w)
  expect(logText(w)).not.toContain('verdict ignored')
  expect(logText(w)).toContain('away ON (classifier yes)')
})

test('self-injected, slash and notification prompts change nothing', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, '[auto-resume] build this, going home')
  await say($, w, '/clear build this')
  await say($, w, 'build this, going home', { kind: 'task-notification' })
  expect(w.files.size).toBe(0)
  expect(w.classified).toBe(0)
})

// ---- saving the instructions --------------------------------------------------------------------

test('a person prompt is saved verbatim under a time header', async ($, on) => {
  const w = world(on)
  await say($, w, 'explain this')
  expect(/^## \d{4}-\d\d-\d\dT[\d:.]+Z\nexplain this\n/.test(w.files.get(saved(w)) ?? '')).toBe(true)
})

test('a long instruction is cut at 20000 chars', async ($, on) => {
  const w = world(on)
  await say($, w, 'ㄱ'.repeat(25_000))
  const text = w.files.get(saved(w)) ?? ''
  expect(text.includes('…(truncated, original is in the transcript)')).toBe(true)
  expect(text.split('ㄱ').length - 1).toBe(20_000)
})

test('only the 10 newest instructions are kept', async ($, on) => {
  const w = world(on)
  for (let i = 1; i <= 13; i++) await say($, w, `instruction number ${i}.`)
  const text = w.files.get(saved(w)) ?? ''
  expect((text.match(/^## /gm) ?? []).length).toBe(10)
  expect(text.includes('instruction number 3.')).toBe(false)
  expect(text.includes('instruction number 4.')).toBe(true)
  expect(text.trimEnd().endsWith('instruction number 13.')).toBe(true)
})

test('the instructions file stays under 200000 chars, oldest dropped first', async ($, on) => {
  const w = world(on)
  for (let i = 1; i <= 12; i++) await say($, w, `entry ${i} ` + 'x'.repeat(19_000))
  const text = w.files.get(saved(w)) ?? ''
  expect(text.length <= 200_000).toBe(true)
  expect(text.includes('entry 12 ')).toBe(true)
  expect(text.includes('\nentry 1 ')).toBe(false)
  expect(text.startsWith('## ') && !text.slice(0, 80).includes('entry 1 ')).toBe(true)
})

test('a failed read never overwrites the file', async ($, on) => {
  const w = world(on)
  await say($, w, 'first instruction')
  const before = w.files.get(saved(w))
  w.failRead.add(saved(w))
  await say($, w, 'second instruction')
  expect(w.files.get(saved(w))).toBe(before)
  expect(logText(w)).toContain('save skipped')
})

test('log.txt is capped too', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  w.files.set(LOG, 'old line\n'.repeat(60_000))
  await say($, w, AWAY_TEXT)
  const text = logText(w)
  expect(text.length <= 200_000).toBe(true)
  expect(text.includes('away ON')).toBe(true)
})

test('without LOCALAPPDATA nothing is saved and the rest works', async ($, on) => {
  const w = world(on, { env: { LOCALAPPDATA: '' }, classify: 'yes' })
  await say($, w, AWAY_TEXT)
  expect(w.files.size).toBe(0)
  await later(w)
  w.tokens = 300_000
  expect(noteOf(await tool($)).length).toBe(1)
})

// ---- tool.call: yield request --------------------------------------------------------------

test('away and over the threshold: a note is appended, existing context kept', async ($, on) => {
  const w = world(on, { classify: 'yes', toolContext: ['earlier note'] })
  await say($, w, AWAY_TEXT)
  await later(w)
  w.tokens = 300_000
  const r = await tool($)
  expect(r.context?.[0]).toBe('earlier note')
  expect(noteOf(r)).toEqual([yieldNote(300_000)])
  expect(noteOf(r)[0]).toContain('300k tokens')
  expect(noteOf(r)[0]).toContain(`\`${READY_MARK}\``)
})

test('not away: no note', async ($, on) => {
  const w = world(on, { classify: 'no' })
  await say($, w, AWAY_TEXT)
  await later(w)
  w.tokens = 900_000
  expect(noteOf(await tool($)).length).toBe(0)
})

test('under 150k, or under 25% of the window: no note', async ($, on) => {
  const w = world(on, { classify: 'yes', window: 200_000 })
  await say($, w, AWAY_TEXT)
  await later(w)
  w.tokens = 120_000
  expect(noteOf(await tool($)).length).toBe(0)
  w.window = 1_000_000
  w.tokens = 200_000
  expect(noteOf(await tool($)).length).toBe(0)
})

test('the note repeats only after 50k more tokens', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  await later(w)
  w.tokens = 300_000
  expect(noteOf(await tool($)).length).toBe(1)
  w.tokens = 340_000
  expect(noteOf(await tool($)).length).toBe(0)
  w.tokens = 351_000
  expect(noteOf(await tool($)).length).toBe(1)
})

test('parallel tool calls of one response get the note once', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  await later(w)
  w.tokens = 300_000
  const rs = await Promise.all([tool($), tool($), tool($)])
  expect(rs.reduce((n, r) => n + noteOf(r).length, 0)).toBe(1)
})

test('a subagent tool call gets no note', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  await later(w)
  w.tokens = 300_000
  expect(noteOf(await tool($, { agentId: 'agent-1' })).length).toBe(0)
})

// ---- turn end: compaction and resume -----------------------------------------------------------------

test('yielding + marker at turn end: compact with the keep-list, toast, one resume line', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await turnEnd($)
  await drain(w)
  expect(w.compacts.length).toBe(1)
  const ins = w.compacts[0]?.instructions ?? ''
  expect(ins.startsWith(KEEP_MARK)).toBe(true)
  expect(ins.split(KEEP_MARK).length - 1).toBe(1)
  expect(ins.includes(`saved at ${saved(w)}`)).toBe(true)
  expect(ins.includes('newest at the end of the file')).toBe(true)
  expect(ins.includes('(8) other sessions or teammates')).toBe(true)
  expect(w.toasts).toEqual(['Context compacted (unattended): 312k tokens'])
  const resumes = injected(w)
  expect(resumes.length).toBe(1)
  expect(resumes[0]?.text).toContain('compaction finished')
  expect(resumes[0]?.text).toContain(saved(w))
  expect(resumes[0]?.text).toContain('re-read only the end')
  expect(resumes[0]?.text).toContain('continue the work with tools right away')
  expect(resumes[0]?.kind).toBe('plugin')
})

test('turn end without a yield request does nothing', async ($, on) => {
  const w = world(on, { classify: 'yes' })
  await say($, w, AWAY_TEXT)
  await later(w)
  w.tokens = 100_000
  await tool($)
  await turnEnd($)
  await drain(w)
  expect(w.compacts.length).toBe(0)
  expect(injected(w).length).toBe(0)
})

test('turn end without the marker: no compaction, request stays, asked again later', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await turnEnd($, { answer: 'please approve' })
  await drain(w)
  expect(w.compacts.length).toBe(0)
  expect(injected(w).length).toBe(0)
  expect(logText(w)).toContain('ended without marker')
  w.tokens = 351_000
  expect(noteOf(await tool($)).length).toBe(1)
  await turnEnd($)
  await drain(w)
  expect(w.compacts.length).toBe(1)
})

test('a quoted marker inside a sentence does not count', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await turnEnd($, { answer: `waiting for approval, so I did not add \`${READY_MARK}\`` })
  await drain(w)
  expect(w.compacts.length).toBe(0)
  expect(injected(w).length).toBe(0)
})

for (const reason of ['aborted', 'error', 'refusal'] as const) {
  test(`turn end reason ${reason}: nothing happens, request dropped`, async ($, on) => {
    const w = world(on)
    await asked($, w)
    await turnEnd($, { reason, isAborted: reason === 'aborted' })
    await drain(w)
    expect(w.compacts.length).toBe(0)
    expect(injected(w).length).toBe(0)
    expect(logText(w)).toContain(`turn ended (${reason})`)
    await turnEnd($)
    await drain(w)
    expect(w.compacts.length).toBe(0)
  })
}

test('a person typing during the yield turn: no compaction, no resume line', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await say($, w, 'stop, I will look') // typed while the turn still runs
  expect(logText(w)).toContain('yield request cancelled')
  await turnEnd($) // the model still ends with the marker
  await drain(w)
  expect(w.compacts.length).toBe(0)
  expect(injected(w).length).toBe(0)
})

test('after a cancelled request the model is asked again if still over', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await say($, w, 'also build this') // another hand-off input (classifier yes): still away
  await later(w)
  expect(noteOf(await tool($)).length).toBe(1)
})

test('three failed compactions: a failure line is submitted once', async ($, on) => {
  const w = world(on, { compact: 'throw' })
  await asked($, w)
  await turnEnd($)
  await drain(w)
  expect(w.compacts.length).toBe(3)
  const resumes = injected(w)
  expect(resumes.length).toBe(1)
  expect(resumes[0]?.text).toContain('compaction failed (')
  expect(logText(w)).toContain('compaction refused (3/3)')
  expect(w.toasts.length).toBe(0)
})

test('a vetoed compaction (skip) is retried and then reported', async ($, on) => {
  const w = world(on, { compact: 'skip' })
  await asked($, w)
  await turnEnd($)
  await drain(w)
  expect(w.compacts.length).toBe(3)
  expect(w.submits.filter(s => s.text.includes('vetoed')).length).toBe(1)
})

test('a person typing between retries stops the cycle: no more tries, no resume line', async ($, on) => {
  const w = world(on, { compact: 'throw' })
  await asked($, w)
  await turnEnd($)
  await w.clock.advance(COMPACT_DELAY_MS + 1) // first attempt failed, waiting to retry
  expect(w.compacts.length).toBe(1)
  await say($, w, 'wait, I am back')
  await drain(w)
  expect(w.compacts.length).toBe(1)
  expect(injected(w).length).toBe(0)
  expect(logText(w)).toContain('compaction stopped')
})

test('a person typing during a successful compaction: no resume line', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await turnEnd($)
  // the compaction hook itself is where the person sneaks in
  await w.clock.advance(COMPACT_DELAY_MS - 1)
  await say($, w, 'wait')
  await drain(w)
  expect(w.compacts.length).toBe(0)
  expect(injected(w).length).toBe(0)
})

// ---- resume line and nudge ------------------------------------------------------------------

test('a refused resume line is retried once after 30 seconds', async ($, on) => {
  const w = world(on, { submitDrop: 'once' })
  await asked($, w)
  await turnEnd($)
  await drain(w)
  expect(injected(w).length).toBe(2)
  expect(logText(w)).toContain('resume line refused (1/2)')
  expect(w.toasts.includes(RESUME_FAIL_TOAST)).toBe(false)
})

test('a resume line refused twice raises a toast', async ($, on) => {
  const w = world(on, { submitDrop: 'always' })
  await asked($, w)
  await turnEnd($)
  await drain(w)
  expect(injected(w).length).toBe(2)
  expect(w.toasts.includes(RESUME_FAIL_TOAST)).toBe(true)
})

test('resumed turn ends with no tool call and no marker: one nudge, never a second', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await turnEnd($)
  await drain(w)
  expect(injected(w).length).toBe(1)
  await turnEnd($, { answer: 'understood' })
  await settle(w)
  expect(injected(w).length).toBe(2)
  expect(injected(w)[1]?.text).toBe(NUDGE_TEXT)
  await turnEnd($, { answer: 'understood' })
  await settle(w)
  expect(injected(w).length).toBe(2)
})

test('resumed turn that used tools gets no nudge', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await turnEnd($)
  await drain(w)
  await tool($)
  await turnEnd($, { answer: 'continued' })
  await settle(w)
  expect(injected(w).length).toBe(1)
})

test('another prompt getting in first disarms the nudge', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await turnEnd($)
  await drain(w)
  await $.prompt.submit({ text: 'notification arrived', origin: { kind: 'task-notification' }, wait: false })
  await settle(w)
  await turnEnd($, { answer: 'notification seen' })
  await settle(w)
  expect(injected(w).length).toBe(1)
})

// ---- baseline -----------------------------------------------------------------------------

test('the first defined reading after a compaction is the baseline', async ($, on) => {
  const w = world(on, { window: 400_000 })
  await asked($, w)
  w.window = 400_000
  await turnEnd($)
  await drain(w)
  w.tokens = undefined // the engine has no count right after a compaction
  expect(noteOf(await tool($)).length).toBe(0)
  w.tokens = 71_000
  expect(noteOf(await tool($)).length).toBe(0) // baseline = 71k
  w.tokens = 160_000 // over 150k but under baseline + 100k
  expect(noteOf(await tool($)).length).toBe(0)
  w.tokens = 175_000
  expect(noteOf(await tool($)).length).toBe(1)
})

// ---- session boundary and hot reload -----------------------------------------------------------------

test('a new session id starts from a fresh state', async ($, on) => {
  const w = world(on)
  await asked($, w)
  w.sid = 'brand-new-session-id'
  w.tokens = 900_000
  expect(noteOf(await tool($)).length).toBe(0)
})

test('a reload mid-cycle: session.start picks the cycle up again', async ($, on) => {
  const w = world(on, { compact: 'throw' })
  await asked($, w)
  await turnEnd($)
  await w.clock.advance(COMPACT_DELAY_MS + 1) // first try failed, cycle waits 30 s (pending stands)
  await $.session.start({ cwd: 'C:\\work\\proj', surface: null, isInteractive: true } as never)
  await settle(w)
  expect(logText(w)).toContain('compaction cycle recovered')
})

test('no reload recovery when nothing was pending', async ($, on) => {
  const w = world(on)
  await asked($, w)
  await $.session.start({ cwd: 'C:\\work\\proj', surface: null, isInteractive: true } as never)
  await settle(w)
  expect(logText(w)).not.toContain('compaction cycle recovered')
})

// ---- session.compact: keep list ------------------------------------------------------------

test('main-conversation compaction gets the keep-list after the existing text', async ($, on) => {
  const w = world(on)
  await say($, w, 'explain this')
  await $.session.compact({ instructions: 'the plan', messages: SUMMARY } as never)
  const ins = w.compacts.at(-1)?.instructions ?? ''
  expect(ins.startsWith(`the plan\n\n${KEEP_MARK}`)).toBe(true)
  expect(ins.includes(`saved at ${saved(w)}`)).toBe(true)
})

test('compaction without instructions gets just the keep-list', async ($, on) => {
  const w = world(on)
  await $.session.compact({ messages: SUMMARY } as never)
  expect(w.compacts[0]?.instructions).toBe(buildKeep(undefined))
})

test('the keep-list is never added twice', async ($, on) => {
  const w = world(on)
  const once = buildKeep(undefined)
  await $.session.compact({ instructions: once, messages: SUMMARY } as never)
  expect(w.compacts[0]?.instructions).toBe(once)
})

test('a subagent compaction is left alone', async ($, on) => {
  const w = world(on)
  await $.session.compact({ trigger: 'auto', agentId: 'agent-1', instructions: 'x', messages: SUMMARY } as never)
  expect(w.compacts[0]?.instructions).toBe('x')
  expect(w.compacts[0]?.agentId).toBe('agent-1')
})

// ---- test overrides --------------------------------------------------------------------------

test('FORCE_ON and MIN_TOKENS env: no person input needed, ratio and 150k ignored', async ($, on) => {
  const w = world(on, {
    env: { COMPACT_RELAY_TEST_FORCE_ON: '1', COMPACT_RELAY_TEST_MIN_TOKENS: '20000' },
    tokens: 25_000,
  })
  expect(noteOf(await tool($))).toEqual([yieldNote(25_000)])
  expect(w.classified).toBe(0)
})

test('MIN_TOKENS override still goes through baseline + MIN_GROWTH', async ($, on) => {
  const w = world(on, {
    env: { COMPACT_RELAY_TEST_FORCE_ON: '1', COMPACT_RELAY_TEST_MIN_TOKENS: '20000' },
    tokens: 25_000,
  })
  expect(noteOf(await tool($)).length).toBe(1)
  await turnEnd($)
  await drain(w)
  expect(w.compacts.length).toBe(1)
  w.tokens = 22_000 // baseline
  await tool($)
  w.tokens = 30_000 // over 20000 but under baseline + 100000
  expect(noteOf(await tool($)).length).toBe(0)
})

test('MIN_GROWTH env changes the growth step', async ($, on) => {
  const w = world(on, {
    env: {
      COMPACT_RELAY_TEST_FORCE_ON: '1',
      COMPACT_RELAY_TEST_MIN_TOKENS: '20000',
      COMPACT_RELAY_TEST_MIN_GROWTH: '5000',
    },
    tokens: 25_000,
  })
  expect(noteOf(await tool($)).length).toBe(1)
  await turnEnd($)
  await drain(w)
  w.tokens = 22_000 // baseline
  await tool($)
  w.tokens = 26_000 // under baseline + 5000
  expect(noteOf(await tool($)).length).toBe(0)
  w.tokens = 27_500
  expect(noteOf(await tool($)).length).toBe(1)
})

test('test.json is no longer read', async ($, on) => {
  const w = world(on, { tokens: 25_000 })
  w.files.set(
    `${DIR}\\test.json`,
    JSON.stringify({ minTokens: 20_000, forceOn: true, session: SID, expires: new Date(T0 + 3600_000).toISOString() }),
  )
  expect(noteOf(await tool($)).length).toBe(0)
})
