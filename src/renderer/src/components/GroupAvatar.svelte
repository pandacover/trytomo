<script lang="ts">
  import { app } from '@/lib/store.svelte'
  import { tip } from '@/lib/tooltip'
  import BotAvatar from './BotAvatar.svelte'
  import Icon from './Icon.svelte'

  let { ids, header = false }: { ids: string[]; header?: boolean } = $props()
  const members = $derived(ids.flatMap((id) => app.bots.find((bot) => bot.id === id) ?? []))
  const count = $derived(members.length)
  // Keep the compact icon within a 40px row. The header has room for two larger rows.
  const columns = $derived(header ? (count <= 4 ? count : Math.ceil(count / 2)) : Math.ceil(Math.sqrt(count)))
  const size = $derived.by(() => {
    if (header) return count <= 4 ? 24 : 18
    if (count < 2) return 28
    if (count === 2) return 22
    return count <= 4 ? 18 : 12
  })
  const pair = $derived(!header && count === 2)
</script>

<span
  class="relative flex shrink-0 flex-wrap items-center justify-center {pair ? 'mx-0.5 size-8' : ''}"
  style:width={!pair && count ? columns * size + 'px' : undefined}
  data-group-avatar
  aria-hidden={!header}
>
  {#each members as bot, i (bot.id)}
    <span class="inline-flex {pair ? (i ? 'absolute right-0 bottom-0' : 'absolute top-0 left-0') : ''}" use:tip={bot.name}>
      <BotAvatar {bot} {size} />
    </span>
  {:else}
    <Icon name="chat" size={20} />
  {/each}
</span>
