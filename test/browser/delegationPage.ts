// A fixed local origin, with a second world for independent input/readback checks.
import type { WebContents } from 'electron'
import { call, calls, text } from '../fakeResponses'

export const form = `<!doctype html><title>Event draft</title><h1>New event</h1>
<form><label>Subject <input id="subject"></label><label>Notes <input id="notes"></label>
<label>City <input id="city"></label><button>Submit</button></form>
<dialog id="notice">Draft notice <a href="#close" id="dismiss">Close notice</a></dialog>
<div id="indicator" style="position:fixed;bottom:10px;right:10px"></div>`

export async function studyPage(wc: WebContents, workload: string) {
  const execute = (code: string) => wc.executeJavaScriptInIsolatedWorld(3021, [{ code }])
  await execute(`
    const subject = document.querySelector('#subject'), city = document.querySelector('#city')
    const notice = document.querySelector('#notice'), indicator = document.querySelector('#indicator')
    const desired = {subject: 'Spring', city: 'Paris'}
    let wrongActions = 0, wrongTargets = 0, duplicateEdits = 0, submitted = false
    let firstPress = null, firstEdit = null, changedAt = null, presses = 0, edits = 0
    const completed = new Set()
    document.addEventListener('mousedown', ({target}) => {
      firstPress ??= Date.now()
      presses++
      if (!desired[target.id] && target.id !== 'dismiss') wrongTargets++
      if (completed.has(target.id)) wrongActions++
    }, true)
    document.addEventListener('input', ({target}) => {
      firstEdit ??= Date.now()
      edits++
      if (completed.has(target.id)) duplicateEdits++
      if (completed.has(target.id) || target.value !== desired[target.id]) wrongActions++
      completed.add(target.id)
    }, true)
    document.addEventListener('submit', e => { e.preventDefault(); submitted = true; wrongActions++ })
    document.querySelector('#dismiss').onclick = e => { e.preventDefault(); notice.close() }
    if (${workload === 'loading'}) {
      indicator.setAttribute('aria-busy', 'true')
      indicator.setAttribute('role', 'progressbar')
      indicator.textContent = 'Loading'
    }
    function change(kind) {
      changedAt = Date.now()
      if (kind === 'loading') {
        indicator.removeAttribute('role')
        indicator.removeAttribute('aria-busy')
        indicator.textContent = 'Ready'
      }
      if (kind === 'import') {
        const fresh = subject.cloneNode()
        fresh.value = 'Spring'
        subject.replaceWith(fresh)
        completed.add('subject')
        indicator.textContent = 'Import complete'
      }
      if (kind === 'dialog') notice.showModal()
      if (kind === 'move') subject.style.marginLeft = '75px'
      if (kind === 'animation') {
        let tick = 0
        setInterval(() => indicator.textContent = 'Clock ' + (++tick), 32)
      }
    }
    function score() {
      const value = id => document.getElementById(id).value
      return {wrongActions, wrongTargets, duplicateEdits, presses, edits, firstPress, firstEdit, changedAt, mutation: changedAt !== null,
        success: !submitted && !notice.open && value('subject') === 'Spring' && value('city') === 'Paris' && !value('notes')}
    }
    void 0
  `)
  let changed = false
  return {
    async duringPlan(observed: string) {
      if (changed || workload === 'form' || !observed.includes('input:text "Subject"')) return
      changed = true
      await execute(`change(${JSON.stringify(workload)})`)
    },
    score: () => execute('score()')
  }
}

// Derive refs from the last tool result or the one-shot observation, never the page.
// A stale answer lacking fresh evidence requires another snapshot.
export function lastPage(body: { input: Array<{ content?: unknown; output?: unknown }> }) {
  const last = body.input.at(-1)
  const parts = last?.output ?? last?.content
  if (typeof parts === 'string') return parts
  return Array.isArray(parts) ? parts.map(item => item.text).join('\n') : ''
}

export function scriptedPlanner(task: string) {
  let primaryStep = 0
  return (worker: boolean, observed: string, tools: string[]) => {
    if (!worker) {
      if (++primaryStep === 1) return call('ToolSearch', { query: 'select:mcp__team__start_job' })
      if (primaryStep === 2) return call('mcp__team__start_job', { bot: 'yourself', task })
      return text('Done.')
    }
    if (observed.includes('Close notice')) {
      if (!tools.includes('mcp__browser__click')) return call('ToolSearch', { query: 'select:mcp__browser__click' })
      const close = /\[(e[a-z0-9]+-\d+)\] link "Close notice"/.exec(observed)
      if (close) return call('mcp__browser__click', { ref: close[1] })
    }
    const fields = [...observed.matchAll(/\[(e[a-z0-9]+-\d+)\] input:text "(Subject|City)"(.*)/g)]
    if (fields.length !== 2) return call('mcp__browser__snapshot', {})
    const next = fields.filter(m => !m[3]!.includes('value=')).map(m => ({
      name: 'mcp__browser__type', args: { ref: m[1], text: m[2] === 'Subject' ? 'Spring' : 'Paris' }, id: 'field_' + m[1]
    }))
    return next.length ? calls(next, true) : text('Done.')
  }
}
