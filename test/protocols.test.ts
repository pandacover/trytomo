// attachment:// (src/main/protocols.ts): which bytes of a file a Range header asks for.
import { describe, expect, test } from 'bun:test'
import { byteRange } from '../src/main/services/Attachments'

describe('attachment:// ranges', () => {
  test('a range inside the file, open at either end, or cut to its size', () => {
    expect(byteRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 })
    expect(byteRange('bytes=100-', 1000)).toEqual({ start: 100, end: 999 })
    expect(byteRange('bytes=-50', 1000)).toEqual({ start: 950, end: 999 })
    expect(byteRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 })
    expect(byteRange('bytes=990-2000', 1000)).toEqual({ start: 990, end: 999 })
    expect(byteRange(' bytes=1-3 ', 1000)).toEqual({ start: 1, end: 3 })
  })

  test('no header, or one that is not a single byte range: the whole file', () => {
    expect(byteRange(null, 1000)).toBeNull()
    expect(byteRange('', 1000)).toBeNull()
    expect(byteRange('bytes=-', 1000)).toBeNull()
    expect(byteRange('bytes=0-1,5-9', 1000)).toBeNull()
    expect(byteRange('items=0-1', 1000)).toBeNull()
  })

  test('a range outside the file cannot be met', () => {
    expect(byteRange('bytes=1000-', 1000)).toBe('none')
    expect(byteRange('bytes=5-2', 1000)).toBe('none')
    expect(byteRange('bytes=0-', 0)).toBe('none')
    expect(byteRange('bytes=-0', 1000)).toBe('none')
  })
})
