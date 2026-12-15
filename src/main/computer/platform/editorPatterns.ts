// Keep these anchored patterns compatible with JS (AX), .NET (UIA) and
// Python (AT-SPI). Each native resolver checks the same color semantics.
export const swatchPattern = /^(?:#[0-9a-f]{6}|transparent)$/i
export const pickerPattern = /^(?:(?:background|foreground|stroke|fill|line|text)(?: colou?r)?|colou?r)$/i
export const canvasPattern = /^(?:drawing canvas|whiteboard|zeichenfläche)$/i
