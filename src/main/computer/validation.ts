import type { z } from 'zod'
import { expectation } from './desktop'
import { inputSchema, type Input } from './inputs'
import { strokeExample } from './paths'

const actions = new Map(inputSchema().options.map(({ shape }) => [shape.kind.value, Object.keys(shape)]))
const checks = Object.keys(expectation.shape)
const fields = new Set(['actions', 'strokes', 'independent_strokes', ...[...actions.values()].flat(), ...checks, 'points', 'duration_ms'])
const waypoint = 'Use [x,y] or {x,y} with nonnegative integer pixel coordinates.'
const batch = 'Supply a JSON object with an actions array containing at least one action object.'
const fallback = 'Check the computer action against the tool schema.'

const reasons = {
  invalid_type: 'Wrong type for',
  invalid_value: 'Unsupported option for',
  invalid_union: 'Invalid',
  invalid_format: 'Invalid format for',
  too_small: 'Below the minimum for',
  too_big: 'Above the maximum for',
  unrecognized_keys: 'Unexpected field in',
  custom: 'Invalid'
} as const

// Keep the same diagnosis in the log and in the repair prompt without
// copying the proposed field value, window title or raw validator message.
const checkAdvice = {
  observe_with_checks: 'Use mode "observe" alone to end the batch.',
  missing_destination: 'Identify the transition destination with application or window.',
  missing_value_target: 'Checking value requires focus or role "text_field".',
  missing_expectation: 'Supply an object with at least one check or use {mode:"observe"} alone to end the batch.'
}

function checkReason(value: unknown): keyof typeof checkAdvice {
  if (value && typeof value === 'object') {
    if ('mode' in value && value.mode === 'observe') return 'observe_with_checks'
    if ('mode' in value && value.mode === 'transition' &&
        !('application' in value && value.application) &&
        !('window' in value && typeof value.window === 'string' && value.window.trim())) return 'missing_destination'
    if ('value' in value) return 'missing_value_target'
  }
  return 'missing_expectation'
}

function advice(path: PropertyKey[], kind: Input['kind'] | undefined, issue: z.core.$ZodIssue, value: unknown, minimal: boolean, strokeBatch: boolean) {
  const field = path.at(-1)
  if (minimal && (path.length < 2 || path[0] === 'strokes'))
    return 'Supply one batch object containing only actions or only strokes. For strokes use one to four independent lists of at least two integer [x,y] points each.'
  if (field === 'independent_strokes') return 'Set true only for independent strokes. Otherwise use null.'
  if (path.length < 2) return batch + (strokeBatch ? ' Use independent_strokes:null for ordinary actions.' : '')
  if (path.length === 2) return kind && issue.code === 'unrecognized_keys'
    ? `Supported fields are ${actions.get(kind)!.join(', ')}. Keep all required constraints.`
    : 'Supply an action object with a supported kind and its required fields.'

  if (path[2] === 'paths') {
    if (path.length >= 6) return waypoint
    if (field === 'duration_ms') return 'Use a positive integer in milliseconds or null for automatic timing.'
    if (field === 'points') return 'Supply an array of at least two waypoints. ' + waypoint
    if (typeof field === 'number') return 'Supply a path object with points and duration_ms (null for automatic timing).'
    return 'Past pointer_path calls can hide paths. Supply paths as a nonempty array, even for one stroke. Put points inside each path object. ' +
      'Choose pixels from the latest screenshot. This example shows one drag. ' + strokeExample(strokeBatch)
  }
  if (path[2] === 'expect') {
    switch (field) {
      case 'expect':
        if (issue.code === 'unrecognized_keys') return `Supported checks are ${checks.join(', ')}. Keep all required constraints.`
        return checkAdvice[issue.code === 'custom' ? checkReason(value) : 'missing_expectation']
      case 'mode': return 'Choose same, transition or observe.'
      case 'role': return `Choose one of ${expectation.shape.role.unwrap().options.join(', ')}.`
      case 'value': return 'Use an exact non-sensitive string.'
      case 'application': return 'Use a nonblank application name string.'
      case 'focus': case 'window': return 'Use an exact nonempty string.'
      case 'editable': case 'focused': case 'selected': case 'enabled': return 'Use a boolean (true or false).'
    }
  }
  switch (field) {
    case 'kind': return `Choose one of ${[...actions.keys()].filter(k => !minimal || k !== 'pointer_path').join(', ')}.`
    case 'x': case 'y': case 'from_x': case 'from_y': return kind === 'drag'
      ? 'Supply both start (from_x, from_y) and end (x, y) coordinates as nonnegative integer pixels.'
      : 'Supply x and y as nonnegative integer pixels.'
    case 'button': return 'Choose left, right or middle.'
    case 'count': return 'Use an integer from 1 to 3.'
    case 'direction': return 'Choose up, down, left or right.'
    case 'amount': return 'Use an integer from 1 to 30 wheel ticks.'
    case 'mode': return 'Choose move or drag.'
    case 'combo': return 'Use a nonempty string for one key or shortcut.'
    case 'application': case 'name': case 'window': case 'section':
      return 'Use an exact nonblank Unicode string without NUL.'
    case 'expected_value': return 'Use the exact current non-sensitive Unicode string without NUL, or "" for empty.'
    case 'text': return kind === 'fill_field'
      ? 'Use a Unicode string without NUL, or "" to intentionally clear the field.'
      : 'Use a nonempty string.'
    default: return fallback
  }
}

export interface ValidationFeedback {
  category: keyof typeof reasons | 'schema' | 'field_order' | 'pixel_order' | 'grouped_strokes' |
    'stroke_batch' | 'stroke_target' | 'missing_check' | 'shortcut' | 'coordinates' | 'distinct_points' | 'missing_frame'
  reason?: 'missing' | 'wrong_type' | keyof typeof checkAdvice
  actionIndex?: number
  kind?: Input['kind']
  path?: string
  message: string
}

// Error messages, unknown keys and received values may contain private data.
// Return only schema names, array indices and fixed guidance for the first issue.
export function schemaFeedback(input: unknown, error: z.ZodError, minimal = false, strokeBatch = false): ValidationFeedback {
  let issue = error.issues[0]
  // Zod can report a nested failure either directly or inside the union.
  // Select only the submitted branch so a bad point never asks for actions.
  if (minimal && issue?.path[0] === 'batch') {
    input = input && typeof input === 'object' && 'batch' in input ? input.batch : undefined
    issue = { ...issue, path: issue.path.slice(1) }
    if (issue.code === 'invalid_union' && issue.path.length === 0 && input && typeof input === 'object' &&
        ('strokes' in input) !== ('actions' in input)) {
      const branch = 'strokes' in input ? 'strokes' : 'actions'
      issue = issue.errors.flat().find(e => e.path[0] === branch) ?? issue
    }
  }
  if (!issue || !Object.hasOwn(reasons, issue.code)) return { category: 'schema', message: fallback }
  const category = issue.code as keyof typeof reasons
  const path = [...issue.path]
  let explanation = reasons[category]
  if (issue.code === 'invalid_union' && path[2] === 'paths' && path[4] === 'points') {
    // Union branches use paths relative to the waypoint.
    const detail = issue.errors.flat().find(e => e.path.length === 1)
    const coordinate = detail?.path[0]
    if (coordinate === 0 || coordinate === 1 || coordinate === 'x' || coordinate === 'y') {
      path.push(coordinate)
      if (detail?.code === 'invalid_type') explanation = reasons.invalid_type
    }
  }
  let value = input
  let name = minimal ? 'batch' : ''
  let kind: Input['kind'] | undefined
  let actionIndex: number | undefined
  for (const [i, key] of path.entries()) {
    if (typeof key === 'number' && Number.isSafeInteger(key) && key >= 0) name += `[${key}]`
    else if (typeof key === 'string' && fields.has(key)) name += (name ? '.' : '') + key
    else return { category, message: fallback }
    value = value && typeof value === 'object' && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined
    if (i === 1 && typeof key === 'number') {
      actionIndex = key + 1
      if (value && typeof value === 'object' && 'kind' in value) {
        const candidate = value.kind
        kind = [...actions.keys()].find(k => k === candidate)
      }
    }
  }
  const label = actionIndex ? `Input ${actionIndex}${kind ? ' (' + kind + ')' : ''}. ` : ''
  const missing = value === undefined
  const reason = category === 'invalid_type' ? (missing ? 'missing' : 'wrong_type')
    : category === 'custom' && path[2] === 'expect' && path.length === 3 ? checkReason(value) : undefined
  const message = `${label}${missing ? 'Missing' : explanation} ${name || 'computer arguments'}. ${advice(path, kind, issue, value, minimal, strokeBatch)}`
  return { category, reason, actionIndex, kind, path: name || undefined, message }
}
