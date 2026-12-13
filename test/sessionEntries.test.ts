import { expect, test } from 'bun:test'
import { appendFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readEntries } from '../src/main/agent/runtime/sessions'
import { useTempDirs } from './kit'

const { tempDir } = useTempDirs('tomo-entries-')
const fileIn = () => join(tempDir(), 's.jsonl')
const entry = (uuid: string) => JSON.stringify({ uuid, parentUuid: null, kind: 'user', items: [], cost: 0, at: '' })
const ids = (file: string) => readEntries(file).map((e) => e.uuid)

test('sees appended entries, and a half-written line once it is finished', () => {
  const file = fileIn()
  expect(ids(file)).toEqual([])
  writeFileSync(file, entry('a') + '\n')
  readEntries(file).push(JSON.parse(entry('z'))) // Mutating a returned array must not change the cache.
  expect(ids(file)).toEqual(['a'])
  appendFileSync(file, entry('b') + '\n')
  expect(ids(file)).toEqual(['a', 'b'])
  const c = entry('c')
  appendFileSync(file, c.slice(0, 10))
  expect(ids(file)).toEqual(['a', 'b'])
  appendFileSync(file, c.slice(10) + '\n' + entry('d') + '\n')
  expect(ids(file)).toEqual(['a', 'b', 'c', 'd'])
})

test('a last line with no newline still counts, as before', () => {
  const file = fileIn()
  writeFileSync(file, entry('a') + '\n' + entry('b'))
  expect(ids(file)).toEqual(['a', 'b'])
  appendFileSync(file, '\n' + entry('c') + '\n')
  expect(ids(file)).toEqual(['a', 'b', 'c'])
})

test('a file rewritten shorter or removed is read again', () => {
  const file = fileIn()
  writeFileSync(file, entry('a') + '\n' + entry('b') + '\n')
  expect(ids(file)).toEqual(['a', 'b'])
  writeFileSync(file, entry('x') + '\n')
  expect(ids(file)).toEqual(['x'])
  rmSync(file)
  expect(ids(file)).toEqual([])
})
