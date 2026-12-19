// Tiny 5×7 bitmap alphabet, independent of platform fonts and display services.
// Columns run from left to right, least significant bit at the top.
const glyphs: Record<string, number[]> = {
  A: [126, 9, 9, 9, 126], B: [127, 73, 73, 73, 54], C: [62, 65, 65, 65, 34],
  D: [127, 65, 65, 34, 28], E: [127, 73, 73, 73, 65], F: [127, 9, 9, 9, 1],
  G: [62, 65, 73, 73, 122], H: [127, 8, 8, 8, 127], I: [65, 65, 127, 65, 65],
  J: [32, 64, 64, 64, 63], K: [127, 8, 20, 34, 65], L: [127, 64, 64, 64, 64],
  M: [127, 2, 12, 2, 127], N: [127, 4, 8, 16, 127], O: [62, 65, 65, 65, 62],
  P: [127, 9, 9, 9, 6], Q: [62, 65, 81, 33, 94], R: [127, 9, 25, 41, 70],
  S: [38, 73, 73, 73, 50], T: [1, 1, 127, 1, 1], U: [63, 64, 64, 64, 63],
  V: [31, 32, 64, 32, 31], W: [63, 64, 56, 64, 63], X: [99, 20, 8, 20, 99],
  Y: [3, 4, 120, 4, 3], Z: [97, 81, 73, 69, 67],
  ' ': [], '-': [8, 8, 8, 8, 8], '+': [8, 8, 62, 8, 8], '?': [2, 1, 89, 9, 6]
}

export function label(pixels: Buffer, width: number, x: number, y: number, text: string, color = 0, scale = 3) {
  for (const char of text) {
    const columns = glyphs[char] ?? glyphs['?']!
    for (const [i, column] of columns.entries()) {
      for (let j = 0; j < 7 * scale; j++) {
        const offset = (y + j) * width + x + i * scale
        if (column & (1 << Math.floor(j / scale))) pixels.fill(color, offset, offset + scale)
      }
    }
    x += 6 * scale
  }
}
