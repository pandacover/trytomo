<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { asset } from '$app/paths';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Square from '@lucide/svelte/icons/square';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import X from '@lucide/svelte/icons/x';
	import { Button } from '#lib/components/ui/button/index.js';
	import { MODES } from '#lib/content.js';
	import DemoAvatar from './DemoAvatar.svelte';
	import { Chat } from './demo.svelte';
	import { BOTS, CHATS, EXAMPLES, targets, type ChatId } from './intent';

	const ids = Object.keys(CHATS) as ChatId[];
	const chats = Object.fromEntries(ids.map((id) => [id, new Chat(id)])) as Record<ChatId, Chat>;
	let selected = $state<ChatId>('club');
	const chat = $derived(chats[selected]);
	const addressed = $derived(selected === 'club' ? targets(chat.draft) : []);
	const waiting = $derived(chat.prompt);
	const stopButton = $derived(chat.busy && (selected === 'club' || !chat.draft.trim()));
	let field: HTMLTextAreaElement;
	let history: HTMLDivElement;
	let root: HTMLDivElement;
	let pinned = true;

	onDestroy(() => ids.forEach((id) => chats[id].stop()));

	// A growing conversation follows the newest reply until someone scrolls up.
	$effect(() => {
		selected;
		pinned = true;
		history.scrollTop = history.scrollHeight;
	});
	function follow(node: HTMLElement) {
		const observer = new ResizeObserver(() => {
			if (pinned && history) history.scrollTop = history.scrollHeight;
		});
		observer.observe(node);
		return { destroy: () => observer.disconnect() };
	}

	function send(example?: string) {
		if (chat.busy && selected === 'club') return;
		pinned = true;
		chat.send(example ?? chat.draft);
		if (!example) chat.draft = '';
	}

	async function reset() {
		chat.reset();
		await tick();
		field.focus();
	}

	function shortcut(event: KeyboardEvent) {
		if (event.defaultPrevented || event.isComposing || event.repeat) return;
		if (document.activeElement !== document.body && !root.contains(document.activeElement)) return;
		if (event.key === 'Escape' && chat.preview) chat.preview = false;
		if (waiting?.kind !== 'approval') return;
		if (event.key === 'Escape') chat.answer('deny');
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && event.target instanceof Element && event.target.closest('[data-prompt]')) {
			event.preventDefault();
			chat.answer('approve');
		}
	}
</script>

<div class="mx-auto max-w-[980px] text-left" data-demo bind:this={root}>
	<div class="workspace relative isolate flex h-[460px] overflow-hidden rounded-[22px] shadow-[var(--shadow-shot)] sm:h-[430px]"
		class:reading={chat.messages.length > 0}
		style:--day="url('{asset('shots/forest-light.webp')}')" style:--night="url('{asset('shots/forest-dark.webp')}')">
		<nav aria-label="Demo chats" class="hidden w-48 shrink-0 flex-col gap-1 px-3 py-5 md:flex">
			{#each ids as id (id)}
				{#if id === 'club' || id === 'tomo'}
					<p class="mb-1 px-3 text-xs font-medium" class:mt-3={id === 'tomo'}>{id === 'club' ? 'Groups' : 'Bots'}</p>
				{/if}
				<button class="flex h-11 items-center gap-2.5 rounded-xl px-3 text-sm transition-colors hover:bg-wash"
					class:glass={selected === id} class:font-semibold={selected === id}
					aria-current={selected === id ? 'page' : undefined} onclick={() => (selected = id)}>
					<DemoAvatar chat={id} size={28} />
					{CHATS[id]}
					{#if chats[id].busy}
						<span class="ml-auto size-2 shrink-0 rounded-full {chats[id].prompt ? 'bg-danger' : 'bg-blue'}">
							<span class="sr-only">{chats[id].prompt ? 'Waiting for you' : 'Working'}</span>
						</span>
					{/if}
				</button>
			{/each}
		</nav>

		<div class="relative min-w-0 flex-1 flex-col {chat.preview ? 'hidden lg:flex' : 'flex'}">
			<div class="flex items-center gap-1.5 px-3 pt-3 pb-2 sm:px-6">
				<DemoAvatar chat={selected} size={30} />
				<div class="hidden md:block">
					<p class="text-sm font-semibold">{CHATS[selected]}</p>
					<p class="text-xs">{selected === 'club' ? '3 members · Tomo leads' : 'Direct chat'}</p>
				</div>
				<select aria-label="Demo chat" bind:value={selected} class="glass min-w-0 max-w-[55%] rounded-full px-2 py-2 text-sm font-medium md:hidden">
					{#each ids as id (id)}<option value={id}>{CHATS[id]}{chats[id].prompt ? ' · Waiting' : ''}</option>{/each}
				</select>
				<span class="ml-auto text-xs font-medium">Demo</span>
				<button aria-label="New chat" title="New chat" class="grid size-9 place-items-center rounded-full hover:bg-wash" onclick={reset}>
					<SquarePen class="size-4" />
				</button>
			</div>

			<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6" bind:this={history}
				onscroll={() => (pinned = history.scrollHeight - history.scrollTop - history.clientHeight < 40)}>
				<div class="mx-auto flex min-h-full max-w-[640px] flex-col justify-end-safe gap-4 py-3 text-[14px] leading-relaxed [overflow-wrap:anywhere]" use:follow>
					{#if !chat.messages.length}
						<div class="my-auto flex flex-col items-center gap-3 text-center">
							<h2 class="text-xl font-medium tracking-tight">{selected === 'club' ? 'Ask the writing club' : 'Chat with ' + CHATS[selected]}</h2>
							{#if selected === 'club'}<p class="max-w-96 text-sm">{MODES[chat.mode]}</p>{/if}
							{#each EXAMPLES[selected] as example (example)}
								<button class="glass flex max-w-full items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-[13px] font-medium hover:bg-card/80" onclick={() => send(example)}>
									{example} <ArrowUpRight class="size-4 shrink-0" />
								</button>
							{/each}
						</div>
					{/if}
					<div class="flex flex-col gap-3 empty:hidden" aria-live="polite" data-messages>
						{#each chat.messages as m (m)}
							{#if m.kind === 'user'}
								<p class="ml-auto max-w-[85%] rounded-[18px] bg-bubble px-4 py-2.5 whitespace-pre-wrap">{m.text}</p>
							{:else if m.kind === 'note'}
								<p class="text-[13px]">{m.text}</p>
							{:else}
								<div>
									<p class="mb-1.5 flex items-center gap-2 font-medium"><DemoAvatar chat={m.bot} />{BOTS[m.bot]}</p>
									<p class="whitespace-pre-wrap">{m.text}</p>
									{#if m.artifact}
										<Button variant="secondary" class="mt-2" onclick={() => (chat.preview = true)}>Café comparison <ArrowUpRight /></Button>
									{/if}
								</div>
							{/if}
						{/each}
						{#if chat.activity}<p class="thinking">{chat.activity}</p>{/if}
						{#if waiting}
							<div class="rounded-2xl bg-card p-3 shadow-[var(--shadow-sm)] sm:p-4" data-prompt>
								{#if waiting.kind === 'approval'}
									<p class="text-xs font-medium text-danger">Otto · Needs your OK</p>
									<p class="my-2 font-medium">Delete 3 installers from Downloads?</p>
									<pre class="rounded-lg bg-bubble px-3 py-2 font-mono text-xs">Setup-Zoom.exe<br />node-v26.msi<br />vlc-4.0.exe</pre>
									<div class="mt-3 flex justify-end gap-2">
										<Button size="sm" variant="outline" onclick={() => chat.answer('deny')}>Deny</Button>
										<Button size="sm" disabled={!waiting.armed} onclick={() => chat.answer('approve')}>Approve</Button>
									</div>
								{:else}
									<p class="text-xs">Showing you · Step {waiting.step} of 2</p>
									<p class="my-2 font-medium">{waiting.step === 1 ? 'Open Settings → System → Display' : 'Switch on Night light'}</p>
									{#if waiting.hint}<p class="text-[13px]">{waiting.step === 1 ? 'Press Windows + I to open Settings.' : 'Look under Brightness & color.'}</p>{/if}
									<div class="mt-3 flex flex-wrap justify-end gap-1">
										<Button size="sm" variant="ghost" onclick={() => chat.answer('stop')}>Stop lesson</Button>
										<Button size="sm" variant="ghost" onclick={() => chat.answer('help')}>Can’t find it</Button>
										<Button size="sm" variant="ghost" onclick={() => chat.answer('takeover')}>Do it for me</Button>
										<Button size="sm" onclick={() => chat.answer('done')}>Done</Button>
									</div>
								{/if}
							</div>
						{:else if chat.messages.length && !chat.busy}
							<div class="flex flex-wrap gap-2">
								{#each EXAMPLES[selected] as example (example)}
									<button class="glass rounded-xl px-3 py-1.5 text-left text-xs hover:bg-card/80" onclick={() => send(example)}>{example}</button>
								{/each}
							</div>
						{/if}
					</div>
				</div>
			</div>

			<form class="glass-float mx-3 mb-3 rounded-[18px] p-2 sm:mx-6 sm:mb-5"
				onsubmit={(event) => { event.preventDefault(); send(); }}>
				<textarea id="demo-input" aria-label="Message {CHATS[selected]}" bind:this={field} bind:value={chat.draft}
					rows="1" class="block max-h-20 min-h-10 w-full resize-none bg-transparent px-2 py-2 text-base outline-none [field-sizing:content] placeholder:text-fg-3 sm:text-[15px]"
					placeholder={selected === 'club' ? 'Message the group or start with @' : 'Message ' + CHATS[selected]}
					onkeydown={(event) => {
						if (event.key === 'Enter' && !event.isComposing && !event.shiftKey && !event.ctrlKey && !event.metaKey && !matchMedia('(pointer: coarse)').matches) {
							event.preventDefault();
							send();
						}
					}}
				></textarea>
				<div class="flex items-center justify-end gap-3">
					{#if selected === 'club'}
						{#if addressed.length}
							<span class="truncate text-sm">To {addressed.map((id) => BOTS[id]).join(', ')}</span>
						{:else}
							<select class="rounded-lg bg-transparent px-1 py-2 text-[13px] font-medium hover:bg-wash" aria-label="Group mode" bind:value={chat.mode} disabled={chat.busy}>
								{#each Object.keys(MODES) as mode (mode)}<option value={mode}>{mode}</option>{/each}
							</select>
						{/if}
					{:else}
						<span class="text-xs font-medium">{selected === 'otto' ? 'GPT-6 Luna · Low' : 'GPT-6.2 Sol · Medium'}</span>
					{/if}
					{#if stopButton}
						<Button type="button" size="icon" aria-label="Stop" onclick={() => chat.stop()}><Square class="size-3.5 fill-current" /></Button>
					{:else}
						<Button type="submit" size="icon" aria-label="Send" disabled={!chat.draft.trim()}><ArrowUp /></Button>
					{/if}
				</div>
			</form>
		</div>

		{#if chat.preview}
			<aside aria-label="Café comparison" class="m-2 min-w-0 flex-1 overflow-y-auto rounded-2xl bg-card p-4 shadow-lg lg:w-[36%] lg:flex-none">
				<div class="mb-4 flex items-center justify-between">
					<h3 class="font-medium">Café comparison</h3>
					<Button size="icon" variant="ghost" aria-label="Close comparison" onclick={() => (chat.preview = false)}><X /></Button>
				</div>
				{#each [['Leaf & Ladder', 9.2, 'Quiet upstairs · 120 Mbps'], ['Northside Roasters', 8.4, 'Outlets at every seat · 85 Mbps'], ['Margin Coffee', 7.1, 'Calm mornings · 40 Mbps']] as [name, score, note] (name)}
					<div class="mb-3 rounded-xl bg-canvas p-3 shadow-[0_0_0_1px_var(--ring)]">
						<p class="flex justify-between gap-1 text-sm font-medium">{name}<span>{score}</span></p>
						<p class="my-1 text-xs text-fg-3">{note}</p>
						<div class="h-1.5 overflow-hidden rounded-full bg-wash"><i class="block h-full rounded-full bg-blue" style:width="{Number(score) * 10}%"></i></div>
					</div>
				{/each}
			</aside>
		{/if}
	</div>
	<p class="mt-4 text-center text-xs leading-relaxed text-fg-3">This demo uses sample replies. Messages stay on this page, and the demo can’t access your computer.</p>
</div>

<svelte:window onkeydown={shortcut} />

<style>
	.workspace {
		--scene: var(--day);
		--fg-3: #48455f;
		--glass-bg: rgb(255 255 255 / .72);
		background: #f9f7ff;
	}
	:global([data-theme='dark']) .workspace {
		--scene: var(--night);
		--fg-3: #cecee2;
		--glass-bg: rgb(28 31 57 / .8);
		background: #101322;
	}
	.workspace::before {
		content: '';
		position: absolute;
		inset: 0;
		z-index: -1;
		background: var(--scene) 66% 55% / cover no-repeat;
		opacity: .46;
		transition: opacity 220ms ease-out;
	}
	.workspace.reading::before { opacity: .16; }
	textarea:focus-visible { outline: 2px solid var(--blue); border-radius: 10px; }
	select { cursor: pointer; }
	option { background: var(--card); }
</style>
