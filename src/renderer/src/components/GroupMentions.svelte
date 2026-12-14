<script lang="ts">
  import type { Bot } from '@shared/types'
  import { app } from '@/lib/store.svelte'
  import BotAvatar from './BotAvatar.svelte'

  let { choices, pick }: { choices: Bot[]; pick: (bot: Bot) => void } = $props()
  let cursor = $state(0)
  let list: HTMLDivElement
  $effect(() => {
    void choices
    cursor = 0
  })

  export const navigate = (e: KeyboardEvent) => {
    if (e.isComposing || !choices.length || e.shiftKey) return false
    if (e.key === 'Enter' || e.key === 'Tab') pick(choices[cursor]!)
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      cursor = (cursor + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
      list.children[cursor]?.scrollIntoView({ block: 'nearest' })
    } else return false
    return true
  }
</script>

<div class="menu !absolute bottom-full left-0 mb-2 max-h-[min(32dvh,256px)] w-72 max-w-full overflow-y-auto"
  role="listbox" aria-label="Mention a group member" bind:this={list}>
  {#each choices as bot, i (bot.id)}
    <button class="menu-item" class:on={cursor === i} role="option" aria-selected={cursor === i}
      onmousedown={(e) => e.preventDefault()} onpointermove={() => (cursor = i)} data-mention={bot.name} onclick={() => pick(bot)}>
      <BotAvatar {bot} size={24} />
      <span class="truncate">{bot.name}</span>
      {#if bot.id === app.group?.leadId}<span class="end">Lead</span>{/if}
    </button>
  {:else}
    <p class="p-2 text-body text-fg-3">No matching member. Change or remove the @mention.</p>
  {/each}
</div>
