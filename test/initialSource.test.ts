import { expect, test } from 'bun:test'
import { initialSource } from '../src/main/agent/initialObservation'

test('a worker can use the open browser form or the current page', () => {
  expect(initialSource('In the open browser form, enter Spring in Subject. Do not submit.')).toBe('browser')
  expect(initialSource('Fill the open web form.')).toBe('browser')
  expect(initialSource('Summarize this page.')).toBe('browser')
  expect(initialSource('Read the selected tab.')).toBe('browser')
})

test('a screen question or active app request selects the desktop', () => {
  expect(initialSource('What’s on my screen?')).toBe('computer')
  expect(initialSource('Inspect the current screen.')).toBe('computer')
  expect(initialSource('Find the next match in the open document.')).toBe('computer')
})

for (const task of [
  'What is 21 plus 34? Reply with just the number.',
  'Press Tab.',
  'Open a new browser tab.',
  'Open a new tab and find a weather forecast.',
  'Open a new browser tab and find the browser settings.',
  'Inspect this page and the active window.',
  'Show me how to click a button on this page.',
  'Walk me through the steps to edit the active document.',
  'Don’t inspect my screen.',
  'Do not click anything on my screen.',
  'Do not read the current browser tab.',
  'Find the answer without using the browser.',
  'Translate “read this page” into French.'
]) test('leave observation on demand for ' + task, () => {
  expect(initialSource(task)).toBeUndefined()
})
