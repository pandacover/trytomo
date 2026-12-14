import type { Bot } from '@shared/types'

// Resolve only addressing at the start of a draft. Quoted names and email addresses in
// the body never wake bots. Bound all work here because drafts can include pasted code.
export const mentions = (text: string, members: Bot[], picks: readonly string[]) => {
  const prefix = text.slice(0, 1024)
  const recipients: Bot[] = []
  let at = prefix.search(/\S/)
  while (at >= 0 && prefix[at] === '@' && recipients.length < members.length) {
    const rest = prefix.slice(at + 1).toLowerCase()
    const matches = members.filter((b) => rest.startsWith(b.name.toLowerCase()) && /[\s,:]/.test(rest[b.name.length] ?? ''))
    const longest = Math.max(...matches.map((b) => b.name.length))
    const exact = matches.filter((b) => b.name.length === longest)
    const bot = exact.length === 1 ? exact[0] : exact.find((b) => b.id === picks[recipients.length])
    if (!bot || recipients.includes(bot)) {
      const choices = members.filter((b) => !recipients.includes(b) &&
        (b.name.toLowerCase().includes(rest) || matches.includes(b)))
      return { recipients, choices, at, end: at + 1 + (matches.length ? longest : rest.length) }
    }
    recipients.push(bot)
    at += 1 + bot.name.length
    while (at < prefix.length && /[\s,:]/.test(prefix[at]!)) at++
  }
  return { recipients, choices: [], at: -1, end: 0 }
}

// Display names anywhere in the conversation. Only mentions() above controls delivery.
export const mentionPattern = (members: readonly Pick<Bot, 'name'>[]) => {
  const names = [...new Set(members.map((b) => b.name).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!names.length) return null
  // Keep email addresses, URLs and longer usernames intact. Allow punctuation after a name.
  return new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_@./+-])@(?:${names.join('|')})(?![\p{L}\p{M}\p{N}_@-]|\.[\p{L}\p{N}])`, 'giu')
}

export const mentionOffsets = (text: string, pattern: RegExp | null) => {
  const matches: { start: number; end: number }[] = []
  if (!pattern || !text.includes('@')) return matches
  for (const match of text.matchAll(pattern)) {
    matches.push({ start: match.index, end: match.index + match[0].length })
    if (matches.length === 256) break
  }
  return matches
}
