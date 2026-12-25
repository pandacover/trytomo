import { rgbScreen } from './visual-screen'

export const trigger = { x: 270, y: 130 }

/** Synthetic toolbar tooltip or a translucent lower-center system status tile. */
export function overlayScreen(kind?: 'tooltip' | 'status', smallTarget?: number) {
  return rgbScreen(1440, 810, (row, y) => {
    row.fill(255)
    if (smallTarget !== undefined && y >= 360 && y < 372)
      row.fill(30, smallTarget * 3, (smallTarget + 12) * 3)
    if (kind === 'tooltip' && y >= 146 && y < 166) {
      row.fill(35, 230 * 3, 310 * 3)
      if (y >= 151 && y < 161)
        for (let x = 235; x < 305; x += 5) row.fill(235, x * 3, (x + 2) * 3)
    }
    if (kind === 'status' && y >= 550 && y < 665) {
      const v = y - 550
      const inset = Math.max(0, 12 - Math.min(v, 114 - v))
      row.fill(159, (663 + inset) * 3, (777 - inset) * 3)
      // A light crossed microphone inside the tile.
      if (v >= 25 && v < 66) row.fill(255, 709 * 3, 731 * 3)
      if (v >= 51 && v < 75) {
        row.fill(255, 697 * 3, 703 * 3)
        row.fill(255, 737 * 3, 743 * 3)
      }
      if (v >= 75 && v < 81) row.fill(255, 697 * 3, 743 * 3)
      if (v >= 81 && v < 92) row.fill(255, 717 * 3, 723 * 3)
      if (v >= 23 && v < 91) row.fill(255, (683 + v - 23) * 3, (689 + v - 23) * 3)
    }
  })
}
