'use strict'

// pandacover/singularity, apps/landing/public/favicon.svg (937c1a9).
// Each face runs from (x, 6.5) to (x + 6, 12.5). Preserve the original
// bottom coordinates, including the slightly steeper third edge.
const faces = [[6, 19.5, 25.5], [13, 15.3, 21.3], [20, 11.1, 17.2]]

function markPath(split, heights) {
  const mix = (a, b) => a + (b - a) * split
  let d = ''
  for (const [index, [x, left, right]] of faces.entries()) {
    if (!split) {
      d += `M${x} 6.5L${x + 6} 12.5L${x + 6} ${right}L${x} ${left}Z`
      continue
    }
    // Bisect each face vertically. As the halves separate, straighten their
    // sloping ends and curve them into caps around a common center line.
    for (const side of [0, 1]) {
      const i = index * 2 + side
      const start = x + 3 * side
      const end = 7 * i - 3.5
      const a = mix(start, end)
      const b = mix(start + 3, end + 4)
      const top = 6.5 + 3 * side
      const middle = (left + right) / 2
      const t0 = mix(top, 16 - heights[i])
      const t1 = mix(top + 3, 16 - heights[i])
      const b0 = mix(side ? middle : left, 16 + heights[i])
      const b1 = mix(side ? right : middle, 16 + heights[i])
      // A cubic with both controls raised 8/3 peaks two units above its ends.
      const r = split * 8 / 3
      d += `M${a} ${t0}C${a} ${t0 - r} ${b} ${t1 - r} ${b} ${t1}L${b} ${b1}C${b} ${b1 + r} ${a} ${b0 + r} ${a} ${b0}Z`
    }
  }
  return d
}

function animateMark(path, reduced, onRest) {
  const base = [0.5, 2, 3.5, 2, 2.5, 0.5]
  let heights = base
  let target = base
  let split = 0
  let listening = false
  let previous
  let frame

  function draw(now) {
    const elapsed = Math.max(0, now - previous)
    previous = now
    split = reduced.matches ? Number(listening)
      : Math.max(0, Math.min(1, split + (listening ? 1 : -1) * elapsed / 240))
    const blend = 1 - Math.exp(-elapsed / 35)
    heights = reduced.matches ? target : heights.map((height, i) => Math.abs(target[i] - height) < .05
      ? target[i] : height + (target[i] - height) * blend)
    path.setAttribute('d', markPath(split * split * (3 - 2 * split), heights))
    frame = split !== Number(listening) || listening && heights.some((height, i) => height !== target[i])
      ? requestAnimationFrame(draw) : undefined
    if (!split && !listening) onRest()
  }

  path.setAttribute('d', markPath(0, base))
  return levels => {
    if (!levels && !listening) return split
    listening = !!levels
    // Six recent 100 ms RMS samples. The newest is near the center so the
    // first sound is visible immediately. Taper both ends of the wave.
    if (levels) target = [5, 3, 1, 2, 4, 6].map((age, i) =>
      base[i] + [5, 9, 11, 10, 7, 5][i] * Math.sqrt(levels.at(-age) ?? 0))
    if (frame === undefined) {
      previous = performance.now()
      frame = requestAnimationFrame(draw)
    }
    return split
  }
}
