// Electron screen bounds and native safe insets are already device-independent.
module.exports = function bounds({ bounds: b, workArea }, inset, size) {
  const top = Math.max(b.y + inset, workArea.y)
  const center = (width, height, y) => ({
    x: b.x + Math.round((b.width - width) / 2), y: Math.round(y), width, height
  })
  return {
    pill: center(Math.min(size.width, b.width - 16), size.height, top + (inset ? 0 : 6)),
    overlay: center(Math.min(b.width - 32, 760), Math.round(b.height / 2), b.y + b.height * 0.17)
  }
}
