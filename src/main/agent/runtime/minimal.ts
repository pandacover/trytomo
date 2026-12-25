import type { Item } from './sessions'
import type { PlannedCall } from './batch'

// A non-object marker cannot be mistaken for a successful empty batch.
export const WITHHELD_ARGUMENTS = JSON.stringify('[arguments withheld]')

export function validDecisionItem(item: Item) {
  if (!item || (item.status !== undefined && item.status !== 'completed')) return false
  if (item.type === 'function_call' || item.type === 'reasoning') return true
  return item.type === 'message' && item.role === 'assistant' && Array.isArray(item.content) && item.content.length > 0 &&
    item.content.every(part => part?.type === 'output_text' && typeof part.text === 'string')
}

// Keep opaque reasoning needed for stateless continuation and the provider's
// call IDs. Never replay untrusted extra fields, summaries, intermediate prose
// or abbreviated examples of tool arguments.
export function minimalHistory(items: Item[], calls: PlannedCall[]) {
  const history: Item[] = []
  let index = 0
  for (const item of items) {
    if (item.type === 'reasoning' && typeof item.encrypted_content === 'string') {
      history.push({ type: 'reasoning', encrypted_content: item.encrypted_content, summary: [] })
    }
    if (item.type === 'function_call') {
      const call = calls[index++]!
      history.push({
        type: 'function_call', call_id: call.providerCallId, name: call.name,
        arguments: WITHHELD_ARGUMENTS
      })
    }
  }
  return history
}

export function receipt(item: Item, status: 'returned' | 'skipped' | 'error' | 'denied', evidence?: string): Item {
  const text = 'Tool ' + status + '. Arguments withheld.' + (evidence ? ' Executor recorded ' + evidence + '.' : '')
  const output = typeof item.output === 'string' ? text + '\n' + item.output : [{ type: 'input_text', text }, ...item.output as Item[]]
  return { ...item, output }
}

// An inspection token is useful only for the immediately following decision.
// Keep it outside replay history and discard it on a context refresh.
export function fieldHistory(item: Item) {
  if (typeof item.output !== 'string') return item
  const output = item.output.replace(/"token":"[0-9a-f]{24}"/g, '"token":"[expired]"')
  return output === item.output ? item : { ...item, output }
}
