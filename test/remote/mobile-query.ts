// CHAT_V2_FAKE_QUERY for the phone layout check (mobile.mjs): echoes what it's sent, and on cue puts
// up what a phone must show whole: a choice card with previews ("pick a layout"), a secret card
// ("need my token"), an approval card ("connect git"), and a long reply full of wide things ("wide").
import { fakeQuery, type Script } from '../fakeQuery'

const wide = [
  'The **three options**, side by side:',
  '',
  '| Option | Airline | Departs | Arrives | Stops | Price | Bags |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| A | TAP Air Portugal | 07:05 | 09:45 | 0 | €212 | 1 × 23 kg |',
  '| B | easyJet | 11:30 | 14:20 | 0 | €148 | cabin only |',
  '',
  '```sh',
  'curl -s "https://api.example.com/v2/flights?from=LHR&to=LIS&depart=2027-03-12&adults=2" | jq ".results[] | {airline, price}"',
  '```',
  '',
  ...Array.from({ length: 6 }, (_, i) => `${i + 1}. A paragraph of reasoning number ${i + 1}, long enough to wrap over a couple of lines on a phone screen.`)
].join('\n')

const script: Script = async function* (t) {
  if (t.call.options.persistSession === false) {
    yield* t.text('Phone check')
    yield t.result()
    return
  }
  const said = t.call.prompt.at(-1)?.text ?? ''
  const answered = (r: { result?: { content?: Array<{ text?: string }> } | null }) => (r.result?.content ?? []).map((c) => c.text ?? '').join(' ')
  if (/pick a layout/i.test(said)) {
    const r = yield* t.tool('mcp__ask__ask_user', {
      question: 'Which layout should the pricing page use?',
      options: [
        { label: 'Three columns', detail: 'Recommended: plans side by side, easiest to compare', preview: '┌──────┐ ┌──────┐ ┌──────┐\n│ Free │ │ Pro  │ │ Team │\n│ $0   │ │ $12  │ │ $30  │\n└──────┘ └──────┘ └──────┘' },
        { label: 'One table', detail: 'Every feature as a row, plans as columns', preview: '            Free   Pro   Team\nProjects     3     ∞      ∞\nSeats        1     1     10\nSupport      –    mail  phone' },
        { label: 'A slider', detail: 'One card; drag to pick a team size' }
      ]
    })
    yield* t.text(`Tool said: ${answered(r)}`)
    yield t.result()
    return
  }
  if (/need my token/i.test(said)) {
    const r = yield* t.tool('mcp__ask__request_secret', { label: 'GitHub token', reason: 'To open a pull request on your repository.', name: 'github-token' })
    yield* t.text(`Tool said: ${answered(r)}`)
    yield t.result()
    return
  }
  if (/connect (the )?git/i.test(said)) {
    const r = yield* t.tool('mcp__app__add_mcp_server', {
      name: 'github',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: '{{secret:github-token}}' }
    })
    yield* t.text(`Tool said: ${answered(r)}`)
    yield t.result()
    return
  }
  if (/^wide/i.test(said)) {
    yield* t.text(wide)
    yield t.result()
    return
  }
  yield* t.text('Echo: ', said.slice(0, 80), '\n\nSecond line.')
  yield t.result()
}

export const { query } = fakeQuery(script)
