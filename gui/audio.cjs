// Native edges arrive independently of the host's decision to accept the
// gesture. Require both before opening a microphone, and stop on either edge.
module.exports = function microphone(contents, send, url) {
  let held = false
  let current
  const active = (sender, permission, details) =>
    sender === contents && held && !!current && permission === 'media' && details.isMainFrame &&
    contents.getURL() === url && (!details.requestingUrl || details.requestingUrl === url)
  contents.session.setPermissionCheckHandler((sender, permission, origin, details) =>
    active(sender, permission, details) && details.mediaType === 'audio')
  contents.session.setPermissionRequestHandler((sender, permission, callback, details) =>
    callback(active(sender, permission, details) && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio'))

  function stop(cancel) {
    held = false
    if (!current || current.ending && !cancel) return
    if (!contents.isDestroyed()) contents.send('capture', cancel ? 'cancel' : 'end', current.token)
    if (cancel) current = undefined
    else current.ending = true
  }

  return {
    edge(event) {
      if (event === 'down') held = true
      else if (event === 'up') stop(false)
      else if (['stop', 'pause', 'cancel', 'quit', 'done'].includes(event)) stop(true)
    },
    command(command, token) {
      if (command === 'start') {
        if (!held) return send({ action: 'drained', token })
        current = { token, ending: false }
        contents.send('capture', 'start', token)
      } else if (current?.token === token) stop(command === 'cancel')
    },
    receive(event, token, data) {
      if (!current || current.token !== token || event.sender !== contents || event.senderFrame !== contents.mainFrame) return
      if (data === 'mic-error') {
        stop(true)
        send({ action: data, token, text: 'Check microphone access for Electron and the default input device, then try again.' })
      } else if (data === 'drained' && current.ending) {
        current = undefined
        send({ action: data, token })
      } else if (data instanceof ArrayBuffer) {
        send({ action: 'pcm', token, data: Buffer.from(data).toString('base64') })
      }
    }
  }
}
