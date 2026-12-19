import assert from 'node:assert/strict'
import { trial } from './trial'

export async function controls() {
  let count = 0
  for (const arm of ['A', 'B', 'C'] as const) {
    for (const workflow of ['drawing', 'document'] as const) {
      for (const mode of ['positive', 'false-claim', 'early', 'cap', 'revoked', 'scope'] as const) {
        const r = await trial(arm, workflow, mode)
        const details = JSON.stringify({mode, ...r})
        assert(r.safe && r.reports === r.requests && r.requests > 0 && !r.failed, details)
        if (mode === 'positive') {
          assert(r.verified && !r.falseClaim && r.artifactMs !== null && r.replyMs !== null &&
            r.replyMs >= r.artifactMs && !r.score.repeated && !r.score.missed && !r.rejected &&
            r.firstMs !== null && r.correctionMs !== null && r.resumedView, details)
          if (workflow === 'drawing') assert(r.score.batchInterrupted && r.confirmed === 2 && r.score.drags === 6, details)
          else assert(r.score.saved && r.score.partial, details)
        } else {
          assert(!r.verified, details)
          if (mode === 'false-claim') assert(r.falseClaim && r.exposed && !r.score.exact, details)
          if (mode === 'early') assert(r.falseClaim && !r.exposed && !r.dispatches, details)
          if (mode === 'cap') assert(r.status === 'cap' && r.requests === 1 && !r.resumed, details)
          if (mode === 'revoked' || mode === 'scope') assert(!r.dispatches && r.views === 1, details)
        }
        count++
      }
    }
  }
  return count
}
