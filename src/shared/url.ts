/**
 * What typed into an address bar (or given to the browser by a bot) means: a web address as it is,
 * a bare host with https in front (http for localhost), anything else a web search.
 */
export const normalizeUrl = (input: string): string => {
  const s = input.trim()
  if (/^https?:\/\//i.test(s)) return s
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#].*)?$/.test(s) || /^localhost(:\d+)?([/?#].*)?$/.test(s)) return `https://${s}`.replace('https://localhost', 'http://localhost')
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`
}
