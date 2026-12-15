// Use the production Responses loop against a scripted transport, with no model credentials.
import { query as run, type QueryFn } from '../../src/main/agent/runtime'
import { text } from '../fakeResponses'

export const query: QueryFn = ({ prompt, options }) => run({
  prompt,
  options: {
    ...options,
    credentials: { kind: 'apiKey', key: 'fixture' },
    fetch: async (_, init) => {
      const body = JSON.parse(String(init?.body))
      const predicting = body.input.at(-1)?.role === 'developer'
      return text(predicting ? 'Show me the next step.' : 'The first step is complete.')
    }
  }
})
