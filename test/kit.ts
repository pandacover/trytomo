import { afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const useTempDirs = (prefix: string) => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }
  return { tempDir }
}

// Compare nested tool schemas independently of Zod's generated definition names.
export function wireParameters(body: Record<string, any>, name: string) {
  const tool = body.tools.find((t: { name: string }) => t.name === name)
  if (tool?.strict !== true) throw new Error('Expected strict tool ' + name)
  const { $defs, ...parameters } = tool.parameters
  return JSON.parse(JSON.stringify(parameters, (_, value) =>
    value?.$ref ? $defs[value.$ref.slice('#/$defs/'.length)] : value))
}
