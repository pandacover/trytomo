import { sameFrame, type Frame } from './desktop'
import type { Input } from './inputs'

export interface HistoricalReference {
  frame: Frame
  version: number
  kind: Input['kind']
  count: number
}

// Budget encoded bytes, the dominant cost both in memory and on the wire.
// Keep the original pixels for comparing fine details, or omit the view.
const maxView = 256 * 1024
const maxHistory = 1024 * 1024
const maxEdits = 8

interface Edit extends HistoricalReference {
  instruction: number
  cells: Uint8Array
  revisited: boolean
}

// A drag near an earlier drag may have obscured prior work. This is only a
// retrieval hint. No exact paths, user text or shortcut arguments survive.
const columns = 96, rows = 72
function footprint(frame: Frame, inputs: Input[]) {
  const cells = new Uint8Array(columns * rows)
  let kind: Input['kind'] | undefined
  let count = 0
  function mark(x: number, y: number) {
    return { x: Math.floor(x * columns / frame.width), y: Math.floor(y * rows / frame.height) }
  }
  function stroke(points: (number[] | { x: number; y: number })[]) {
    count++
    let last: ReturnType<typeof mark> | undefined
    for (const point of points) {
      const next = Array.isArray(point) ? mark(point[0]!, point[1]!) : mark(point.x, point.y)
      if (last) {
        const dx = next.x - last.x, dy = next.y - last.y
        const steps = Math.max(1, Math.abs(dx), Math.abs(dy))
        for (let i = 0; i <= steps; i++)
          cells[Math.round(last.y + dy * i / steps) * columns + Math.round(last.x + dx * i / steps)] = 1
      }
      last = next
    }
  }
  for (const input of inputs) {
    if (input.kind === 'drag') stroke([[input.from_x, input.from_y], [input.x, input.y]])
    else if (input.kind === 'pointer_path' && input.mode === 'drag') {
      for (const path of input.paths) stroke(path.points)
    } else if (input.kind === 'type_text' || input.kind === 'fill_field') count++
    else continue
    kind ??= input.kind
  }
  if (kind) return { kind, count, cells }
}

function preferred(candidate: Edit, selected: Edit) {
  if (candidate.revisited !== selected.revisited) return candidate.revisited
  if (candidate.instruction !== selected.instruction) return candidate.instruction > selected.instruction
  // Preserve the start of a sequence on ties, even after a visual refresh.
  return candidate.count > selected.count
}

/** Owned by one task. Only pre-edit views of attempted batches are eligible. */
export function createTaskReference() {
  const edits: Edit[] = []
  let pin: { edit: Edit; beforeVersion: number; expired: boolean } | undefined
  function clear() {
    edits.length = 0
    pin = undefined
  }

  function checkSize(frame: Frame) {
    const previous = edits.at(-1)?.frame
    if (previous && (frame.width !== previous.width || frame.height !== previous.height)) clear()
  }

  function edit(before: Frame, inputs: Input[], version: number, instruction = version) {
    checkSize(before)
    if (!before.data || before.data.length > maxView) return
    const area = footprint(before, inputs)
    if (!area) return
    const revisited = area.cells.some((hit, i) => hit && edits.some(edit => edit.cells[i]))
    const frame = { ...before }
    edits.push({ frame, version, instruction, ...area, revisited })
    let bytes = edits.reduce((sum, { frame }) => sum + frame.data.length, 0)
    // Keep one comparison baseline throughout cleanup and redraw, inside
    // the same budget. Release it at the next instruction if it aged out.
    while (edits.length > maxEdits || bytes > maxHistory) {
      if (pin && edits[0] === pin.edit) pin.expired = true
      bytes -= edits.splice(pin?.expired ? 1 : 0, 1)[0]!.frame.data.length
    }
    return frame
  }

  function recall(current: Frame, beforeVersion = Infinity): HistoricalReference | undefined {
    checkSize(current)
    if (pin && pin.beforeVersion !== beforeVersion) {
      if (pin.expired) edits.shift()
      pin = undefined
    }
    let selected: Edit | undefined
    for (const edit of edits) {
      if (edit.version < beforeVersion && (!selected || preferred(edit, selected))) selected = edit
    }
    if (!selected || sameFrame(selected.frame, current)) return
    if (!pin && Number.isFinite(beforeVersion)) pin = { edit: selected, beforeVersion, expired: false }
    const { frame, version, kind, count } = selected
    return { frame, version, kind, count }
  }

  return { edit, recall, clear, checkSize }
}
