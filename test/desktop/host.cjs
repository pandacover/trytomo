// A separate application process, so the native adapter can target it.
const { app, BrowserWindow, session } = require('electron')
const { join } = require('node:path')
const { writeFileSync, existsSync } = require('node:fs')
const [root, title, scenario] = process.argv.slice(-3)
app.setPath('userData', root)
app.commandLine.appendSwitch('force-renderer-accessibility')
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (_, cb) => cb({ cancel: true }))
  const win = new BrowserWindow({ title, width: 1100, height: 750, show: false, autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  win.on('page-title-updated', event => event.preventDefault())
  await win.loadFile(join(root, scenario + '.html'))
  win.show()
  win.focus()
  const deadline = Date.now() + 30000
  while (!win.isDestroyed() && Date.now() < deadline) {
    if (await win.webContents.executeJavaScript('typeof window.score === "function"')) {
      writeFileSync(join(root, 'ready'), '1')
      break
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  while (!win.isDestroyed() && Date.now() < deadline) {
    if (existsSync(join(root, 'finish'))) {
      const score = await win.webContents.executeJavaScript('window.score()')
      writeFileSync(join(root, 'result'), JSON.stringify(score))
      return
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw Error('No result')
}).then(() => app.exit(0), () => app.exit(1))
