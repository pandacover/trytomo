const { contextBridge, ipcRenderer } = require('electron')

// Keep the raw IPC event and the key submission in this isolated context.
contextBridge.exposeInMainWorld('accounts', {
  onStatus(callback) { ipcRenderer.on('accounts', (_, status) => callback(status)) },
  signIn() { ipcRenderer.send('account', 'sign-in') },
  cancelLogin() { ipcRenderer.send('account', 'cancel-login') },
  saveKey() {
    const field = document.getElementById('key')
    const key = field.value.trim()
    field.value = ''
    if (key) ipcRenderer.send('account', 'save-key', key)
  },
  removeKey() { ipcRenderer.send('account', 'remove-key') },
  voice(enabled) { ipcRenderer.send('account', enabled ? 'voice-on' : 'voice-off') },
  close() { ipcRenderer.send('account', 'close') }
})
