// Runs in a disposable sandboxed renderer, with no network or file access.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { Excalidraw } from '@excalidraw/excalidraw'

createRoot(document.querySelector('main')).render(
  <Excalidraw excalidrawAPI={api => {
    // Independent readback only. The test must use native input for edits.
    window.score = () => {
      const elements = api.getSceneElements()
      const [e] = elements
      const state = api.getAppState()
      const rectangle = elements.length === 1 && e.type === 'rectangle'
      const blue = rectangle && e.strokeColor.toLowerCase() === '#1971c2'
      const centered = rectangle && Math.abs(e.x + e.width / 2 + state.scrollX - state.width / 2) < 40 &&
        Math.abs(e.y + e.height / 2 + state.scrollY - state.height / 2) < 40
      return { count: elements.length, rectangle, blue, centered, success: blue && centered }
    }
  }} />
)
