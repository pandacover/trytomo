import { AsyncLocalStorage } from 'node:async_hooks'
import type { Desktop, DesktopPlatform, StrokePosition } from './desktop'
import type { Diagnostics } from './diagnostics'
import type { NativeCommand, NativeFailure } from './native-failure'
import type { DesktopOperation } from './tools'

interface ActionContext {
  callId?: string
  actionIndex?: number
  kind: DesktopOperation | 'fill_field'
  mode?: 'drag' | 'move'
  stroke?: StrokePosition
  strokeCount?: number
  resumed?: boolean
}

export type NativeFailureEvent = NativeFailure & Partial<ActionContext> & {
  event: 'desktop.native_failure'
  platform: DesktopPlatform
  command: NativeCommand
}

// Scope metadata to the actual native call. Refreshes and passive observations
// must never inherit the most recent tool's ID, even while a batch is suspended.
export const nativeContext = new AsyncLocalStorage<ActionContext>()

export function observeNativeFailures(desktop: Desktop, log: Pick<Diagnostics, 'record'>) {
  desktop.onNativeFailure?.((command, failure) => {
    const context = nativeContext.getStore()
    const event: NativeFailureEvent = {
      event: 'desktop.native_failure', platform: desktop.platform, command, ...context, ...failure
    }
    // Only independent strokes have exactly one path per action. A legacy
    // preflight error doesn't tell us which stroke failed.
    const { pathIndex } = failure
    if (command === 'preflight_strokes' && context?.strokeCount && pathIndex != null && pathIndex < context.strokeCount) {
      event.actionIndex = pathIndex + 1
      event.stroke = strokePosition(pathIndex, context.strokeCount)
    }
    log.record(event)
  })
}

export function strokePosition(index: number, count: number): StrokePosition {
  return index === 0 ? 'first' : index === count - 1 ? 'last' : 'next'
}
