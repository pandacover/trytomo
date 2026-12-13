<script lang="ts" module>
  import type { AvatarTint } from '@shared/bots'

  // Reuse the existing avatar choices so saved bots keep their colours.
  export const DOODLES: Record<AvatarTint, string> = {
    plain: 'Bunny', blue: 'Ghost', green: 'Sprout', red: 'Cat', warm: 'Star',
    bear: 'Bear', mushroom: 'Mushroom', cloud: 'Cloud', frog: 'Frog',
    penguin: 'Penguin', peach: 'Peach', moon: 'Moon'
  }
</script>

<script lang="ts">
  let { tint, name }: { tint: AvatarTint; name: string } = $props()
</script>

<svg
  class="bot-avatar size-full select-none"
  viewBox="0 0 32 32"
  role="img"
  aria-label={name}
  data-doodle={DOODLES[tint]}
  fill="none"
  stroke="#322c3b"
  stroke-width="1.65"
  stroke-linejoin="round"
  stroke-linecap="round"
>
  {#if tint === 'blue'}
    <g transform="rotate(-7 16 16)">
      <path fill="#b1dcff" d="M4 24C6 19 4 13 7 8C11 1 21 2 25 9C28 14 25 19 28 24Q29 29 23 26Q20 24 18 27Q15 30 12 26Q10 24 7 26Q2 29 4 24Z" />
      <path d="M8 19q2-3 4 0m8 0q2-3 4 0" />
      <path d="M12 12v2m8-2v2" stroke-width="2.5" />
      <path d="M15 15q1 2 2 0" />
    </g>
  {:else if tint === 'warm'}
    <g transform="rotate(9 16 16)">
      <path fill="#ffdb7a" d="M13 6Q16-1 19 6L21 11L27 11Q33 12 28 17L24 20L25 26Q26 31 20 28L16 25L10 28Q5 30 7 24L8 20L3 16Q-1 11 6 11L11 10Z" />
      <path d="M12 15v1.6m8-1.6v1.6" stroke-width="2.4" />
      <path d="M14 19q2 3 4-.5" />
      <path d="M9 18h1m12-.5h1" stroke="#f48666" stroke-width="2" />
    </g>
  {:else if tint === 'green'}
    <path fill="#86cc96" d="M16 13Q6 13 5 5Q15 3 16 13Q16 2 27 3Q26 11 16 13Z" />
    <path fill="#d8f3ad" d="M3 22Q4 17 10 14Q16 10 22 14Q29 18 29 23C29 29 21 29 15 28Q1 30 3 22Z" />
    <path d="M11 20v1.5M21 19.5v1.6" stroke-width="2.5" />
    <path d="M14 22q2 3 4-.5" />
    <path d="M7 23h1m16-.5h1" stroke="#ee9e84" stroke-width="2" />
  {:else if tint === 'red'}
    <path fill="#ffa397" d="M5 14Q4 8 6 4Q9 4 13 9Q16 8 20 9Q24 4 27 5L26 15C32 24 24 28 16 28C6 28 0 23 5 14Z" />
    <path d="M10.5 16v1.6m11-1.6v1.6" stroke-width="2.5" />
    <path d="M13 20q1 3 3 0q2 3 3 0M16 19v1M6 19l-5-1m5 4-4 1m24-4 5-1m-5 4 4 1" />
  {:else if tint === 'bear'}
    <path fill="#edbb91" d="M5 14C-3 9 6 0 11 7Q16 5 21 7C27 0 34 10 27 14C32 25 24 28 16 28S0 25 5 14Z" />
    <path d="M10 15v1.6m12-1.6v1.6" stroke-width="2.5" />
    <ellipse cx="16" cy="21" rx="5" ry="4" fill="#fff0ce" stroke="none" />
    <path d="M15 19h2l-1 1zm1 1v1q-2 2-3 0m3 0q2 2 3 0" stroke-width="1.4" />
  {:else if tint === 'mushroom'}
    <path fill="#fff2d8" d="M11 13C9 20 2 29 16 29S23 19 21 13Z" />
    <path fill="#ff8879" d="M2 15C3 9 10 3 16 3S29 10 30 15Q30 19 22 18Q16 16 10 18Q1 20 2 15Z" />
    <path stroke="#fff8eb" stroke-width="4" d="M8 13h.1M15 8h.5m7 4h.1" />
    <path d="M12.5 21v1m7-1v1" stroke-width="2.2" />
    <path d="M15 24q1 1 2 0" />
  {:else if tint === 'cloud'}
    <path fill="#d6edff" d="M7 25C0 25 0 15 6 14Q7 8 12 10C16 1 26 6 25 14C32 13 33 25 25 25Z" />
    <path d="M9 17q2 2 4 0m6 0q2 2 4 0m-9 3q2 2 4 0" />
    <path stroke="#f89aac" stroke-width="2" d="M7 20h1m16 0h1" />
  {:else if tint === 'frog'}
    <path fill="#83dfbc" d="M5 14C3 5 12 3 14 10H18C21 2 30 6 27 14C34 21 27 27 16 27C5 27-2 21 5 14Z" />
    <path d="M10 11v1.5M22 11v1.5" stroke-width="2.7" />
    <path d="M10 18Q16 23 22 18" />
    <path stroke="#ff9790" stroke-width="2.3" d="M6 17h1m18 0h1" />
  {:else if tint === 'penguin'}
    <path fill="#848cc6" d="M5 15C7 0 25 0 27 15Q34 25 27 22Q26 29 16 29Q5 29 5 22Q-2 25 5 15Z" />
    <path stroke="none" fill="#fffaf2" d="M7 18C7 10 13 8 16 13C20 8 25 11 25 18Q27 27 16 28Q5 27 7 18Z" />
    <path d="M11.5 16v1m9-1v1" stroke-width="2.4" />
    <path fill="#ffb44b" d="M13 19L16 18L19 19L16 22Z" stroke-width="1.2" />
  {:else if tint === 'peach'}
    <path fill="#99d997" d="M16 11Q12 2 5 4Q7 11 16 11Q19 2 26 3Q25 10 16 11Z" />
    <path fill="#ffb0bf" d="M16 11C2 4-4 23 16 29C36 23 30 4 16 11L14 13" />
    <path d="M10.5 17v1.4m11-1.4v1.4" stroke-width="2.5" />
    <path d="M14 21q2 3 4 0" />
    <path stroke="#fff0de" d="M7 14l1-1" stroke-width="2" />
  {:else if tint === 'moon'}
    <path fill="#ffe8a3" d="M19 3C-1 1-3 30 17 29Q26 29 29 20C15 24 10 10 19 3Z" />
    <path d="M7 16q2 2 4 0m1 5q1 1 2 0" />
    <path fill="#c9baff" d="M24 4Q25 9 29 10Q25 11 24 15Q23 11 19 10Q23 9 24 4Z" stroke-width="1.3" />
  {:else}
    <path fill="#fff6e9" d="M9 13C0 1 10-3 14 12H17C18-3 29 0 23 14C32 22 24 29 15 29C3 29 0 19 9 13Z" />
    <path d="M9 5l2 5m11-5-1.5 5" stroke="#f4abaf" stroke-width="2.4" />
    <path d="M11 19v1.5M21 19v1.5" stroke-width="2.4" />
    <path d="M14.5 22l3 2m0-2-3 2" />
  {/if}
</svg>
