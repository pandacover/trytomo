import type { Action, Frame, StrokePosition } from './desktop'

interface Dispatch extends Pick<Frame, 'width' | 'height'> {
  callId?: string
  actionIndex: number
  resumed: boolean
  stroke?: StrokePosition
}

/** Screenshot pixels sent to the adapter. A dispatch does not prove delivery.
 * Each sampled path has its own clock, starting at zero. */
export interface PointerEvent extends Dispatch {
  event: 'desktop.pointer'
  kind: 'click' | 'move_mouse' | 'scroll' | 'drag' | 'pointer_path'
  paths: { points: { x: number; y: number; ms?: number }[] }[]
  mode?: 'move' | 'drag'
  button?: 'left' | 'right' | 'middle'
  count?: number
  direction?: 'up' | 'down' | 'left' | 'right'
  amount?: number
}

// Keep the executor's native samples private from mutable diagnostic sinks.
export function pointerEvent(action: Action, dispatch: Dispatch): PointerEvent | undefined {
  const event = 'desktop.pointer'
  const { kind } = action
  if (kind === 'pointer_path') {
    const paths = action.paths.map(path => ({ points: path.points.map(({ x, y, ms }) => ({ x, y, ms })) }))
    return { ...dispatch, event, kind, mode: action.mode, paths }
  }
  if (!('x' in action)) return
  const points = [{ x: action.x, y: action.y }]
  if (kind === 'drag') points.unshift({ x: action.from_x, y: action.from_y })
  return {
    ...dispatch, event, kind: action.kind, paths: [{ points }],
    ...(kind === 'click' && { button: action.button, count: action.count }),
    ...(kind === 'scroll' && { direction: action.direction, amount: action.amount })
  }
}
