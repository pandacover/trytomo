'use strict'

const ui = window.tomo
const element = id => document.getElementById(id)
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

if (ui.surface === 'pill') showPill()
else showOverlay()

function showPill() {
  const pill = element('pill')
  const edit = element('edit')
  const draft = element('draft')
  const editor = element('editor')
  const submit = element('submit')
  const status = element('label')
  const updateMark = animateMark(element('mark'), reduced, (morph, { phase, levels, shortcut, question }) => {
    const label = morph === 'logo' ? 'Tomo'
      : morph === 'processing' ? 'Processing'
      : morph === 'paused' ? 'Paused'
      : phase === 'waiting' ? 'Answer & resume' : levels.length ? 'Listening' : 'Opening mic'
    if (status.textContent !== label) status.textContent = label
    const hint = phase === 'listening' || phase === 'finishing' ? 'Esc to cancel'
      : (question ? 'Click to answer' : 'Click to type') + (shortcut ? ' or hold ' + shortcut + ' to speak' : '')
    const name = label + '. ' + hint + '. Right-click for task controls and Accounts'
    if (edit.getAttribute('aria-label') !== name) edit.setAttribute('aria-label', name)
  })

  // A press during capture can release after the editor becomes available.
  // Keyboard and assistive activations have no preceding pointer event.
  let pressed = false
  edit.onpointerdown = () => { pressed = !edit.disabled }
  edit.onclick = event => {
    if (!edit.hidden && !edit.disabled && (!event.detail || pressed)) ui.send('edit')
    pressed = false
  }
  for (const action of ['cancel', 'stop']) {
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

  ui.onState(state => {
    const { phase, editing, active, busy, question, transcript, resumeOnSubmit } = state
    const entering = editing && editor.hidden
    const paused = phase === 'paused' || phase === 'takeover'
    const prompt = question ? 'Your answer' : active ? 'Add a correction' : 'Ask Tomo'

    updateMark(state)
    pill.dataset.editing = String(editing)
    edit.hidden = editing
    edit.disabled = phase === 'listening' || phase === 'finishing'
    if (editing || edit.disabled) pressed = false
    element('stop').hidden = !editing || !(active || busy)
    element('cancel').hidden = !editing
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
    if (!(question || transcript || error || reply)) {
      if (!caption.classList.contains('visible')) return
      caption.classList.remove('visible')
      clear = setTimeout(() => {
        for (const box of caption.children) box.firstElementChild.textContent = ''
      }, 200)
      return
    }
    clearTimeout(clear)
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
