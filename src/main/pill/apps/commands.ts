import type { AppTarget } from './index'

export interface LocalApps {
  targets: readonly AppTarget[]
  launch(target: AppTarget, signal: AbortSignal): Promise<void>
  early?: boolean
}

export interface LaunchCommand {
  target: AppTarget
  linked: boolean
  remainder: string
}

const normalize = (value: string) => value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()
const veto = /\b(?:no|not|never|nevermind|don['’]?t|cancel|stop|pause|wait|actually|instead|sorry|rather|unless|if|before|after|until|when|except|or|uninstall|installer|uninstaller|remove|setup)\b/iu

// Only a standalone, literal opening clause is eligible. Pronunciation guesses,
// ambiguous labels and qualified requests stay with the ordinary task path.
export function launchCommand(text: string, apps: LocalApps): LaunchCommand | undefined {
  if (/[\r\n?;"`]/u.test(text) || veto.test(text)) return
  const match = /^(?:please,?\s+)?(?:open|launch|start)\s+(.+)$/iu.exec(text.trim().replace(/[.!]+$/u, ''))
  if (!match) return
  const body = match[1]!
  const link = /,?\s+(?:and(?:\s+then)?|then)(?:\s+|$)/iu.exec(body)
  const name = normalize(link ? body.slice(0, link.index) : body)
  if (!name || /[,:/\\]/u.test(name)) return
  const remainder = link ? body.slice(link.index + link[0].length).trim() : ''
  let target: AppTarget | undefined
  for (const app of apps.targets) {
    const candidate = normalize(app.name)
    if (candidate === name) {
      if (target) return
      target = app
    } else if (link && candidate.startsWith(name + ' ') && /^\s+(?:and|then)\b/u.test(candidate.slice(name.length))) {
      // "Open Books and Music" can itself be the name of an indexed app.
      return
    }
  }
  if (target) return { target, linked: !!link, remainder }
}
