'use strict'

// Each stroke stores its left and right edges, the two top and bottom
// corners, cap radius and opacity. Pairs coincide on the original favicon
// faces (including the third face's slightly steeper bottom edge).
const faces = [
  [6, 12, 6.5, 12.5, 19.5, 25.5, 0, 1],
  [13, 19, 6.5, 12.5, 15.3, 21.3, 0, 1],
  [20, 26, 6.5, 12.5, 11.1, 17.2, 0, 1]
]
const logo = faces.flatMap(face => [face, face])
const weights = [.32, .71, 1, .82, .57, .29]
const ages = [5, 3, 1, 2, 4, 6]

// The reference's actual-size scale, centered on the favicon at (16, 16).
function bar(x, width, height, opacity = 1) {
  const center = 16 + x * .38
  const r = width * .19
  const h = height * .19
  return [center - r, center + r, 16 - h, 16 - h, 16 + h, 16 + h, r, opacity]
}

function outline([l, r, top, end, bottom, base, radius]) {
  if (!radius) return `M${l} ${top}L${r} ${end}L${r} ${base}L${l} ${bottom}Z`
  const point = (x, y) => x.toFixed(3) + ' ' + y.toFixed(3)
  const cap = Math.min(radius, (r - l) / 2, (bottom - top) / 2, (base - end) / 2)
  const slope = (end - top) * cap / (r - l)
  const foot = (base - bottom) * cap / (r - l)
  return `M${point(l + cap, top + slope)}L${point(r - cap, end - slope)}Q${point(r, end)} ${point(r, end + cap)}` +
    `L${point(r, base - cap)}Q${point(r, base)} ${point(r - cap, base - foot)}L${point(l + cap, bottom + foot)}` +
    `Q${point(l, bottom)} ${point(l, bottom - cap)}L${point(l, top + cap)}Q${point(l, top)} ${point(l + cap, top + slope)}Z`
}

function animateMark(svg, reduced, describe) {
  const paths = logo.map(() => svg.appendChild(document.createElementNS(svg.namespaceURI, 'path')))
  let morph = 'logo'
  let current = logo
  let from, started, frame, previous, idleTimer
  let angle = 0
  let speed = 5.7
  let rate = speed
  let levels = []
  const voice = weights.map(() => 0)

  function paint() {
    let last
    current.forEach((stroke, i) => {
      const d = outline(stroke)
      // Paint coincident faces only once, keeping their edges crisp at rest.
      paths[i].setAttribute('d', d === last ? '' : d)
      paths[i].setAttribute('opacity', stroke[7])
      last = d
    })
  }

  function schedule() {
    if (frame === undefined) {
      previous = performance.now()
      frame = requestAnimationFrame(draw)
    }
  }

  function draw(now) {
    frame = undefined
    const dt = Math.max(0, Math.min(50, now - previous))
    previous = now
    let moving = false
    if (morph === 'processing' && !reduced.matches) {
      speed += (rate - speed) * (1 - Math.exp(-dt / 300))
      angle += speed * dt / 1000
      moving = true
    }
    current = logo.map((face, i) => {
      let target = face
      // Leave the right half of the compact window for the Resume button.
      if (morph === 'paused') target = bar(i < 3 ? -37 : -14, 11, 35)
      if (morph === 'processing') {
        const wave = (1 + Math.cos(angle - i * .92)) / 2
        target = bar((i - 2.5) * 14, 9, 11 + 30 * wave * wave, .46 + .54 * wave)
      }
      if (morph === 'waveform') {
        // Recent RMS samples replace the demo's synthesized envelope.
        const level = Math.sqrt(levels.at(-ages[i]) ?? 0)
        const delta = level - voice[i]
        if (reduced.matches || Math.abs(delta) < .001) voice[i] = level
        else {
          voice[i] += delta * (1 - Math.exp(-dt / 45))
          moving = true
        }
        target = bar((i - 2.5) * 15, 9, 12 + weights[i] * (12 + 57 * voice[i]))
      }
      if (!from || reduced.matches) return target
      const delay = (morph === 'paused' ? Math.abs(i - 2.5) : i) * 17
      const u = Math.max(0, (now - started - delay) / 490)
      if (u >= 1) return target
      moving = true
      const ease = u ** 3 * (u * (u * 6 - 15) + 10)
      return target.map((v, k) => from[i][k] + (v - from[i][k]) * ease)
    })
    if (!moving || now - started >= 575) from = undefined
    paint()
    if (moving) frame = requestAnimationFrame(draw)
  }

  function change(next) {
    if (next !== morph) {
      from = current
      started = performance.now()
      morph = next
      voice.fill(0)
    }
    if (reduced.matches) {
      cancelAnimationFrame(frame)
      draw(performance.now())
    } else schedule()
  }

  paint()
  reduced.addEventListener('change', () => change(morph))
  return state => {
    const { phase, reply, error, editing } = state
    const listening = phase === 'listening' || state.handsFree && phase === 'idle'
    const next = listening ? 'waveform' : phase === 'idle' ? 'logo'
      : phase === 'waiting' ? 'waveform'
      : phase === 'paused' || phase === 'takeover' ? 'paused' : 'processing'
    // Bridge a brief empty update without interrupting the travelling wave.
    // Only the drawing waits. Input, captions and the host use the live state.
    if (next === 'logo' && morph === 'processing' && !reply && !error && !editing) {
      idleTimer ??= setTimeout(() => {
        idleTimer = undefined
        describe('logo', state)
        change('logo')
      }, 140)
      return
    }
    clearTimeout(idleTimer)
    idleTimer = undefined
    rate = phase === 'working' ? 6 : phase === 'thinking' ? 5.4 : 5.7
    levels = listening || state.handsFree ? state.levels : []
    describe(next, state)
    // Announce opening immediately, but don't cue speech until capture delivers
    // the first frame. A pending question keeps its quiet waveform.
    if (listening && !levels.length) return
    if (next !== morph || next === 'waveform') change(next)
  }
}
