'use strict'

const bridge = window.accounts
const el = id => document.getElementById(id)
const field = el('key')
let status
let mode = 'view'

function keyButtons() {
  el('save').disabled = field.disabled || !field.value.trim()
  el('cancel-key').hidden = mode !== 'replace' && !field.value
}

function render() {
  const { chat, key, loading, saving, voice, shortcut, keyterms, error } = status
  el('loading').hidden = !loading
  el('settings').hidden = loading
  if (loading) return

  const pending = chat === 'pending'
  const signedIn = chat === 'signed-in' || chat === 'api-key'
  el('chat-status').classList.toggle('ready', signedIn)
  el('chat-status').textContent = {
    out: 'Signed out', pending: 'Signing in…', 'signed-in': 'Signed in', 'api-key': 'OpenAI API key'
  }[chat]
  el('chat-help').textContent = {
    out: 'Sign in through your browser to use your ChatGPT plan for tasks.',
    pending: 'Finish signing in through your browser, then return here.',
    'signed-in': 'Eligible requests use your ChatGPT plan. Manage usage in ChatGPT settings.',
    'api-key': 'Using API billing. Restart without --api-key to sign in with ChatGPT.'
  }[chat]
  el('login').hidden = chat !== 'out'
  el('login').disabled = saving
  el('cancel-login').hidden = !pending

  const local = status.backend === 'moonshine'
  el('eleven-section').hidden = local
  el('moonshine').hidden = !local
  el('moonshine-status').classList.toggle('ready', !status.voiceError)
  el('moonshine-status').textContent = status.voiceError ? 'Unavailable' : 'Ready'
  el('moonshine-help').textContent = status.voiceError ||
    'Audio stays on this device. Tomo sends submitted text and permitted screenshots to OpenAI.'

  const environment = key === 'environment'
  const hasKey = key !== 'none'
  const blocked = pending || saving
  el('key-status').classList.toggle('ready', hasKey && !saving)
  el('key-status').textContent = saving ? 'Updating…' : {
    none: 'No API key', stored: 'Key saved', session: 'Session only', environment: 'Environment key'
  }[key]
  const entry = !hasKey || mode === 'replace'
  el('key-help').textContent = entry ? 'Use an API key with Speech to Text access. Tomo stores it securely and checks it on first use.'
    : mode === 'remove' ? 'Remove this key from Tomo and turn off voice?'
    : environment ? 'Forget this key for this session to manage any saved key. Your environment stays unchanged.'
    : key === 'session' ? 'This key will be forgotten when you quit.'
    : 'Your API key is encrypted on this device.'
  el('entry').hidden = !entry
  field.disabled = blocked
  keyButtons()
  el('manage').hidden = !hasKey || mode !== 'view'
  el('replace').hidden = environment
  el('replace').disabled = el('remove').disabled = blocked
  el('remove').textContent = environment ? 'Forget for now' : 'Remove'
  el('confirm').hidden = mode !== 'remove'
  el('forget').disabled = blocked

  el('voice').disabled = blocked || (local ? !!status.voiceError : !hasKey) || mode !== 'view'
  el('voice').setAttribute('aria-checked', String(voice))
  el('shortcut').textContent = shortcut
  el('voice-help').textContent = local
    ? 'Review is on by default. Right-click Tomo and turn off review to send on release or start hands-free. Hands-free sends each turn automatically.'
    : 'Right-click Tomo for hands-free. ElevenLabs may bill for mic audio. Text goes to OpenAI on release by default or automatically in hands-free.'
  el('hints').textContent = !local && keyterms ? 'Vocabulary hints cost extra and appear in request URLs.' : ''
  el('help').textContent = pending ? 'Closing this window cancels sign-in.'
    : signedIn ? 'Close settings, focus your app, then click the logo to type.'
    : voice ? 'Sign in to use voice.' : 'Sign in to type. Voice is optional.'
  el('close').textContent = pending ? 'Cancel & close' : 'Done'
  el('error').textContent = local && error === status.voiceError ? '' : error
  if (el('error').textContent) el('error').scrollIntoView({ block: 'nearest' })
}

function reset() {
  mode = 'view'
  field.value = ''
}

bridge.onStatus(next => {
  if (next.key !== status?.key || next.saving || next.chat === 'pending') reset()
  status = next
  render()
})

el('login').onclick = () => {
  reset()
  bridge.signIn()
}
el('cancel-login').onclick = () => bridge.cancelLogin()
el('replace').onclick = () => {
  mode = 'replace'
  render()
  field.focus()
}
field.oninput = keyButtons
el('entry').onsubmit = event => {
  event.preventDefault()
  if (el('save').disabled) return
  bridge.saveKey()
  reset()
  render()
}
el('remove').onclick = () => {
  if (status.key === 'environment') return bridge.removeKey()
  mode = 'remove'
  render()
  el('keep').focus()
}
el('forget').onclick = () => {
  reset()
  bridge.removeKey()
}

function cancel() {
  reset()
  render()
  if (status.key === 'none') field.focus()
  else el('replace').focus()
}
el('keep').onclick = el('cancel-key').onclick = cancel
el('voice').onclick = () => bridge.voice(!status.voice)

function closeSettings() {
  reset()
  bridge.close()
}
el('close').onclick = closeSettings
window.addEventListener('pagehide', reset)
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.repeat || event.isComposing) return
  if (mode !== 'view' || field.value) cancel()
  else if (status?.chat === 'pending') bridge.cancelLogin()
  else closeSettings()
})
