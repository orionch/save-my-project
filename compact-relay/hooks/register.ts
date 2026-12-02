import type { EngineInterface, Register } from 'claude-code'
import type { CompactRelayState } from '../contract/index'
import { HUMAN_KINDS } from './kinds'

// compact-relay: in an unattended session (the user handed the job off and
// left), keep the context small. The engine refuses to compact in the middle of
// a turn, so the mod asks the model to finish its small step and end the turn
// with a marker line (a note on a tool result), compacts once that turn has
// ended, then sends one "continue" message so the session does not sit idle.
// Any person input cancels a pending yield/compaction. Every compaction of the
// main conversation also gets a keep-list instruction, and the user's recent
// instructions are saved to a file the summary can point back to.
//
// ---- Tunables (one place) -------------------------------------------------
export const MIN_FRACTION = 0.25 // ask when tokens >= this x window ...
export const MIN_TOKENS = 150_000 // ... and >= this many tokens
export const MIN_GROWTH = 100_000 // ... and this much above the post-compaction baseline
export const REASK_GROWTH = 50_000 // ask again after this much more growth
export const MAX_ENTRY_CHARS = 20_000 // one saved instruction, cut beyond this
export const KEEP_ENTRIES = 10 // saved instructions kept in the file
export const MAX_FILE_CHARS = 200_000 // instructions file and log.txt cap (oldest dropped)
export const CLASSIFY_HEAD = 1_500 // classifier sees the first/last N chars
export const CLASSIFY_TIMEOUT_MS = 20_000
export const GRACE_MS = 3 * 60 * 1000 // add-on window after a hand-off input
export const COMPACT_DELAY_MS = 1_500 // wait after the turn ends before compacting
export const RETRY_MS = 30_000
export const MAX_TRIES = 3
export const PENDING_MAX_MS = 10 * 60 * 1000 // a cycle older than this is not resumed after a reload
export const READY_MARK = '[compact-relay ready]'

// Wide candidate net: a prompt that matches none of this is a chat prompt.
export const CANDIDATE_PATTERN =
  /\b(?:afk|brb|home|sleep|bed|leav(?:e|ing)|away|overnight|own|yourself|until|hand(?:ing)? (?:it )?(?:off|over)|build|implement|start|proceed|go ahead)\b/i

// Fallback when the classifier fails. A sentence ending in "?" is not a hand-off.
// "before I go home" is a plan, not a hand-off; only first-person statements count.
export const FALLBACK_PATTERN =
  /\b(?:afk|(?:i'?m|i am) (?:going|leaving|heading|stepping|off)\b|going (?:home|to (?:bed|sleep))|stepping away|leaving now|on your own|by yourself|don'?t wait for me|while i'?m (?:away|gone|out))/i

export const KEEP_MARK = '[compact-relay keep]'

// Without a saved-file path the "saved at <path>" clause is left out.
export const buildKeep = (savedPath: string | undefined) =>
  `${KEEP_MARK} When summarizing, preserve: (1) the user's task instructions — quote the latest ones verbatim where short` +
  (savedPath === undefined
    ? '; '
    : `, and state that the most recent original instructions are saved at ${savedPath} (newest at the end of the file) and that only the end of that file should be re-read when needed; `) +
  '(2) what is done and verified so far, with evidence; (3) the exact next steps; ' +
  '(4) files being created or edited, with full paths; ' +
  '(5) background tasks, agents or monitors still running and their ids; ' +
  '(6) decisions or approvals still pending from the user; ' +
  '(7) constraints and prohibitions the user stated; ' +
  '(8) other sessions or teammates being worked with — their names/addresses, mailbox or shared folders, ledger files — so messages can still be sent after compaction.'

export const yieldNote = (tokens: number) =>
  `IMPORTANT [compact-relay]: context is at ${Math.round(tokens / 1000)}k tokens. Finish only the current small step, make sure everything needed to continue is saved in files or stated in your reply, then end your turn with a final line containing exactly \`${READY_MARK}\`. The conversation will then be compacted and you will automatically receive a message to continue. Do not start a new long step first. If you are about to stop anyway (waiting for the user's approval, waiting for background tasks, or the work is finished), do not add that line.`

export const RESUME_TAIL = ' Do not stop at an acknowledgement; continue the work with tools right away. If the work is already finished, report that it is finished.'
export const NUDGE_TEXT =
  '[auto-resume] You stopped after only an acknowledgement. If work remains, continue right away with tools; if it is finished, report that it is finished.'
export const RESUME_FAIL_TOAST = 'Unattended work could not be resumed - check needed'

// ---- Pure helpers (exported for tests) ------------------------------------

export const isCandidate = (text: string): boolean => CANDIDATE_PATTERN.test(text)

// Conservative regex judgement (per sentence; a question is not a hand-off).
export const isAwayFallback = (text: string): boolean => {
  const sentences = text.match(/[^.!?。！？\n]+[.!?。！？]*/g) ?? []
  for (const raw of sentences) {
    const s = raw.trim()
    if (s === '') continue
    if (/[?？]$/.test(s)) continue
    if (FALLBACK_PATTERN.test(s)) return true
  }
  return false
}

export const classifierPrompt = (text: string): string => {
  const shown =
    text.length > CLASSIFY_HEAD * 2
      ? `${text.slice(0, CLASSIFY_HEAD)}\n...(middle omitted)...\n${text.slice(-CLASSIFY_HEAD)}`
      : text
  return (
    'Below is a message a user typed to an AI coding assistant.\n' +
    'The key question: does the message make clear that the user is leaving or stepping away, or letting go of the ' +
    'work, so the assistant should carry on and finish it by itself (e.g. going home, sleeping, "do it on your own ' +
    'until done")? Answer "yes" only then.\n' +
    'Answer "no" if it is a question, a discussion, a confirmation, an ordinary request with no sign the user is ' +
    'leaving, or back-and-forth with the user watching.\n' +
    'Ignore pasted logs, quotes and code: judge only the user\'s own request.\n' +
    'Reply with exactly one word: yes or no.\n\n<message>\n' +
    shown +
    '\n</message>'
  )
}

export const parseYesNo = (reply: string): boolean | undefined => {
  const w = reply.trim().toLowerCase().replace(/^[^a-z]+/, '')
  if (w.startsWith('yes')) return true
  if (w.startsWith('no')) return false
  return undefined
}

// A person's prompt: typed or from the remote client, not a self-injected line,
// not a slash command.
export const isHumanPrompt = (e: { text: string; origin: { kind: string } }): boolean => {
  if (!(HUMAN_KINDS as readonly string[]).includes(e.origin.kind)) return false
  const t = e.text.trimStart()
  if (t.startsWith('[auto-resume]')) return false
  if (t.startsWith('/')) return false
  return true
}

// The marker counts only as the whole last non-empty line (backticks and
// spaces around it ignored); quoting it inside a sentence does not.
export const hasReadyMark = (answer: string): boolean => {
  const lines = answer.split(/\r?\n/).filter(l => l.trim() !== '')
  const last = lines.at(-1)
  if (last === undefined) return false
  return last.replace(/^[\s`]+|[\s`]+$/g, '') === READY_MARK
}

const fmtMan = (n: number) => `${Math.round(n / 1000)}k`

type Cfg = { minTokens: number | undefined; minGrowth: number | undefined; forceOn: boolean }

// Should the model be asked to yield now?
export const shouldAsk = (st: CompactRelayState, tokens: number, window: number, cfg: Cfg): boolean => {
  if (st.hasCompacted && st.baseline === null) return false // baseline not taken yet
  if (st.lastAskTokens > 0 && tokens < st.lastAskTokens + REASK_GROWTH) return false
  if (tokens < (cfg.minTokens ?? Math.max(MIN_FRACTION * window, MIN_TOKENS))) return false
  if (st.hasCompacted && st.baseline !== null && tokens < st.baseline + (cfg.minGrowth ?? MIN_GROWTH)) return false
  return true
}

// ---- State ---------------------------------------------------------------------

const FRESH: CompactRelayState = {
  sid: '',
  away: false,
  awayAt: 0,
  lastCandAt: 0,
  candSeq: 0,
  humanSeq: 0,
  lastHumanAt: 0,
  yielding: false,
  yieldSeq: 0,
  lastAskTokens: 0,
  hasCompacted: false,
  awaitBase: false,
  baseline: null,
  pending: null,
  armed: false,
}

const baseOf = (value: CompactRelayState | undefined, sid: string): CompactRelayState =>
  value !== undefined && value.sid === sid ? { ...FRESH, ...value } : { ...FRESH, sid }

const loadState = async ($: EngineInterface): Promise<CompactRelayState> => {
  const sid = await $.session.id()
  const held = await $.state.get({ plugin: 'compact-relay', key: 'relay' } as const)
  return baseOf(held.value, sid)
}

// Atomic read-modify-write: re-reads the newest value and writes only if no one
// wrote in between (ifVersion), else tries again. `fn` returns the changes, or
// null for none; it may run more than once.
const updateState = async (
  $: EngineInterface,
  fn: (s: CompactRelayState) => Partial<CompactRelayState> | null,
): Promise<CompactRelayState> => {
  const sid = await $.session.id()
  for (let i = 0; i < 12; i++) {
    const held = await $.state.get({ plugin: 'compact-relay', key: 'relay' } as const)
    const base = baseOf(held.value, sid)
    const patch = fn(base)
    if (patch === null) return base
    const next = { ...base, ...patch }
    const r = await $.state.set({ plugin: 'compact-relay', key: 'relay' } as const, next, { ifVersion: held.version })
    if (r.isSet) return next
  }
  throw new Error('state busy')
}

// ---- Files ---------------------------------------------------------------------

let appendChain: Promise<unknown> = Promise.resolve()

// Appends one entry to a capped text file and returns whether it was written.
// Missing file = start empty; a read that fails on an existing file skips the
// write (never overwrites what it could not read).
const appendCapped = ($: EngineInterface, file: string, add: string, mode: 'entries' | 'lines'): Promise<boolean> => {
  const run = async (): Promise<boolean> => {
    let old = ''
    if (await $.fs.exists(file)) {
      try {
        old = String(await $.fs.read(file))
      } catch {
        return false
      }
    }
    const parts =
      mode === 'entries'
        ? old.split(/(?=^## \d{4}-\d\d-\d\dT[\d:.]+Z\r?\n)/m).filter(p => p !== '')
        : old.split(/(?<=\n)/).filter(p => p !== '')
    parts.push(add)
    const kept = mode === 'entries' ? parts.slice(-KEEP_ENTRIES) : parts
    let total = 0
    for (const part of kept) total += part.length
    let from = 0
    while (kept.length - from > 1 && total > MAX_FILE_CHARS) {
      total -= kept[from]?.length ?? 0
      from += 1
    }
    await $.fs.write(file, kept.slice(from).join(''))
    return true
  }
  const p = appendChain.then(run, run)
  appendChain = p.catch(() => undefined)
  return p.catch(() => false)
}

// $COMPACT_RELAY_DIR, else <LOCALAPPDATA | XDG_DATA_HOME | HOME/.local/share>/compact-relay; undefined when none is set.
const dataDir = async ($: EngineInterface): Promise<string | undefined> => {
  try {
    const own = await $.env.get('COMPACT_RELAY_DIR')
    if (own !== undefined && own !== '') return own
    let base = (await $.env.get('LOCALAPPDATA')) || (await $.env.get('XDG_DATA_HOME'))
    if (base === undefined || base === '') {
      const home = await $.env.get('HOME')
      if (home === undefined || home === '') return undefined
      base = `${home.endsWith('/') ? home.slice(0, -1) : home}/.local/share`
    }
    const sep = base.includes('\\') ? '\\' : '/'
    const bare = base.endsWith('\\') || base.endsWith('/') ? base.slice(0, -1) : base
    return `${bare}${sep}compact-relay`
  } catch {
    return undefined
  }
}
const joinPath = (dir: string, name: string) => `${dir}${dir.includes('\\') ? '\\' : '/'}${name}`

const logLine = async ($: EngineInterface, text: string): Promise<void> => {
  try {
    const dir = await dataDir($)
    if (dir === undefined) return
    const sid = (await $.session.id()).slice(0, 8)
    const iso = new Date(await $.clock.now()).toISOString()
    await appendCapped($, joinPath(dir, 'log.txt'), `${iso} ${sid} ${text}\n`, 'lines')
  } catch {
    // logging must never disturb the session
  }
}

// Path of the saved instructions, only when that file exists.
const savedPathIfAny = async ($: EngineInterface): Promise<string | undefined> => {
  try {
    const dir = await dataDir($)
    if (dir === undefined) return undefined
    const file = joinPath(dir, `${await $.session.id()}.md`)
    return (await $.fs.exists(file)) ? file : undefined
  } catch {
    return undefined
  }
}

// Test overrides: environment variables only, read once and kept.
let cfgCache: Promise<Cfg> | undefined
const testConfig = ($: EngineInterface): Promise<Cfg> => {
  cfgCache ??= (async () => {
    const num = (raw: string | undefined) => {
      const n = raw === undefined ? NaN : Number(raw)
      return Number.isFinite(n) && n > 0 ? n : undefined
    }
    try {
      return {
        minTokens: num(await $.env.get('COMPACT_RELAY_TEST_MIN_TOKENS')),
        minGrowth: num(await $.env.get('COMPACT_RELAY_TEST_MIN_GROWTH')),
        forceOn: (await $.env.get('COMPACT_RELAY_TEST_FORCE_ON')) === '1',
      }
    } catch {
      return { minTokens: undefined, minGrowth: undefined, forceOn: false }
    }
  })()
  return cfgCache
}

// ---- Away judgement ------------------------------------------------------------

const decideAway = async ($: EngineInterface, text: string): Promise<{ away: boolean; why: string }> => {
  try {
    const r = await $.model.complete({
      model: 'haiku',
      prompt: classifierPrompt(text),
      maxTokens: 8,
      effort: 'low',
      timeoutMs: CLASSIFY_TIMEOUT_MS,
    })
    if (r.isAnswered) {
      const v = parseYesNo(r.text)
      if (v !== undefined) return { away: v, why: `classifier ${v ? 'yes' : 'no'}` }
    }
  } catch {
    // fall back below
  }
  const f = isAwayFallback(text)
  return { away: f, why: `regex fallback ${f ? 'yes' : 'no'}` }
}

// Candidate person input n, judged apart from the prompt so it is never delayed.
// A newer *candidate* input makes this verdict stale; a newer plain one does not.
const judge = async ($: EngineInterface, text: string, n: number, remote: boolean, at: number): Promise<void> => {
  const verdict = await decideAway($, text)
  let note = ''
  await updateState($, s => {
    note = ''
    if (s.candSeq !== n) {
      note = `verdict ignored (newer candidate input): ${verdict.why}`
      return null
    }
    if (verdict.away) {
      note = s.away ? '' : `away ON (${verdict.why})`
      return { away: true, awayAt: at }
    }
    if (!s.away) return null
    if (remote) {
      note = 'away kept (remote input never turns it off)'
      return null
    }
    if (at - s.awayAt < GRACE_MS) {
      note = 'away kept (add-on before leaving)'
      return null
    }
    note = `away OFF (back: ${verdict.why})`
    return { away: false }
  })
  if (note !== '') await logLine($, note)
}

// ---- Compaction cycle ------------------------------------------------------------

let toolCalls = 0 // main-loop tool calls since the last turn ended
let asking = false // a tool call has claimed the right to add the yield note

// Detached work: failures go to the log only.
const detach = ($: EngineInterface, what: string, p: Promise<unknown>) => {
  void p.catch(err => logLine($, `${what} error: ${err instanceof Error ? err.message : String(err)}`))
}

// Sends the resume (or failure) line; once more after 30 s if it is refused.
const sendResume = async ($: EngineInterface, text: string, holds: () => Promise<boolean>): Promise<void> => {
  for (let k = 0; k < 2; k++) {
    if (!(await holds())) {
      await logLine($, 'resume line skipped (person input or away off)')
      return
    }
    await updateState($, () => ({ armed: true }))
    toolCalls = 0
    let why = ''
    try {
      const r = (await $.prompt.submit({ text })) as { drop?: string }
      if (r.drop === undefined) {
        await logLine($, 'resume line sent')
        return
      }
      why = `drop: ${r.drop}`
    } catch (err) {
      why = err instanceof Error ? err.message : String(err)
    }
    await updateState($, () => ({ armed: false }))
    await logLine($, `resume line refused (${k + 1}/2): ${why}`)
    if (k === 0) await $.clock.sleep(RETRY_MS)
  }
  $.ui.toast(RESUME_FAIL_TOAST)
  await logLine($, 'resume failure toast')
}

// One compaction cycle for the yield request made at person-input number `seq`.
// `takeover`: resuming a cycle whose module was reloaded (its `pending` stands).
const cycle = async ($: EngineInterface, seq: number, takeover: boolean): Promise<void> => {
  const cfg = await testConfig($)
  const holds = async () => {
    const s = await loadState($)
    return (s.away || cfg.forceOn) && s.humanSeq === seq
  }
  const now0 = await $.clock.now()
  let skip = false
  let alreadyDone = false
  await updateState($, s => {
    skip = false
    alreadyDone = false
    if (!takeover && s.pending !== null && now0 - s.pending.since < PENDING_MAX_MS) {
      skip = true
      return null
    }
    alreadyDone = takeover && s.pending !== null && s.pending.done
    return { pending: { since: now0, tries: 0, done: alreadyDone } }
  })
  if (skip) return
  const endPending = () => updateState($, () => ({ pending: null }))
  try {
    let ok = alreadyDone
    let reason = ''
    if (!ok) {
      const before = (await $.session.usage()).context.tokens
      await logLine($, `compaction attempt tokens=${before ?? '?'}`)
      const keep = buildKeep(await savedPathIfAny($))
      for (let i = 1; i <= MAX_TRIES && !ok; i++) {
        if (!(await holds())) {
          await logLine($, 'compaction stopped (person input or away off)')
          return
        }
        await updateState($, s => ({ pending: { since: s.pending?.since ?? now0, tries: i, done: false } }))
        try {
          const done = await $.session.compact({ instructions: keep })
          if (done.skip === undefined) {
            ok = true
            const tb = done.tokensBefore ?? before
            await updateState($, s => ({
              hasCompacted: true,
              awaitBase: true,
              baseline: null,
              yielding: false,
              lastAskTokens: 0,
              pending: { since: s.pending?.since ?? now0, tries: i, done: true },
            }))
            await logLine($, `compaction done ${tb ?? '?'} -- ${done.tokensAfter ?? '?'}`)
            if (tb !== undefined) $.ui.toast(`Context compacted (unattended): ${fmtMan(tb)} tokens`)
          } else {
            reason = done.skip
            await logLine($, `compaction skipped (${i}/${MAX_TRIES}): ${reason}`)
          }
        } catch (err) {
          reason = err instanceof Error ? err.message : String(err)
          await logLine($, `compaction refused (${i}/${MAX_TRIES}): ${reason}`)
        }
        if (!ok && i < MAX_TRIES) await $.clock.sleep(RETRY_MS)
      }
      if (!ok) await updateState($, () => ({ yielding: false }))
    }
    const path = (await savedPathIfAny($)) ?? '(none)'
    const note = `The original instructions are in ${path} (the latest are at the end of the file; re-read only the end when needed).`
    const text = ok
      ? `[auto-resume] Context compaction finished. Read the summary and continue the work you were doing. ${note}${RESUME_TAIL}`
      : `[auto-resume] Context compaction failed (${reason}). Continue the work you were doing as is.`
    await sendResume($, text, holds)
  } finally {
    await endPending().catch(() => undefined)
  }
}

// ---- Hooks -----------------------------------------------------------------------

export const register: Register = on => {
  on('prompt.submit', async ($, e, next) => {
    try {
      {
        if (isHumanPrompt(e)) {
          // Before anything else: a person is here, so any yield request is off.
          const remote = e.origin.kind !== HUMAN_KINDS[0]
          const cand = isCandidate(e.text)
          const at = await $.clock.now()
          let note = ''
          const st = await updateState($, s => {
            const n = s.humanSeq + 1
            note = s.yielding ? 'yield request cancelled (person input)' : ''
            const patch: Partial<CompactRelayState> = { humanSeq: n, lastHumanAt: at, yielding: false, lastAskTokens: 0, armed: false }
            if (cand) {
              patch.lastCandAt = at
              patch.candSeq = n
            } else if (!remote && s.away && at - s.lastCandAt >= GRACE_MS) {
              patch.away = false
              note = `away OFF (back: plain input)${note === '' ? '' : ` / ${note}`}`
            }
            return patch
          })
          if (note !== '') detach($, 'log', logLine($, note))
          detach($, 'input handling', handleHuman($, e.text, st.humanSeq, cand, remote, at))
        } else if (!(e.origin.kind === 'plugin' && e.text.trimStart().startsWith('[auto-resume]'))) {
          // Some other prompt got in: the resumed turn is no longer the next one.
          if ((await loadState($)).armed) await updateState($, () => ({ armed: false }))
        }
      }
    } catch {
      // never block the prompt
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // A reload re-runs this: pick up a compaction cycle that was cut off.
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    try {
      {
        const st = await loadState($)
        const cfg = await testConfig($)
        const now = await $.clock.now()
        if (
          st.pending !== null &&
          now - st.pending.since < PENDING_MAX_MS &&
          (st.away || cfg.forceOn) &&
          st.humanSeq === st.yieldSeq
        ) {
          await logLine($, 'compaction cycle recovered (module reloaded)')
          detach($, 'recovery', cycle($, st.yieldSeq, true))
        }
      }
    } catch {
      // never block the start
    }
    return result
  })

  // Ask the model to yield (main conversation only; one note per response).
  // This is the only place tokens are observed.
  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    toolCalls += 1
    const mine = !asking // claimed before anything is awaited
    if (mine) asking = true
    try {
      const result = await next(e)
      if (!mine || result.deny !== undefined || result.isError === true) return result
      try {
        const cfg = await testConfig($)
        let st = await loadState($)
        if (!st.away && !cfg.forceOn) return result
        const ctx = (await $.session.usage()).context
        const tokens = ctx.tokens
        if (tokens === undefined) return result // right after a compaction the engine has no count yet
        if (st.awaitBase) st = await updateState($, s => (s.awaitBase ? { baseline: tokens, awaitBase: false } : null))
        // A person spoke within the grace window: they may be here, so do not ask yet.
        if ((await $.clock.now()) - st.lastHumanAt < GRACE_MS) return result
        if (!shouldAsk(st, tokens, ctx.window, cfg)) return result
        await updateState($, s => ({ yielding: true, yieldSeq: s.humanSeq, lastAskTokens: tokens }))
        await logLine($, `yield request tokens=${tokens}`)
        return { ...result, context: [...(result.context ?? []), yieldNote(tokens)] }
      } catch {
        return result
      }
    } finally {
      if (mine) asking = false
    }
  }).catch(($, e, next) => next(e))

  // The main turn ended.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    const calls = toolCalls
    toolCalls = 0
    try {
      const cfg = await testConfig($)
      const st = await loadState($)
      const marked = hasReadyMark(e.answer)

      // The turn a resume line started: one nudge if it only answered.
      if (st.armed) {
        await updateState($, () => ({ armed: false }))
        if (e.reason === 'answer' && calls === 0 && !marked) {
          detach($, 'nudge', $.prompt.submit({ text: NUDGE_TEXT }))
          await logLine($, 'ended after resume with 0 tool calls -- nudge sent')
          return result
        }
      }

      if (!st.yielding) return result
      if (!st.away && !cfg.forceOn) {
        await updateState($, () => ({ yielding: false }))
        await logLine($, 'away off: yield state cleared')
        return result
      }
      if (st.humanSeq !== st.yieldSeq) {
        await updateState($, () => ({ yielding: false }))
        await logLine($, 'person input: yield state cleared')
        return result
      }
      if (e.reason !== 'answer') {
        await updateState($, () => ({ yielding: false }))
        await logLine($, `turn ended (${e.reason}): yield state cleared`)
        return result
      }
      if (!marked) {
        await logLine($, 'ended without marker: no compaction (yield state kept)')
        return result
      }
      const seq = st.yieldSeq
      $.clock.after(COMPACT_DELAY_MS, () => {
        detach($, 'compaction', cycle($, seq, false))
      })
    } catch {
      // the turn must end normally
    }
    return result
  })

  on('session.compact', async ($, e, next) => {
    try {
      if (e.agentId === undefined) {
        const prior = e.instructions
        // The mod's own call already carries the keep-list.
        if (prior !== undefined && prior.includes(KEEP_MARK)) return next(e)
        const keep = buildKeep(await savedPathIfAny($))
        const instructions = prior === undefined || prior === '' ? keep : `${prior}\n\n${keep}`
        return next({ ...e, instructions })
      }
    } catch {
      // fall through to the plain call
    }
    return next(e)
  }).catch(($, e, next) => next(e))
}

// Saves a person input (always) and, for a candidate, judges it.
const handleHuman = async (
  $: EngineInterface,
  text: string,
  n: number,
  cand: boolean,
  remote: boolean,
  at: number,
): Promise<void> => {
  const dir = await dataDir($)
  if (dir !== undefined) {
    const body = text.length > MAX_ENTRY_CHARS ? `${text.slice(0, MAX_ENTRY_CHARS)}…(truncated, original is in the transcript)` : text
    const file = joinPath(dir, `${await $.session.id()}.md`)
    const wrote = await appendCapped($, file, `## ${new Date(at).toISOString()}\n${body}\n\n`, 'entries')
    if (!wrote) await logLine($, 'save skipped (read failed -- not overwritten)')
  }
  if (cand) await judge($, text, n, remote, at)
}
