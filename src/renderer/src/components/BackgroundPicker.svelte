<script lang="ts">
  import { appearance } from '@/lib/appearance.svelte'
  import type { Background, Colors } from '@/lib/backgrounds'
  import { theme } from '@/lib/theme.svelte'
  import { tip } from '@/lib/tooltip'
  import Icon from './Icon.svelte'

  const groups = [
    { kind: 'landscape', label: '' },
    { kind: 'solid', label: 'Solid colors' },
    { kind: 'gradient', label: 'Gradients' }
  ] as const

  function setColor(key: keyof Colors, value: string) {
    if (value !== appearance.prefs.colors[key]) appearance.set('colors', { ...appearance.prefs.colors, [key]: value })
  }
</script>

{#snippet color(key: keyof Colors, label: string)}
  {@const value = appearance.prefs.colors[key]}
  <div class="flex items-center gap-2 rounded-xl bg-card p-1.5 ring-1 ring-inset ring-line focus-within:ring-accent">
    <label class="relative size-7 shrink-0 overflow-hidden rounded-md ring-1 ring-inset ring-line" style:background={value}>
      <input type="color" aria-label={label} class="absolute inset-0 size-full cursor-pointer opacity-0"
        {value} onchange={(e) => setColor(key, e.currentTarget.value)} />
    </label>
    <input
      type="text" aria-label="{label} hex code" maxlength="7" spellcheck="false" autocapitalize="off" autocomplete="off"
      class="w-[7.5ch] bg-transparent font-mono text-body uppercase outline-none invalid:text-danger" pattern={'#?[0-9a-fA-F]{6}'} value={value}
      onfocus={(e) => e.currentTarget.select()}
      oninput={(e) => {
        const text = e.currentTarget.value
        if (/^#?[a-f\d]{6}$/i.test(text)) setColor(key, '#' + text.slice(-6).toLowerCase())
      }}
      onblur={(e) => (e.currentTarget.value = appearance.prefs.colors[key])}
    />
  </div>
{/snippet}

{#snippet option(item: Background)}
  {@const selected = appearance.background.id === item.id}
  {@const scene = item.kind === 'landscape'}
  {@const custom = item.id === 'custom-solid' || item.id === 'custom-gradient'}
  <label use:tip={scene ? null : item.label} class="relative cursor-pointer text-center text-caption">
    <input type="radio" name="background" class="peer sr-only" value={item.id} aria-label={item.label}
      checked={selected} onchange={() => appearance.set('background', item.id)} />
    <span
      class="swatch relative grid w-full place-items-center rounded-xl ring-1 ring-line hover:ring-fg-4 peer-checked:ring-2 peer-checked:ring-accent peer-checked:ring-offset-2 peer-checked:ring-offset-canvas peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 {scene ? 'mb-2 aspect-[4/3]' : 'h-11'}"
      style:--preview={item.preview[theme.resolved]}
    >
      {#if selected || custom}
        <span class="grid size-5 place-items-center rounded-full shadow-sm {scene ? 'absolute top-1.5 right-1.5' : ''} {selected ? 'bg-solid text-on-solid' : 'bg-card text-fg'}">
          <Icon name={selected ? 'check' : 'edit'} size={selected ? 14 : 12} />
        </span>
      {/if}
    </span>
    {#if scene}
      <span class={selected ? 'font-medium text-fg' : 'text-fg-3'}>{item.label}</span>
    {/if}
  </label>
{/snippet}

<fieldset class="min-w-0">
  <legend class="w-full">
    <span class="flex flex-wrap items-baseline justify-between gap-1">
      <span class="font-medium">Background</span>
      <span class="text-caption text-fg-3">{appearance.background.label}</span>
    </span>
  </legend>
  {#each groups as group (group.kind)}
    {#if group.label}
      <div class="mt-4 text-caption text-fg-3">{group.label}</div>
    {/if}
    <div class="mt-3 grid gap-3 {group.kind === 'landscape' ? 'landscapes' : 'colors'}">
      {#each appearance.backgrounds.filter((item) => item.kind === group.kind) as item (item.id)}
        {@render option(item)}
      {/each}
    </div>
    {#if group.kind === appearance.background.kind}
      {#if appearance.background.id === 'custom-solid'}
        <div class="mt-3 flex">{@render color('solid', 'Solid color')}</div>
      {:else if appearance.background.id === 'custom-gradient'}
        <div class="mt-3 flex flex-wrap items-center gap-3">
          {@render color('from', 'Start color')}
          {@render color('to', 'End color')}
        </div>
      {/if}
    {/if}
  {/each}
</fieldset>

<style>
  .swatch {
    background: var(--preview);
    background-size: cover;
    background-position: center;
  }
  .landscapes {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .colors {
    grid-template-columns: repeat(8, minmax(0, 1fr));
  }
  @container (max-width: 509px) {
    .landscapes {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .colors {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
</style>
