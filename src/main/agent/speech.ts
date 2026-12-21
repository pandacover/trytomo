// Compare English letter and digit readings symmetrically so an exact spelling
// cannot win over a competing homophone.
const readings = [
  'b bee be', 'c see sea', 'd dee', 'e ee', 'f eff', 'g gee', 'h aitch', 'i eye',
  'j jay', 'k kay', 'l ell', 'm em', 'n en', 'o oh', 'p pee pea', 'q cue queue',
  'r are', 's ess', 't tea tee', 'u you ewe yew yu yoo', 'v vee', 'x ex', 'y why', 'z zee zed',
  '0 zero', '1 one won', '2 two too to', '3 three', '4 four for fore', '5 five',
  '6 six', '7 seven', '8 eight ate', '9 nine'
].map(group => group.split(' '))

function spokenKey(value: string, loose = false) {
  const text = value.normalize().trim().toLowerCase().replace(/[.!?,…]+$/, '').trimEnd()
  const words = text.split(/\s+/)
  return words.map(word => {
    if (!loose && words.length > 1 && /^(be|see|are|why|won|to|too|for|ate)$/.test(word)) return word
    const reading = readings.find(group => group.includes(word))
    if (reading) return reading[0]
    // Common name variants (John/Jon, Chris/Kris, Stephen/Steven) can veto
    // a match. Never use these lossy comparisons to suggest a name.
    if (loose) return word.replace(/([aeiou])h/g, '$1').replace(/chr/g, 'kr')
      .replace(/ph|v/g, 'f').replace(/([a-z])\1+/g, '$1')
    return word
  }).join(' ')
}

/** Compare the entire spoken reply to each offered label. Never rewrite the transcript. */
export function resolveSpeechChoice(transcript: string, choices: readonly string[]): string | undefined {
  const key = spokenKey(transcript)
  if (!key || key === 'stop' || key === 'pause') return
  const sound = spokenKey(transcript, true)
  const matches = choices.filter(choice => spokenKey(choice, true) === sound)
  const [match] = matches
  if (match && matches.length === 1 && spokenKey(match) === key) return match
}
