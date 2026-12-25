const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('tomo', {
  surface: process.argv.includes('--overlay') ? 'overlay' : 'pill',
  onState(callback) { ipcRenderer.on('state', (_, state) => callback(state)) },
  send(action, text) { ipcRenderer.send('action', action, text) }
})

// Capture stays in the isolated preload. The page has no microphone controls
// or access to audio bytes. Main authorizes each hold or listening session.
if (process.argv.includes('--pill')) {
  let current
  let questionVersion = 0

  function markQuestion(job) {
    const latency = job.stream?.getTracks()[0]?.getSettings?.().latency
    const inputFrames = questionVersion && Number.isFinite(latency) && latency > 0
      ? Math.ceil(latency * job.context.sampleRate) : 0
    job.node.port.postMessage({ questionVersion, inputFrames })
  }

  ipcRenderer.on('question-version', (_, version) => {
    questionVersion = version
    if (current?.node) markQuestion(current)
  })

  function stopTracks(job) {
    for (const track of job.stream?.getTracks() ?? []) track.stop()
    job.stream = null
  }

  function finish(job, result) {
    if (current !== job) return
    current = undefined
    clearTimeout(job.timeout)
    stopTracks(job)
    job.node?.port.close()
    job.node?.disconnect()
    job.context?.close().catch(() => {})
    if (result) ipcRenderer.send('audio', job.token, result)
  }

  async function openMic(job, fail) {
    job.stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: { channelCount: 1 } })
    // A permission prompt may outlive release, cancellation or a worklet failure.
    if (current !== job) return stopTracks(job)
    for (const track of job.stream.getTracks()) track.onended = fail
  }

  async function start(job) {
    const fail = () => finish(job, 'mic-error')
    try {
      // Load the processor while the device opens to reduce lost speech at onset.
      const context = job.context = new AudioContext({ sampleRate: 16000 })
      await Promise.all([context.resume(), context.audioWorklet.addModule('./audio-worklet.js'), openMic(job, fail)])
      if (current !== job) return
      const node = job.node = new AudioWorkletNode(context, 'pill-microphone', {
        channelCount: 1, channelCountMode: 'explicit', numberOfOutputs: 0
      })
      node.onprocessorerror = fail
      let owner = 0
      node.port.onmessage = ({ data }) => {
        if (current !== job) return
        if (data === null) finish(job, 'drained')
        else if (typeof data === 'number') owner = data
        else ipcRenderer.send('audio', job.token, data, owner)
      }
      if (questionVersion) markQuestion(job)
      context.createMediaStreamSource(job.stream).connect(node)
    } catch { fail() }
  }

  ipcRenderer.on('capture', (_, command, token) => {
    if (command === 'start') {
      if (current) finish(current)
      current = { token }
      void start(current)
    } else if (current?.token === token) {
      const job = current
      if (command === 'cancel') return finish(job)
      stopTracks(job)
      if (!job.node) return finish(job, 'drained')
      job.node.port.postMessage('flush')
      job.timeout = setTimeout(() => finish(job, 'mic-error'), 1000)
    }
  })
  window.addEventListener('pagehide', () => { if (current) finish(current) })
}
