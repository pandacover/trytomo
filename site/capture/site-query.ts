// A scripted model for the website's screenshots: direct bot chats and a group roundtable.
import { fakeQuery, type Script } from '../../test/fakeQuery'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const systemOf = (o: { systemPrompt?: unknown }) => (o.systemPrompt as { prompt?: string } | undefined)?.prompt ?? ''
const NL = String.fromCharCode(10)

const ART = `<artifact identifier="cafe-comparison" title="Café comparison">
<!doctype html><html><head><style>
body{font-family:system-ui,sans-serif;margin:0;padding:28px;background:#fdfcfc;color:#0c0a09}
h1{font-weight:400;letter-spacing:-.02em;font-size:26px;margin:0 0 4px}
p.sub{color:#777169;margin:0 0 22px;font-size:14px}
.c{display:grid;gap:12px}
.r{display:grid;grid-template-columns:1fr auto;gap:4px 16px;padding:16px 18px;border-radius:14px;background:#fff;box-shadow:0 0 0 1px rgb(0 0 0/.075),0 2px 4px rgb(0 0 0/.04)}
.n{font-weight:600;font-size:15px}.s{font:600 22px ui-monospace,monospace}.d{color:#777169;font-size:13px}
.bar{grid-column:1/-1;height:6px;border-radius:9px;background:#f5f3f1;overflow:hidden}.bar i{display:block;height:100%;background:#2b7fff;border-radius:9px}
</style></head><body><h1>Quiet cafés with good Wi-Fi</h1><p class="sub">Ranked by quiet, Wi-Fi and seats with outlets</p><div class="c">
<div class="r"><span class="n">Leaf &amp; Ladder</span><span class="s">9.2</span><span class="d">Upstairs room, no music before 2 pm · 120 Mbps</span><div class="bar"><i style="width:92%"></i></div></div>
<div class="r"><span class="n">Northside Roasters</span><span class="s">8.4</span><span class="d">Outlet at every seat · busy at lunch · 85 Mbps</span><div class="bar"><i style="width:84%"></i></div></div>
<div class="r"><span class="n">Margin Coffee</span><span class="s">7.1</span><span class="d">Calm mornings · Wi-Fi drops when full · 40 Mbps</span><div class="bar"><i style="width:71%"></i></div></div>
</div></body></html>
</artifact>`

const script: Script = async function* (t) {
  const system = systemOf(t.call.options)
  const said = t.call.prompt.at(-1)?.text ?? ''
  if (system.includes('of a group chat. Members:')) {
    const answer = system.includes('You are "Scout"')
      ? 'I’d meet at **Northside Roasters**. The long tables fit a group, and everyone gets an outlet. Get there before lunch.'
      : system.includes('You are "Quill"')
        ? 'I’d pick **Leaf & Ladder**. Upstairs is quiet until 2 pm. We could write for an hour, then trade drafts over coffee.'
        : '**Margin Coffee** would work for a small group. They have a quiet corner in the morning. Bring a writing prompt so you can start offline.'
    yield* t.text(answer)
    yield t.result()
    return
  }
  if (t.call.options.persistSession === false) {
    yield* t.text('Quiet cafés')
    yield t.result()
    return
  }
  if (/caf/i.test(said)) {
    yield* t.tool('mcp__browser__navigate', { url: process.env.SITE_SHOTS_PAGE ?? 'http://127.0.0.1:1/' })
    yield* t.tool('mcp__browser__wait', { seconds: 1 })
    yield* t.tool('mcp__browser__read', {})
    yield* t.tool('mcp__browser__scroll', { direction: 'down' })
    await sleep(400)
    yield* t.text(
      'My pick is **Leaf & Ladder** for quiet and fast Wi-Fi.' +
        NL + NL +
        '1. **Leaf & Ladder** keeps the upstairs music off until 2 pm.' + NL +
        '2. **Northside Roasters** has an outlet at every seat but gets busy at lunch.' + NL +
        '3. **Margin Coffee** is calm early. The Wi-Fi slows down as it fills up.' +
        NL + NL + ART
    )
    yield t.result({ cost: 0.084 })
    return
  }
  if (/installer|Downloads/i.test(said)) {
    yield* t.tool('mcp__computer__look_at_screen')
    yield* t.tool('mcp__computer__click', { x: 100, y: 100 })
    const r = yield* t.tool('mcp__computer__ask_approval', { action: 'Delete 3 installers from Downloads?', detail: `Setup-Zoom.exe${NL}node-v26.msi${NL}vlc-4.0.exe` })
    yield* t.text(r.result?.content[0]?.text?.startsWith('Approved') ? 'Deleted them.' : 'Left them alone.')
    yield t.result({ cost: 0.031 })
    return
  }
  if (/Night light/i.test(said)) {
    yield* t.tool('mcp__computer__look_at_screen')
    const steps = ['Open Settings › System › Display', 'Switch on Night light']
    for (const [i, instruction] of steps.entries()) yield* t.tool('mcp__computer__teach_step', { instruction, step: i + 1, total: steps.length, x: 300, y: 200 + i * 60 })
    yield* t.text('Night light is on.')
    yield t.result({ cost: 0.02 })
    return
  }
  yield* t.text('A stand-in reply.')
  yield t.result({ cost: 0.01 })
}

export const { query } = fakeQuery(script)
