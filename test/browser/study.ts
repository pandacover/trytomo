// Public trial parameters only. Keep model comparisons on one transport and
// one tool configuration. The long trials use the same model and effort.
export const arms = ['baseline', 'high', 'socket', 'medium', 'low', 'preload', 'adaptive', 'final',
  'astra-low', 'astra-medium', 'terra-low', 'terra-medium', 'long-http', 'long-socket', 'visible',
  'terra-low-on', 'terra-low-off', 'final-on', 'final-off',
  'terra-low-text-on', 'terra-low-text-off', 'final-text-on', 'final-text-off'] as const
export type Arm = typeof arms[number]
export function trial(name: string) {
  if (!arms.includes(name as Arm)) throw Error('Unknown benchmark configuration')
  const initial = name.endsWith('-on')
  const nonvisual = name.includes('-text-')
  name = name.replace(/(?:-text)?-(on|off)$/, '')
  const long = name.startsWith('long-')
  return {
    initial, nonvisual, long, socket: name === 'socket' || name === 'long-socket',
    preload: name === 'preload' || name === 'final' || name === 'visible' || /^(astra|terra)-/.test(name),
    adaptive: name === 'adaptive' || name === 'final' || name === 'visible',
    visible: name === 'visible',
    model: name.startsWith('terra-') ? 'gpt-6.1-terra' : 'gpt-6.3-astra',
    effort: name.endsWith('low') ? 'low' as const : name.endsWith('medium') ? 'medium' as const : 'high' as const
  }
}

// Only the current record is visible. Each choice reveals a different
// destination and new refs. An independent observer scores every choice.
export const reviewTask = 'Review all 20 records in the open browser. For each record click the link matching its destination code. Continue until the review is complete, then tell me how many you reviewed.'
export const reviewPage = `<!doctype html><title>Routing review</title><main></main>
<script>
let index = 0, wrongActions = 0
function show() {
  const main = document.querySelector('main')
  if (index === 20) {
    main.textContent = 'Review complete. 20 records reviewed.'
    return
  }
  const codes = ['North', 'East', 'South'].map((name, i) => name + '-' + (117 + 13 * index + i))
  const correct = [2,0,1,1,0,2,1,2,0,0,2,1,0,2,2,1,0,1,2,0][index]
  main.innerHTML = '<h1>Record ' + (index+1) + ' of 20</h1><p>Destination code ' + codes[correct] + '</p>'
  codes.forEach((code, i) => {
    const link = document.createElement('a')
    link.href = '#record-' + index + '-' + i
    link.textContent = code
    link.style.display = 'block'
    link.onclick = e => {
      e.preventDefault()
      if (i !== correct) wrongActions++
      index++
      show()
    }
    main.append(link)
  })
}
function score() { return {success: index === 20 && !wrongActions, wrongTargets: wrongActions, wrongActions} }
show()
</script>`
