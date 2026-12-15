const markers = /[&\u00ad\u200b-\u200f\u2060\ufeff]/g
const compactWhitespace = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Compare accessible labels without keyboard mnemonics or invisible separators.
 * Keep case and bidi overrides intact for display and approval validation. */
export const normalizeLabel = (name: string) => compactWhitespace(name.normalize('NFKC').replace(markers, ''))

// Each marker can occur inside a word, between words or at the edge of a
// command. Use & for all of them so each occurrence can match independently.
const commands = (terms: string) => terms.split('|').map(term =>
  term.split(' ').map(word => [...word].join('&*')).join('[ &]+')
).join('|')

const action = commands(
  'send|submit|post|publish|share|pay|transfer|buy|purchase|checkout|place order|donate|subscribe|invite|' +
  'schedule|upload|order|book|delete|purge|wipe|remove|erase|empty|trash|overwrite|replace|install|uninstall|reset|' +
  'grant|revoke|allow|confirm|approve|accept|apply|save changes|sign|authorize|proceed|continue|finish|' +
  'complete|agree|log in|enable|disable|destroy|discard|unsubscribe|unfollow|yes|ok'
)
const submission = commands(
  'sendmail|sendnow|resend|reply|forward message|check out|make payment|place bid|register|log out|login|' +
  'logout|change password|clear all|move to bin|deploy|start streaming|go live|merge pull request'
)
const english = new RegExp(String.raw`\b(?:${action}|${submission})\b`, 'i')
const translated = commands(
  'enviar|publicar|pagar|comprar|eliminar|borrar|excluir|confirmar|envoyer|publier|payer|acheter|' +
  'supprimer|confirmer|senden|abschicken|bezahlen|kaufen|löschen|bestätigen|invia|elimina|paga|отправить|' +
  'удалить|оплатить|إرسال|حذف'
)
const localized = new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${translated})(?![\p{L}\p{M}\p{N}])`, 'iu')
// These labels can be adjacent to other text without a word boundary.
const unspaced = /送信|投稿|購入|削除|支払|发送|發送|提交|发布|發佈|付款|支付|购买|購買|删除|刪除|전송|보내기|결제|삭제/u

/** Labels provide positive evidence of risk. An unfamiliar label cannot rule
 * out a submission in a form or a surrounding actionable control. */
export const isConsequential = (name: string) => {
  const label = compactWhitespace(name.normalize('NFKC').replace(/[_-]+/g, ' ')
    .replace(markers, '&').replace(/[\u202a-\u202e\u2066-\u2069]/g, '&'))
  return english.test(label) || localized.test(label) || unspaced.test(label.replace(/&/g, ''))
}
