import type { PermissionResult } from '../agent/runtime'
import { Effect } from 'effect'
import type { Step } from '@shared/steps'
import type { Control } from './control'
import type { RuleId } from '@shared/rules'
import type { ApprovalKind, Interaction, Owner } from './interaction'
import { ACT_TOOLS, SERVER, STOPPED_TEXT } from './tools'
import type { Mode } from './tools'

/** Keep the default schemas small. File writes still need approval if another module offers them. */
export const BUILTIN_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'Bash'] as const

const NO_CLAIM = new Set<string>(['Read', 'Glob', 'Grep', 'WebSearch'])
const OWNED_BUILTINS = new Set<string>([...BUILTIN_TOOLS, 'Write', 'Edit'])
/** The model's own ask before an irreversible step: the tool shows the card itself. */
const ASK_APPROVAL = `mcp__${SERVER}__ask_approval`

/** A call's verdict under the bot's rules (agent/rules.ts `decide`, bound to the reply's bot). */
export interface PolicyDecision {
  readonly verdict: 'allow' | 'ask' | 'block'
  /** The rule the call falls under (agent/rules.ts), which says whether Tomo may approve it for the user. */
  readonly rule?: RuleId | null
  readonly title: string
  readonly detail: string
  readonly reason?: string
}

/** git accepts any unambiguous prefix of a long option, so `--outp=x` is `--output=x`. */
const gitOutput = (t: string) => {
  const name = t.split('=')[0] ?? ''
  return name.length > 3 && '--output'.startsWith(name)
}
const GIT_BRANCH_LIST = new Set(['-a', '-r', '-v', '-vv', '--all', '--remotes', '--verbose', '--list', '--show-current', '--no-color'])

/**
 * Per command: true if one of its arguments makes it write files or run something. Short flags
 * combine (`tree -ao out` is `-a -o out`), so the unsafe letter is looked for inside a group, up to
 * the first flag that takes the rest of the group as its value (`date -Iseconds` sets nothing).
 */
const UNSAFE_ARG: Record<string, (t: string) => boolean> = {
  find: (t) => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(t),
  rg: (t) => /^--(pre|hostname-bin)(=|$)/.test(t),
  tree: (t) => /^-[^-LPIHTo]*o/.test(t),
  file: (t) => /^-[^-eFfmPC]*C/.test(t) || t === '--compile',
  date: (t) => /^-[^-dfIrs]*s/.test(t) || t.startsWith('--set'),
  hostname: () => true,
  'git branch': (t) => !GIT_BRANCH_LIST.has(t),
  'git diff': gitOutput,
  'git log': gitOutput,
  'git show': gitOutput
}

export const isReadOnlyCommand = (cmd: string): boolean => {
  const c = cmd.trim()
  // One command, one line: no chaining, redirection, substitution, subshells or line breaks, and no
  // expansion (${X:=--pre=sh}, {--pre=sh,}) that could become a flag after the check below.
  if (/[;&|><`(){}\r\n\0]|\$[^A-Za-z_]/.test(c)) return false
  // A network path (\\host\share, //host/share) makes Windows sign in to that host, and a page's
  // text could name the host: reading one asks first, whatever the command.
  if (/(?:^|[ \t'"=])(?:\\\\|\/\/)[^\s\\/'"]|:\\\\[^\s\\/'"]/.test(c)) return false
  const m = /^(ls|dir|pwd|cat|type|head|tail|wc|stat|file|du|df|which|where|whoami|hostname|date|echo|find|grep|rg|tree|Get-ChildItem|Get-Content|Get-Item|git (?:status|log|diff|show|branch))(?:[ \t]|$)/i.exec(c)
  if (!m) return false
  const unsafe = UNSAFE_ARG[(m[1] ?? '').toLowerCase().replace(/[ \t]+/, ' ')]
  if (!unsafe) return true
  // Quotes and backslashes are stripped as the shell would before the command sees the flag.
  const args = c.slice(m[0].length).split(/[ \t]+/).map((t) => t.replace(/['"\\]/g, '')).filter(Boolean)
  return !args.some(unsafe)
}

const BUILTIN_LABELS: Record<string, (i: Record<string, unknown>) => [string, string]> = {
  Read: (i) => ['Read file', String(i.file_path ?? '')],
  Glob: (i) => ['Search files', String(i.pattern ?? '')],
  Grep: (i) => ['Search text', String(i.pattern ?? '')],
  Bash: (i) => ['Run command', String(i.command ?? '')],
  Write: (i) => ['Write file', String(i.file_path ?? '')],
  Edit: (i) => ['Edit file', String(i.file_path ?? '')],
  WebSearch: (i) => ['Search the web', String(i.query ?? '')],
  WebFetch: (i) => ['Read web page', String(i.url ?? '')]
}

/** Built-ins run outside this module, so the driver records the step when the call starts. */
export const builtinStep = (name: string, input: Record<string, unknown>): Step | null => {
  const label = BUILTIN_LABELS[name]?.(input)
  if (!label) return null
  return { tool: name, label: label[0], ok: true, ...(label[1] ? { detail: label[1] } : {}) }
}

export interface PolicyDeps {
  readonly control: Control
  readonly interaction: Interaction
  readonly owner: Owner
  readonly mode: () => Mode
  readonly inputSignal: () => AbortSignal
  readonly ended: () => boolean
  /** Counts a tool call; false once the reply has made too many. */
  readonly count: () => boolean
  /** Takes the computer for this reply; the refusal to give the model if another chat has it. */
  readonly claim: () => string | null
  readonly decide: (name: string, input: Record<string, unknown>) => PolicyDecision
  /** Asks for the OK on the approval card (or Tomo, where the user let it approve for them). */
  readonly ask: (owner: Owner, title: string, detail: string, kind?: ApprovalKind) => Effect.Effect<boolean>
}

const allow = (input: Record<string, unknown>, approved = false): PermissionResult => ({ behavior: 'allow', updatedInput: input, ...(approved ? { approved } : {}) })

/** Show-me blocks input regardless of bot rules. Return null for another tool set's calls. */
export const makePolicy =
  (d: PolicyDeps) =>
  async (name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<PermissionResult | null> => {
    if (!name.startsWith(`mcp__${SERVER}__`) && !OWNED_BUILTINS.has(name)) return null
    if (d.ended()) return { behavior: 'deny', message: STOPPED_TEXT, interrupt: true }
    const rule = d.decide(name, input)
    if (rule.verdict === 'block') return { behavior: 'deny', message: rule.reason ?? "That tool isn't available." }
    // Reading and searching files don't touch the screen or the approval card unless they ask; the rest needs the computer.
    const busy = NO_CLAIM.has(name) && rule.verdict === 'allow' ? null : d.claim()
    if (busy) return { behavior: 'deny', message: busy }
    if (d.control.stopped()) return { behavior: 'deny', message: STOPPED_TEXT, interrupt: true }
    // MCP tool calls are counted when they run; built-ins only pass through here.
    if (!name.startsWith('mcp__') && !d.count()) return { behavior: 'deny', message: STOPPED_TEXT, interrupt: true }
    const acting = ACT_TOOLS.has(name) || name === 'mcp__computer__reveal_file' ||
      name === 'Write' || name === 'Edit' || (name === 'Bash' && rule.rule !== 'shell.read')
    if (acting && d.mode() === 'teach')
      return { behavior: 'deny', message: "The user wants to learn this (teach mode): don't act for them. Guide them with teach_step instead." }
    if (rule.verdict === 'allow' || name === ASK_APPROVAL) return allow(input)
    const decision = acting ? AbortSignal.any([signal, d.inputSignal()]) : signal
    return Effect.runPromise(d.ask(d.owner, rule.title, rule.detail, rule.rule ?? undefined), { signal: decision })
      .then(
        (ok): PermissionResult => (ok && !decision.aborted && !d.ended() && (!acting || d.mode() === 'do') ? allow(input, true) : { behavior: 'deny', message: 'The user denied this.' }),
        (): PermissionResult => ({ behavior: 'deny', message: 'The user denied this.' })
      )
      .finally(() => d.control.answered())
  }
