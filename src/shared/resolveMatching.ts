// The app guide needs a named editor. The narrower workflow also needs a review deliverable.
// An explicit switch can disambiguate two editors. Other mixed targets stay out of automation.
const otherEditor = /\b(?:premiere|final cut|fcpx?|capcut|avid|media composer|kdenlive|vegas|imovie)\b/i
const resolveApp = /\b(?:davinci|da\s+vinci\s+resolve|(?:in|using|with|from|open|launch|use|on)\s+resolve|resolve\s+(?:studio|project|timeline|media pool|cut page|edit page|fusion|fairlight|colou?r grading|deliver|export|render|review copy))\b/i
const switchToResolve = /\b(?:switch|move|switching|moving)\s+(?:from\s+[^,.!?]{1,50}\s+)?to\s+(?:da\s?vinci\s+)?resolve\b/i
const excluded = /\b(?:masters?|mastering|proxy|proxies|individual clips?|publish|upload|post to|review comments?|review link)\b/i
const negative = /\b(?:do not|don't|don’t|never|avoid|instead of|rather than)\s+(?:use |using |open |render |export )?(?:da\s?vinci|resolve|render|export)\b/i
const reviewFile = /\b(?:review|preview) (?:copy|file|video|export|cut|version|render)\b/i
const delivery = /\b(?:render|export|make|create|queue|generate|produce|save)\b[\s\S]{0,200}\b(?:review|preview|feedback)\b/i

const targetsResolve = (text: string) => {
  if (negative.test(text) || /\bleonardo da\s?vinci\b/i.test(text)) return false
  const change = switchToResolve.exec(text)
  if (change) return !otherEditor.test(text.slice(change.index + change[0].length))
  return !otherEditor.test(text) && resolveApp.test(text)
}

// An explicit app request can be about any feature, including ones absent from the
// handbook. Only inherit context for editing-related follow-ups in the same topic.
const editing = /\b(?:project|timeline|media|bins?|import|proxy|proxies|footage|clips?|shots?|cut|trim|ripple|slip|edit|zoom|fade|retime|stabili[sz]e|transitions?|titles?|keyframes?|multicam|sync|relink|subtitles?|captions?|srt|fusion|fairlight|nodes?|track(?:ing)?|grade|grading|colou?r|lut|scopes?|audio|dialogue|music|mix|loudness|render|export|delivery|deliver|review copy)\b/i

export const matchesResolveGuide = (text: string, previous = '') => {
  if (!text.trim() || negative.test(text) || /\b(?:list|show|browse) (?:my |saved |the )?(?:davinci )?resolve skills\b/i.test(text)) return false
  if (resolveApp.test(text) || otherEditor.test(text) || switchToResolve.test(text)) return targetsResolve(text)
  if (/^resolve\s*[:—-]/i.test(text.trim())) return true
  return editing.test(text) && targetsResolve(previous)
}

export const matchesResolveReview = (text: string, previous = '') => {
  if (excluded.test(text) || negative.test(text)) return false
  if (!reviewFile.test(text) && !delivery.test(text)) return false
  if (resolveApp.test(text) || otherEditor.test(text) || switchToResolve.test(text)) return targetsResolve(text)
  return targetsResolve(previous)
}
