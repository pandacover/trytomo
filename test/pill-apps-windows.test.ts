import { expect, test } from 'bun:test'
import { parseStartApps } from '../src/main/pill/apps/windows'

test('Windows app discovery reads JSON arrays of display names even for a single entry', () => {
  expect(parseStartApps('[]')).toEqual([])
  expect(parseStartApps('["Excalidraw"]\r\n')).toEqual(['Excalidraw'])
  const names = ['Excel', 'Café "Beta"', '编辑器', 'Sketch & Draw', "Tomo's ($draft)"]
  expect(parseStartApps(JSON.stringify(names))).toEqual(names)
})

test('Windows app discovery discards invalid or incomplete output without revealing its contents', () => {
  for (const invalid of ['', '["Private', '"Private"', '[{"Name":"Private","AppID":"id"}]', '["Private",null]']) {
    expect(() => parseStartApps(invalid)).toThrow(/^Windows app discovery unavailable\.$/)
  }
})
