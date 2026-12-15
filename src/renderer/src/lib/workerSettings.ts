import { effortNames } from '@shared/models'
import type { WorkerRun } from '@shared/types'

/** Report the recorded request even if the bot or account catalog has changed since then. */
export const workerSummary = (run: WorkerRun) =>
  `${run.model} · ${run.effort === 'none' ? 'Reasoning off' : run.effort ? effortNames[run.effort] + ' effort' : 'No effort parameter'}`

export const workerAdjustment = ({ loweredFrom, requested, effort }: WorkerRun) => {
  const reasons: string[] = []
  if (loweredFrom)
    reasons.push(`Auto reduced ${effortNames[loweredFrom]} to ${effortNames[requested]} for faster computer steps.`)
  if (!effort) reasons.push('This model has no selectable reasoning level.')
  else if (requested !== effort)
    reasons.push(`${effortNames[requested]} is unavailable on this model, so Tomo used ${effortNames[effort]}.`)
  return reasons.join(' ')
}
