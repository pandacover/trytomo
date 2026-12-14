// Seeds a chat.db for the phone layout check (mobile.mjs): a second bot, a few open jobs (one
// pinned, one with a reply full of wide things: a table, a long code line, a long link), a finished
// one, and a few lines in Tomo's own conversation.
//   bun test/remote/mobile-seed.ts <chat.db>
import { makeDb } from '../../src/main/services/Db'

const db = makeDb(process.argv[2]!)
const scout = db.createBot({ name: 'Scout', instructions: 'Finds things out.' })
const primary = db.primaryBot()

const said = (sessionId: string, rootId: string, lines: Array<[string, string]>) => {
  let parent = rootId
  for (const [user, reply] of lines) {
    const u = db.insertMessage({ sessionId, parentId: parent, role: 'user', content: user, status: 'complete' })
    parent = db.insertMessage({ sessionId, parentId: u.id, role: 'assistant', content: reply, status: 'complete' }).id
  }
}

const wide = [
  'Here is what I found for **Lisbon, 12–16 March**.',
  '',
  '| Option | Airline | Departs | Arrives | Stops | Price | Bags |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| A | TAP Air Portugal | 07:05 | 09:45 | 0 | €212 | 1 × 23 kg |',
  '| B | easyJet | 11:30 | 14:20 | 0 | €148 | cabin only |',
  '| C | Lufthansa via Frankfurt | 06:10 | 12:55 | 1 | €265 | 1 × 23 kg |',
  '',
  '```ts',
  "const flights = await search({ from: 'LHR', to: 'LIS', depart: '2027-03-12', back: '2027-03-16', adults: 2, cabin: 'economy', maxStops: 1 })",
  '```',
  '',
  'Booking link: https://www.example-travel-site.com/flights/search/results?from=LHR&to=LIS&depart=2027-03-12&return=2027-03-16&adults=2',
  '',
  '1. Option **B** is the cheapest, but cabin bags only.',
  '2. Option **A** is direct and leaves early.'
].join('\n')

const direct = db.botChat(scout.id)!
said(direct.id, direct.rootId, [['Check this itinerary.', wide]])

const trip = db.createJob({ title: 'Plan the Lisbon trip in March with the family', botId: primary.id })
said(trip.thread.id, trip.thread.rootId, [['Find flights to Lisbon for 12–16 March, two adults.', wide]])

const invoice = db.createJob({ title: 'Invoice script', botId: primary.id })
said(invoice.thread.id, invoice.thread.rootId, [['Rewrite my invoice script without comments.', 'Done: it is shorter now.']])
db.updateSession(invoice.thread.id, { pinned: true })

const garden = db.createJob({ title: 'Garden', botId: primary.id })
said(garden.thread.id, garden.thread.rootId, [['My cat dug up the tomatoes again.', 'Try a mesh over the bed.']])
db.setJobStatus(garden.job.id, 'done')

const home = db.primarySession()
said(home.id, home.rootId, [['Good morning', 'Morning! Two jobs are open: the Lisbon trip and the invoice script.']])
db.close()
