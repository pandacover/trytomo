<script lang="ts">
  // Settings › Devices (main/remote.ts): Tomo on the user's phone or another computer. The ways of
  // reaching it (main/providers/) are plain settings (`form`, saved by the Settings page), any
  // number at once; what each says, the QR codes and which devices are connected come from main,
  // read again when a change is saved or a device pairs, connects or goes (app.remoteChanged).
  import { copyText } from '@/lib/clipboard'
  import { untrack } from 'svelte'
  import type { ProviderId, ProviderLink, ProviderStatus, RemoteStatus, Settings } from '@shared/types'
  import { cleanUrl, remoteOn, urlProblem } from '@shared/devices'
  import { app } from '@/lib/store.svelte'
  import { confirmAction } from '@/lib/confirm.svelte'
  import { ago } from '@/lib/time'
  import Icon from './Icon.svelte'

  let { form }: { form: Settings } = $props()

  const here = window.api.remote.here
  let remote = $state<RemoteStatus | null>(null)
  let error = $state<string | null>(null)
  let retrying = $state<ProviderId | null>(null)
  let portText = $state(String(untrack(() => form.remotePort)))
  let urlText = $state('')
  /** The address the QR code is for, when there are several. */
  let chosen = $state<string | null>(null)

  const look = async () => {
    if (here) return
    try {
      remote = await window.api.remote.status()
      error = null
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
  }
  $effect(() => {
    const s = app.settings!.settings
    void [s.remotePort, s.remoteTailscale, s.remoteCloudflare, s.remoteLan, s.remoteUrls.join(' '), app.remoteChanged]
    void look()
  })
  // Something on is still on its way (a tunnel starting, an address not tried yet): look every few seconds. One waiting on
  // the user ('action') isn't looked at again until they act or it says it moved on (HTTPS turned on; app.remoteChanged).
  const waiting = $derived(remote?.providers.some((p) => p.on && p.state === 'starting') ?? false)
  $effect(() => {
    if (!waiting) return
    const timer = setInterval(() => void look(), 4000)
    return () => clearInterval(timer)
  })

  const on = $derived(remoteOn(form))
  const of = (id: ProviderId) => remote?.providers.find((p) => p.id === id)
  /** Your own address: its row is a list, not a switch. */
  const c = $derived(of('custom'))
  /** Every address a phone can open now, for the QR code. */
  const links = $derived(remote?.providers.flatMap((p) => p.links.filter((l) => l.reaches !== false).map((l) => ({ ...l, provider: p.id }))) ?? [])
  const link = $derived(links.find((l) => l.url === chosen) ?? links[0])

  const switches = [
    { id: 'tailscale', key: 'remoteTailscale', name: 'Tailscale', icon: 'shield' },
    { id: 'cloudflare', key: 'remoteCloudflare', name: 'Cloudflare tunnel', icon: 'globe' },
    { id: 'lan', key: 'remoteLan', name: 'Same Wi-Fi', icon: 'home' }
  ] as const

  const setPort = () => {
    const n = Number(portText)
    if (!Number.isInteger(n) || n < 1024 || n > 65535) {
      portText = String(form.remotePort)
      return app.toast('A port is a whole number from 1024 to 65535.')
    }
    form.remotePort = n
  }
  const addUrl = () => {
    const url = cleanUrl(urlText)
    if (!url) return app.toast(urlProblem(urlText) ?? 'That isn’t a web address.')
    if (!form.remoteUrls.includes(url)) form.remoteUrls = [...form.remoteUrls, url]
    urlText = ''
  }
  const removeUrl = (url: string) => (form.remoteUrls = form.remoteUrls.filter((u) => u !== url))
  const retry = async (id: ProviderId) => {
    retrying = id
    const r = await app.attempt(() => window.api.remote.retry(id))
    retrying = null
    if (r) remote = r
  }
  const newCode = async () => {
    const ok = await confirmAction({
      title: 'Sign out every device?',
      body: 'Tomo makes a new pairing code. Phones and computers paired with the old one have to scan the new QR code or type the new code.',
      confirm: 'Sign them out',
      danger: true
    })
    if (!ok) return
    const r = await app.attempt(() => window.api.remote.newCode())
    if (!r) return
    remote = r
    app.toast('New pairing code. Every device is signed out.', 'info')
  }
  const copy = async (text: string, what: string) => {
    try {
      await copyText(text)
      app.toast(`${what} copied`, 'info')
    } catch {
      app.toast(`Couldn't copy the ${what.toLowerCase()}.`)
    }
  }

  /** What the phone needs before the QR code works, by the way it connects. */
  const steps: Record<ProviderId, string> = {
    tailscale: 'Turn Tailscale on on your phone, signed in to the same tailnet as this computer.',
    cloudflare: 'Nothing to set up: this address works from any network.',
    lan: 'Join the phone to the same Wi-Fi as this computer.',
    custom: 'Make sure the phone can reach your address.'
  }
  const dot = (p: ProviderStatus | undefined) =>
    !p || !p.on ? '' : p.state === 'ready' ? 'bg-ok' : p.state === 'error' ? 'bg-danger' : 'bg-fg-4'

  const field =
    'h-10 w-[96px] shrink-0 rounded-md bg-card px-4 text-right text-body font-medium shadow-[inset_0_0_0_1px_var(--line)] outline-none transition-shadow focus:shadow-[inset_0_0_0_1px_var(--line-2)]'
  const connectionWords = { online: 'Connected', connecting: 'Connecting…', offline: 'Reconnecting…' } as const
</script>

<section id="settings-remote">
  <header class="pane-head">
    <h3 class="t-title">Devices</h3>
    {#if here}
      <p>You're using Tomo on your computer from here. Everything you do here happens there, and shows on every device at once.</p>
    {:else}
      <p>
        Use Tomo from your phone or another computer. This computer stays the one place your chats live: each device connects to it, sees changes the moment they happen, and catches up on what it missed after a drop. It works while Tomo is open here.
      </p>
    {/if}
  </header>

  {#if here}
    <div class="group-card">
      <div class="srow">
        <div class="l"><b>Connection</b><span>Tomo reconnects by itself when this device sleeps or changes networks, and sends what you did meanwhile.</span></div>
        <span class="flex items-center gap-2 text-fg-2" data-connection={app.connection}>
          <span class="size-2 rounded-full {app.connection === 'online' ? 'bg-ok' : 'bg-fg-4'}"></span>{connectionWords[app.connection]}
        </span>
      </div>
      <div class="srow">
        <div class="l"><b>Set up on the computer</b><span>The ways to connect, the pairing code and the QR codes are in Settings › Devices there. The built-in browser and Point stay on the computer.</span></div>
      </div>
    </div>
  {:else}
    <div class="sec-head"><h4 class="t-heading">Ways to connect</h4></div>
    <div class="group-card" data-providers>
      {#each switches as s (s.id)}
        {@const p = of(s.id)}
        <div class="srow !items-start" data-provider={s.id} data-state={p?.state ?? 'off'}>
          <div class="flex min-w-0 flex-1 gap-4">
            <span class="mt-0.5 grid size-6 shrink-0 place-items-center text-fg-3"><Icon name={s.icon} size={16} /></span>
            <div class="l min-w-0">
              <b class="!flex items-center gap-2">{s.name}{#if dot(p)}<span class="size-2 rounded-full {dot(p)}"></span>{/if}</b>
              <span>{p?.note ?? ''}</span>
              {#if form[s.key] && p && (p.openUrl || p.retry || (p.command && p.state !== 'ready' && p.state !== 'starting'))}
                <div class="mt-2 flex flex-wrap gap-2">
                  {#if p.openUrl}<a class="btn solid sm" href={p.openUrl} target="_blank" rel="noopener noreferrer">{p.openLabel ?? 'Open'}</a>{/if}
                  {#if p.retry}<button class="btn sm" disabled={retrying === s.id} onclick={() => retry(s.id)}>{retrying === s.id ? 'Working…' : p.retry}</button>{/if}
                  {#if p.command && p.state !== 'ready' && p.state !== 'starting'}
                    <button class="btn sm" title={p.command} onclick={() => copy(p.command!, 'Command')}>Copy the command</button>
                  {/if}
                </div>
              {/if}
            </div>
          </div>
          <button type="button" role="switch" aria-checked={form[s.key]} aria-label={s.name} class="switch shrink-0" onclick={() => (form[s.key] = !form[s.key])}></button>
        </div>
      {/each}

      <div class="srow !items-start" data-provider="custom" data-state={c?.state ?? 'off'}>
        <div class="flex min-w-0 flex-1 gap-4">
          <span class="mt-0.5 grid size-6 shrink-0 place-items-center text-fg-3"><Icon name="plug" size={16} /></span>
          <div class="l min-w-0 flex-1">
            <b class="!flex items-center gap-2">Your own address{#if dot(c)}<span class="size-2 rounded-full {dot(c)}"></span>{/if}</b>
            <span>{c?.note ?? 'Point your own reverse proxy or VPN at Tomo’s port, then add its address here.'}</span>
            {#each form.remoteUrls as url (url)}
              {@const l = c?.links.find((x) => x.url === url)}
              <div class="mt-2 flex items-center gap-2">
                <span class="size-2 shrink-0 rounded-full {l?.reaches === true ? 'bg-ok' : l?.reaches === false ? 'bg-danger' : 'bg-fg-4'}" title={l?.reaches === true ? 'Tomo answers there' : l?.reaches === false ? 'Tomo didn’t answer there' : 'Trying…'}></span>
                <span class="min-w-0 flex-1 truncate font-mono !text-fg">{url}</span>
                <button class="btn quiet sm" aria-label="Remove {url}" onclick={() => removeUrl(url)}><Icon name="x" size={14} /></button>
              </div>
            {/each}
            <form class="!mt-2 flex gap-2" onsubmit={(e) => (e.preventDefault(), addUrl())}>
              <input bind:value={urlText} placeholder="https://tomo.example.com" aria-label="Your own address" class="h-9 min-w-0 flex-1 rounded-md bg-card px-3 text-body shadow-[inset_0_0_0_1px_var(--line)] outline-none focus:shadow-[inset_0_0_0_1px_var(--line-2)]" />
              <button class="btn sm shrink-0" type="submit" disabled={!urlText.trim()}>Add</button>
            </form>
            {#if c?.on}
              <div class="mt-2 flex flex-wrap gap-2">
                {#if c.retry}<button class="btn sm" disabled={retrying === 'custom'} onclick={() => retry('custom')}>{retrying === 'custom' ? 'Trying…' : c.retry}</button>{/if}
                {#if c.command}<button class="btn sm" onclick={() => copy(c.command!, 'Address')}>Copy where it should lead</button>{/if}
              </div>
            {/if}
          </div>
        </div>
      </div>

      <label class="srow">
        <span class="l"><b>Port</b><span>Where Tomo listens on this computer, for all of these. zero uses 8137.</span></span>
        <input bind:value={portText} onchange={setPort} inputmode="numeric" class={field} aria-label="Port" />
      </label>
      {#if on && (error || remote?.error)}
        <div class="srow"><div class="l"><b>Not listening</b><span class="!text-danger" data-remote-status>{error ?? remote?.error}</span></div></div>
      {/if}
    </div>

    {#if !on}
      <div class="group-card">
        <div class="srow"><div class="l"><b>Turn on a way to connect</b><span>Tomo listens for other devices only while one of these is on. Each has its own QR code, and one pairing code covers them all.</span></div></div>
      </div>
    {:else if remote}
      <div class="sec-head"><h4 class="t-heading">Pair a phone</h4></div>
      <div class="group-card">
        {#if link}
          {#if links.length > 1}
            <div class="srow">
              <div class="l"><b>Connect by</b><span>Each way has its own address. A paired device can use any of them.</span></div>
              <div class="seg" role="radiogroup" aria-label="Connect by">
                {#each links as l (l.url)}
                  <button role="radio" aria-checked={link.url === l.url} onclick={() => (chosen = l.url)}>{l.label}</button>
                {/each}
              </div>
            </div>
          {/if}
          {@render pair(link)}
        {:else}
          <div class="srow"><div class="l"><b>No address ready yet</b><span>The QR code shows here once one of the ways above is ready.</span></div></div>
        {/if}
      </div>

      <div class="sec-head"><h4 class="t-heading">Connected now</h4></div>
      <div class="group-card" data-devices>
        {#each remote.devices as d, i (i)}
          <div class="srow">
            <div class="flex min-w-0 flex-1 items-center gap-4">
              <span class="grid size-6 shrink-0 place-items-center text-fg-3"><Icon name="monitor" size={16} /></span>
              <div class="l min-w-0"><b>{d.device}</b><span>By {d.via} · connected {ago(Date.parse(d.since))}</span></div>
            </div>
            <span class="size-2 shrink-0 rounded-full bg-ok"></span>
          </div>
        {:else}
          <div class="srow">
            <div class="l">
              <b>No other device right now</b>
              <span>{remote.paired ? `${remote.paired.device} paired ${ago(Date.parse(remote.paired.at))}.` : 'A device shows here while Tomo is open on it.'}</span>
            </div>
          </div>
        {/each}
      </div>

      <div class="sec-head"><h4 class="t-heading">Pairing</h4></div>
      <div class="group-card">
        <div class="srow">
          <div class="l"><b>Pairing code</b><span>No camera handy? Open an address above on the device and type this code. It asks once, then stays paired. One code covers every way to connect.</span></div>
          <span class="font-mono text-[15px] font-medium tracking-[0.06em] select-all">{remote.code}</span>
        </div>
        <div class="srow">
          <div class="l"><b>Sign out every device</b><span>Makes a new code. Devices paired with this one have to pair again.</span></div>
          <button class="btn sm shrink-0" onclick={newCode}>New code</button>
        </div>
      </div>
    {/if}
  {/if}
</section>

{#snippet pair(l: ProviderLink & { provider: ProviderId })}
  <div class="srow !items-start gap-6">
    <img class="size-[168px] shrink-0 rounded-md bg-white p-1" src="data:image/svg+xml;charset=utf-8,{encodeURIComponent(l.qr)}" alt="QR code: the pairing link for {l.label}" width="168" height="168" data-qr={l.provider} />
    <div class="l">
      <ol class="list-decimal space-y-1 pl-4 text-fg-2">
        <li>{steps[l.provider]}</li>
        <li>Point the phone's camera at this code and open the link.</li>
      </ol>
      <span class="!mt-2">Tomo opens there, paired. To keep it a tap away, add it to the home screen from the browser's menu. The link carries the pairing code: send it only to your own devices.</span>
      <span class="!mt-1 font-mono break-all">{l.url}</span>
      <span class="!mt-3 flex flex-wrap gap-2">
        <button class="btn sm" onclick={() => copy(l.pairUrl, 'Pairing link')}>Copy pairing link</button>
        <button class="btn sm" onclick={() => copy(l.url, 'Address')}>Copy address</button>
      </span>
    </div>
  </div>
{/snippet}
