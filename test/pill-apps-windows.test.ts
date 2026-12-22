import { expect, test } from 'bun:test'
import { parseStartApps, requestWindowsApp } from '../src/main/pill/apps/windows'

test('Windows pairs display names with Start identities including packaged and desktop apps', () => {
  expect(parseStartApps('[]')).toEqual([])
  expect(parseStartApps('[{"Name":"Excalidraw","AppID":"Chrome._crx_example"}]\r\n'))
    .toEqual([{ name: 'Excalidraw', id: 'Chrome._crx_example' }])
  const names = ['Excel', 'Café "Beta"', '编辑器', 'Sketch & Draw', "Tomo\'s ($draft)"]
  const ids = ['Microsoft.Office.Excel', 'Contoso_SomePackage!App', 'Editor', 'Sketch', 'Tomo']
  const apps = names.map((Name, i) => ({ Name, AppID: ids[i] }))
  expect(parseStartApps(JSON.stringify(apps))).toEqual(apps.map(app => ({ name: app.Name, id: app.AppID! })))
})

test('Windows app discovery discards invalid or incomplete output without revealing its contents', () => {
  for (const invalid of ['', '["Private', '"Private"', '[{"Name":"Private"}]', '[{"Name":"Private","AppID":2}]', '[null]']) {
    expect(() => parseStartApps(invalid)).toThrow(/^Windows app discovery unavailable\.$/)
  }
})

test('Windows activation sends only an opaque ID on stdin with fixed non-blocking script text', async () => {
  const requests: string[] = []
  const scripts = new Set<string>()
  const signal = new AbortController().signal
  const run = async (script: string, input?: string, received?: AbortSignal) => {
    expect(received).toBe(signal)
    scripts.add(script)
    requests.push(input!)
    return ''
  }
  const ids = ['Chrome', 'Firefox', '308046B0AF4A39CB', 'Example_123!App',
    String.raw`{6D809377-6AF0-444B-8957-A3773F02200E}\Some Folder\App.exe`]
  for (const id of ids) await requestWindowsApp(id, signal, run)
  expect(requests).toEqual(ids.map(id => id + '\n'))
  expect(scripts.size).toBe(1)
  const script = [...scripts][0]!
  for (const id of ids) expect(script).not.toContain(id)
  expect(script).toContain('shell:AppsFolder\\')
  expect(script).toContain('UseShellExecute = $true')
  expect(script).not.toContain('WaitForExit')
})

test('Windows rejects paths, URLs, traversal, control characters and aborts before dispatch', async () => {
  let calls = 0
  const run = async () => { calls++; return '' }
  for (const id of ['', 'C:\\Windows\\App.exe', '\\\\host\\share', 'shell:AppsFolder', 'https://example.test',
    'App\\file.exe', 'anything --run', 'App\\..\\x', 'App\\.. \\x', 'abc\nApp', 'name" /flag', '/select,thing']) {
    expect(parseStartApps(JSON.stringify([{ Name: 'Editor', AppID: id }]))).toEqual([])
    await expect(requestWindowsApp(id, new AbortController().signal, run)).rejects.toThrow()
  }
  await expect(requestWindowsApp('Editor', AbortSignal.abort(), run)).rejects.toThrow()
  expect(calls).toBe(0)
})
