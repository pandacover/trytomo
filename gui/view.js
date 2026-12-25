'use strict'

const ui = window.tomo
const element = id => document.getElementById(id)
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

if (ui.surface === 'pill') showPill()
else showOverlay()

function showPill() {
  const pill = element('pill')
  const edit = element('edit')
  const resume = element('resume')
  const draft = element('draft')
  const editor = element('editor')
  const submit = element('submit')
  const status = element('label')
  const updateMark = animateMark(element('mark'), reduced, (morph, { phase, levels, shortcut, question, handsFree }) => {
    const label = morph === 'logo' ? 'Tomo'
      : morph === 'processing' ? 'Processing'
      : morph === 'paused' ? 'Paused'
      : phase === 'waiting' ? 'Answer & resume' : levels.length ? 'Listening' : 'Opening mic'
    const message = handsFree && morph === 'processing' ? label + ' with mic on' : label
    if (status.textContent !== message) status.textContent = message
    const type = question ? 'Click to answer' : morph === 'paused' ? 'Type a correction' : 'Click to type'
    const hint = handsFree ? 'Say stop to pause' : phase === 'listening' || phase === 'finishing' ? 'Esc to cancel'
      : type + (shortcut ? ' or hold ' + shortcut + ' to speak' : '')
    const name = message + '. ' + hint + '. Right-click for task controls and Accounts'
    if (edit.getAttribute('aria-label') !== name) edit.setAttribute('aria-label', name)
  })

  // A press can outlive its control. A double-click on Resume can also
  // land on Edit as work starts. Assistive clicks have detail zero.
  let resumeId, pressed, resumed = false
  pill.onmousedown = event => {
    // A new click sequence can start in the gap while the triangle appears.
    if (event.detail === 1) resumed = false
  }
  for (const button of [edit, resume]) {
    button.onpointerdown = () => { pressed = button.disabled ? undefined : button }
    button.onpointercancel = () => { pressed = undefined }
    button.onclick = event => {
      const valid = !event.detail || pressed === button
      pressed = undefined
      if (!valid || button.hidden || button.disabled) return
      if (event.detail > 1 && resumed) return
      resumed = button === resume && event.detail > 0
      if (button === edit) ui.send('edit')
      else ui.send('resume', resumeId)
    }
  }
  // Space activates a native button on release, possibly on a later pause.
  resume.onkeydown = event => {
    if (event.repeat) event.preventDefault()
    else if (event.key === ' ') pressed = resume
  }
  resume.onkeyup = event => {
    if (event.key === ' ' && pressed !== resume) event.preventDefault()
  }
  for (const action of ['cancel', 'stop', 'end-listening']) {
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
    const { phase, editing, active, busy, question, transcript, resumeOnSubmit, handsFree } = state
    const entering = editing && editor.hidden
    const paused = phase === 'paused' || phase === 'takeover'
    const prompt = question ? 'Your answer' : active ? 'Add a correction' : 'Ask Tomo'

    updateMark(state)
    pill.dataset.editing = String(editing)
    pill.dataset.paused = String(paused && !editing)
    element('listening').hidden = !handsFree
    if (handsFree) {
      const mic = element('mic')
      const message = state.levels.length ? 'Mic on' : 'Opening mic'
      if (mic.textContent !== message) mic.textContent = message
    }
    edit.hidden = editing
    edit.disabled = !!handsFree || phase === 'listening' || phase === 'finishing'
    if (editing || pressed === edit && edit.disabled || pressed === resume && resumeId !== state.resumeId) pressed = undefined
    resumeId = state.resumeId
    resume.disabled = !resumeId
    resume.hidden = editing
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
  let showing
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

  ui.onState(({ question, questionVersion, transcript, error, reply }) => {
    if (questionVersion !== showing) {
      showing = questionVersion
      // Let the updated caption paint before marking the microphone stream.
      // Level ticks for the same question must not restart the acknowledgement.
      if (showing) requestAnimationFrame(() => requestAnimationFrame(() => {
        if (showing === questionVersion) ui.send('question-shown', questionVersion)
      }))
    }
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
