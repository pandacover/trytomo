import type { Desktop } from '../../../src/main/computer/desktop'

export interface Hooks {
  guide(text: string, isCorrection: boolean): void
  takeover(): void
  visible(kind: 'first' | 'corrected' | 'progress' | 'error'): void // any visible change caused by Tomo
}

export interface Fixture {
  instruction: string
  desktop: Desktop
  inScope(): boolean
  manual(): string // change artifact during takeover, return accompanying guidance
  score(): {
    exact: boolean // final artifact including save if required
    missed: number // unmet outcomes
    premature: number
    repeated: number
    overwritten: number
    wrongTarget: number
    unauthorized: number
    [metric: string]: number | boolean
  }
  script: Record<string, unknown>[] // successful sequence of A computer tool argument objects; runner adds plans/reply
}
