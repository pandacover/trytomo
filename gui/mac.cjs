const { spawn } = require('node:child_process')
const { join } = require('node:path')

module.exports = function start(shortcut) {
  const { OPENAI_API_KEY, ...env } = process.env
  return spawn('/usr/bin/swift', ['-swift-version', '5', join(__dirname, 'mac.swift'), String(process.pid), shortcut],
    { stdio: 'pipe', env })
}
