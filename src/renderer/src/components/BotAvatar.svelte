<script lang="ts" module>
  import type { Presence } from '@shared/types'

  /** What each presence reads as, for labels and tooltips. */
  export const PRESENCE_LABELS: Record<Presence, string> = {
    idle: 'Idle',
    thinking: 'Thinking',
    working: 'Working',
    waiting: 'Waiting for you',
    stuck: 'Stuck',
    done: 'Done'
  }
</script>

<script lang="ts">
  import BotDoodle from './BotDoodle.svelte'
  import { avatarOf } from '@shared/bots'
  import type { Bot } from '@shared/types'
  import Mascot, { type MascotState } from './Mascot.svelte'

  let {
    bot,
    size = 20,
    state = '',
    presence = null,
    class: klass = ''
  }: { bot: Pick<Bot, 'name' | 'avatar'> | null; size?: number; state?: MascotState; presence?: Presence | null; class?: string } = $props()

  const avatar = $derived(bot ? avatarOf(bot.avatar) : ({ kind: 'mascot' } as const))
  // The fox thinks along while its bot does.
  const mascotState = $derived<MascotState>(state || (presence === 'thinking' || presence === 'working' ? 'thinking' : ''))
  // The presence dot: 8 (6 on the smallest avatars), cut out of the avatar by a 2px ring.
  const dot = $derived(size < 16 ? 6 : 8)
</script>

<span class="relative inline-grid shrink-0 {klass}" style="width: {size}px; height: {size}px" data-presence={presence ?? undefined}>
  {#if avatar.kind === 'mascot'}
    <Mascot size="100%" state={mascotState} alt={bot?.name ?? 'Tomo'} />
  {:else if avatar.kind === 'image'}
    <img class="bot-avatar size-full rounded-sm object-cover select-none" src={avatar.url} alt={bot!.name} draggable="false" />
  {:else}
    <BotDoodle tint={avatar.tint} name={bot!.name} />
  {/if}
  {#if presence && presence !== 'idle'}
    <i class="presence {presence}" style="width: {dot}px; height: {dot}px" aria-label={PRESENCE_LABELS[presence]}></i>
  {/if}
</span>

<style>
  /* The presence dot sits on the avatar's foot, cut out of it by a ring in the colour behind it
     (--presence-ring: the sidebar sets its own). */
  .presence {
    position: absolute;
    right: -2px;
    bottom: -2px;
    border-radius: 9999px;
    box-shadow: 0 0 0 2px var(--presence-ring, var(--canvas));
  }
  .presence.thinking {
    background: var(--blue);
    animation: breathe 1.6s ease-in-out infinite;
  }
  .presence.working {
    background: var(--blue);
  }
  .presence.waiting {
    background: var(--danger);
  }
  .presence.stuck {
    background: var(--presence-ring, var(--canvas));
    box-shadow:
      inset 0 0 0 2px var(--danger),
      0 0 0 2px var(--presence-ring, var(--canvas));
  }
  .presence.done {
    background: var(--ok);
  }
  @keyframes breathe {
    50% {
      opacity: 0.35;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .presence.thinking {
      animation: none;
    }
  }
</style>
