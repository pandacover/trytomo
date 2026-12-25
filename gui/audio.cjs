// A trusted local gesture and the matching host command must both arrive
// before opening a microphone. Neither can authorize the other mode.
module.exports = function microphone(contents, send, url) {
  let grant
  let current
  const active = (sender, permission, details) =>
    sender === contents && !!current && !current.ending && permission === 'media' && details.isMainFrame &&
    contents.getURL() === url && (!details.requestingUrl || details.requestingUrl === url)
  contents.session.setPermissionCheckHandler((sender, permission, origin, details) =>
    active(sender, permission, details) && details.mediaType === 'audio')
  contents.session.setPermissionRequestHandler((sender, permission, callback, details) =>
    callback(active(sender, permission, details) && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'))

  function stop(cancel) {
    grant = undefined
    if (!current || current.ending && !cancel) return
    if (!contents.isDestroyed()) contents.send('capture', cancel ? 'cancel' : 'end', current.token)
    if (cancel) current = undefined
    else current.ending = true
  }

  return {
    get available() { return !grant && !current },
    get handsFree() { return grant === 'listen' || current?.mode === 'listen' },
    edge(event) {
      if (event === 'listen' || event === 'down') {
        if (this.available) grant = event === 'listen' ? 'listen' : 'start'
      } else if (event === 'up') stop(false)
      else if (['stop', 'pause', 'cancel', 'quit', 'done', 'end-listening'].includes(event)) stop(true)
    },
    command(command, token) {
      if (command === 'start' || command === 'listen') {
        if (grant !== command || current) return send({ action: 'drained', token })
        grant = undefined
        current = { token, mode: command, ending: false }
        contents.send('capture', 'start', token)
      } else if (current?.token === token) stop(command === 'cancel')
    },
    receive(event, token, data, questionVersion) {
      if (!current || current.token !== token || event.sender !== contents || event.senderFrame !== contents.mainFrame) return
      if (data === 'mic-error') {
        stop(true)
        send({ action: data, token, text: 'Check microphone access for Electron and the default input device, then try again.' })
      } else if (data === 'drained' && current.ending) {
        current = undefined
        send({ action: data, token })
      } else if (data instanceof ArrayBuffer) {
        const frame = { action: 'pcm', token, data: Buffer.from(data).toString('base64') }
        if (current.mode === 'listen' && Number.isSafeInteger(questionVersion) && questionVersion >= 0)
          frame.questionVersion = questionVersion
        send(frame)
      }
    }
  }
}
