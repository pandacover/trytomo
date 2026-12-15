import { expect, test } from 'bun:test'
import { isConsequential, normalizeLabel } from '../../src/main/computer/actionRisk'

test('normalizing a label preserves case and explicit direction overrides for approval checks', () => {
  expect(normalizeLabel('  &Save\u00a0\tChanges  ')).toBe('Save Changes')
  expect(normalizeLabel('S\u202eend')).toBe('S\u202eend')
  expect(isConsequential('S\u202eend')).toBeTrue()
})

test('invisible markers can split a verb or separate it from another word', () => {
  expect(isConsequential('S&end\u200bnow')).toBeTrue()
  expect(isConsequential('S&end\u2060now')).toBeTrue()
  expect(isConsequential('S\u200bend\u00adnow')).toBeTrue()
  expect(isConsequential('S&av\u200be\u2060ch&anges')).toBeTrue()
  const markers = ['\u00ad', '\u200b', '\u2060', '\ufeff', '&']
  for (const marker of markers) {
    for (const separator of markers) {
      expect(isConsequential(`S${marker}end${separator}later`)).toBeTrue()
      expect(isConsequential(`Jetzt${separator}lö${marker}schen`)).toBeTrue()
    }
    for (const name of [`S${marker}end`, `Delete${marker}account`, `Pay${marker}now`,
      `Save${marker}changes`, `Jetzt${marker}löschen`]) {
      expect(isConsequential(name), name).toBeTrue()
    }
  }
})

test('consequential commands stay protected in compound and localized labels', () => {
  for (const name of [
    'ＳＥＮＤ', 'S&end', 'S\u200be\u2060nd', 'Save\nchanges', 'Try and Submit', 'Sign in',
    'Delete file', 'Overwrite', 'Pay now', 'Grant access', 'Install', 'Place order', 'Confirm',
    'submit_form', 'ReSend', 'Check-out', 'Reply all', 'Make payment', 'Move to bin',
    'SendNow', 'Revoke access', 'Unfollow',
    '#1971c2 Enviar', 'Find and Enviar', '送信', 'メッセージを送信', '发送消息', '削除する',
    'Jetzt löschen', 'Envoyer', 'Отправить', 'إرسال', '결제하기'
  ]) expect(isConsequential(name), name).toBeTrue()
})

test('ordinary control labels and words containing an action remain routine without other evidence', () => {
  for (const name of [
    'Draw', 'Eraser', 'Brush', 'Fill color', 'Rectangle — R or 2', 'Inspector', 'Whiteboard',
    'Custom action', 'Find', 'Forward', 'Background', 'Bookmarks', 'Sender', 'Design', 'Poster',
    'Stroke', 'Toolkit', 'Payment history', 'Undo', 'Rückgängig', 'Sélectionner', 'Переместить',
    'S&ender', 'SendGrid', 'PostScript', 'SendNowhere', 'Revoked access', 'Unfollowers'
  ]) expect(isConsequential(name), name).toBeFalse()
})
