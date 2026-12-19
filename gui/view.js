'use strict'

const ui = window.tomo
const element = id => document.getElementById(id)
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

if (ui.surface === 'pill') showPill()
else showOverlay()

function showPill() {
  const pill = element('pill')
  const controls = element('controls')
  const edit = element('edit')
  const draft = element('draft')
  const editor = element('editor')
  const submit = element('submit')
  // Fold back in place on release. Never defer another state (e.g. a
  // reviewed transcript that needs immediate keyboard focus).
  const updateMark = animateMark(element('mark').firstElementChild, reduced, () => {
    if (pill.dataset.phase === 'finishing') pill.dataset.bare = 'false'
  })

  // Measure the contents independently of the clipping mask. Reserve the larger
  // window during a morph, then release the transparent area for desktop clicks.
  let width = 0
  let height = 0
  let settle
  function fit() {
    const w = Math.ceil(controls.getBoundingClientRect().width)
    const h = controls.offsetHeight
    if (!w || (width === w && height === h)) return
    clearTimeout(settle)
    if (width > 0 && !reduced.matches && (pill.offsetWidth > w || pill.offsetHeight > h)) {
      ui.size(Math.max(w, pill.offsetWidth) + 8, Math.max(h, pill.offsetHeight) + 10)
      settle = setTimeout(() => ui.size(w + 8, h + 10), 260)
    } else ui.size(w + 8, h + 10)
    width = w
    height = h
    pill.style.width = w + 'px'
    pill.style.height = h + 'px'
  }

  function constrain() {
    pill.style.setProperty('--cap', Math.min(592, screen.width - 24) + 'px')
  }
  constrain()
  window.addEventListener('resize', constrain)
  screen.addEventListener('change', constrain)
  new ResizeObserver(fit).observe(controls)

  for (const action of ['edit', 'pause', 'resume', 'cancel', 'stop']) {
    element(action).onclick = () => ui.send(action)
  }
  draft.oninput = () => {
    submit.disabled = !draft.value.trim()
    ui.send('draft', draft.value)
  }
  editor.onsubmit = event => {
    event.preventDefault()
    if (!draft.value.trim() || submit.disabled) return
    submit.disabled = true
    ui.send('submit', draft.value.trim())
  }
  // Keep focus through key-up so a held Enter cannot repeat in the target.
  let pendingKey
  window.addEventListener('keydown', event => {
    if (event.isComposing || editor.hidden) return
    if (event.key === 'Escape' || event.key === 'Enter' && event.target === draft) {
      event.preventDefault()
      if (!event.repeat) pendingKey = event.key
    }
  })
  window.addEventListener('keyup', event => {
    if (event.key !== pendingKey) return
    pendingKey = undefined
    if (editor.hidden || event.isComposing) return
    if (event.key === 'Escape') ui.send('cancel')
    else editor.requestSubmit()
  })

  const labels = {
    idle: 'Tomo', listening: 'Listening', thinking: 'Thinking', working: 'Working',
    paused: 'Paused', takeover: 'You took over', waiting: 'Answer & resume', finishing: 'Transcribing'
  }

  ui.onState(({ phase, editing, active, busy, shortcut, activity, levels, question, transcript, resumeOnSubmit }) => {
    const entering = editing && editor.hidden
    const recording = phase === 'listening'
    const label = recording && !levels.length ? 'Opening mic' : labels[phase]
    const voice = recording || phase === 'finishing'
    const paused = phase === 'paused' || phase === 'takeover'
    const detail = phase === 'working' ? activity : ''
    const prompt = question ? 'Your answer' : active ? 'Add a correction' : 'Ask Tomo'

    const split = updateMark(recording && levels.length ? levels : null)
    const idle = phase === 'idle' && !editing && !busy && !active
    pill.dataset.bare = String(idle || recording || phase === 'finishing' && split > 0)
    pill.dataset.phase = phase
    pill.dataset.editing = String(editing)
    if (element('label').textContent !== label) element('label').textContent = label
    element('activity').textContent = detail
    element('activity').hidden = !detail
    edit.hidden = editing
    edit.disabled = voice
    const hint = voice ? 'Esc to cancel'
      : 'Click to type' + (shortcut ? ' or hold ' + shortcut + ' to speak' : '') + '. Right-click for Accounts'
    const name = [label, detail, hint].filter(Boolean).join('. ')
    if (edit.getAttribute('aria-label') !== name) edit.setAttribute('aria-label', name)
    element('pause').hidden = editing || !active || !['thinking', 'working'].includes(phase)
    element('resume').hidden = editing || !paused
    element('resume').disabled = busy
    element('stop').hidden = !(active || voice || busy || phase === 'thinking')
    element('cancel').hidden = !(editing || voice)
    editor.hidden = !editing
    if (!editing) {
      pendingKey = undefined
      draft.value = ''
      submit.disabled = true
    } else {
      draft.placeholder = screen.width < 430 && active ? (question ? 'Reply' : 'Edit') : prompt
      draft.setAttribute('aria-label', prompt)
      element('verb').textContent = question ? 'Answer & resume' : resumeOnSubmit ? 'Send & resume' : paused ? 'Save correction' : ''
      submit.setAttribute('aria-label', element('verb').textContent || 'Submit')
    }
    pill.hidden = false
    if (entering) {
      // Seed only once. Later state updates can lag behind local keystrokes.
      draft.value = transcript
      submit.disabled = !draft.value.trim()
      draft.focus()
    }
  })
}

function showOverlay() {
  element('overlay').hidden = false
  const caption = element('caption')
  let clear
  // The overlay passes clicks through. Keep the latest spoken or typed words
  // visible, and slowly page through any fixed message that exceeds the window.
  function fitText(box) {
    const text = box.firstElementChild
    for (const animation of text.getAnimations()) animation.cancel()
    const overflow = box.scrollHeight - box.clientHeight
    box.classList.toggle('long', overflow > 0)
    if (box.id === 'transcript') {
      box.scrollTop = box.scrollHeight
      return
    }
    if (!overflow || !box.clientHeight) return
    const pages = Math.ceil(overflow / (box.clientHeight * .8))
    const frames = Array.from({ length: pages + 1 }, (_, i) => ({
      transform: 'translateY(-' + (overflow * i / pages) + 'px)'
    }))
    text.animate([...frames, frames[pages]], {
      duration: Math.max(6000, text.textContent.length * 80),
      easing: reduced.matches ? 'steps(' + (pages + 1) + ')' : 'linear',
      iterations: Infinity
    })
  }
  const observer = new ResizeObserver(entries => {
    for (const { target } of entries) fitText(target)
  })
  for (const box of caption.children) observer.observe(box)

  ui.onState(({ question, transcript, error, reply }) => {
    clearTimeout(clear)
    if (!(question || transcript || error || reply)) {
      caption.classList.remove('visible')
      clear = setTimeout(() => {
        for (const box of caption.children) box.firstElementChild.textContent = ''
      }, 200)
      return
    }
    const messages = { question, transcript, error, reply: !question && !error ? reply : '' }
    for (const box of caption.children) {
      const text = messages[box.id] || ''
      box.hidden = !text
      if (text === box.firstElementChild.textContent) continue
      box.firstElementChild.textContent = text
      fitText(box)
    }
    caption.classList.add('visible')
  })
}
