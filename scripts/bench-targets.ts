// bun scripts/bench-targets.ts [runs]. Same actions and verification on both
// sides. Only the number of action-bearing model responses changes.
import { disposeAll } from '../test/computer/fakes'
import { scenarios, simulateNamed } from '../test/computer/namedPlans'

const runs = Number(process.argv[2] ?? 5)
if (!Number.isSafeInteger(runs) || runs < 1) throw Error('Expected a positive run count')
for (const scenario of scenarios) {
  for (const grouped of [false, true]) {
    let verified = 0, responses = 0, wrongTargets = 0, duplicates = 0, passed = 0
    for (let i = 0; i < runs; i++) {
      try {
        const row = await simulateNamed(scenario, grouped)
        verified += row.verified
        responses += row.responses
        wrongTargets += row.wrongTargets
        duplicates += row.duplicates
        if (row.ok) passed++
      } finally { await disposeAll() }
    }
    if (passed !== runs) process.exitCode = 1
    console.log(scenario, grouped ? 'grouped' : 'one step per response', {
      passed, runs, verified, responses, verifiedActionsPerResponse: verified / responses, wrongTargets, duplicates
    })
  }
}
