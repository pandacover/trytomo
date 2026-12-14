<script lang="ts">
	import { onMount } from 'svelte';
	import { asset, resolve } from '$app/paths';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Plus from '@lucide/svelte/icons/plus';
	import GitBranch from '@lucide/svelte/icons/git-branch';
	import Brain from '@lucide/svelte/icons/brain';
	import Paperclip from '@lucide/svelte/icons/paperclip';
	import Plug from '@lucide/svelte/icons/plug';
	import Clock from '@lucide/svelte/icons/clock';
	import Book from '@lucide/svelte/icons/book-open';
	import Film from '@lucide/svelte/icons/film';
	import Palette from '@lucide/svelte/icons/palette';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import Shot, { type ShotName } from '#lib/components/Shot.svelte';
	import ThemeSwitch from '#lib/components/ThemeSwitch.svelte';
	import HeroDemo from '#lib/demo/HeroDemo.svelte';
	import BrandIcon from '#lib/components/BrandIcon.svelte';
	import { REPO } from '#lib/releases.js';
	import { DESCRIPTION, FAQ, FEATURES, HIGHLIGHTS, LICENSE_URL, MODES, NAME, SUMMARY } from '#lib/content.js';
	import { absolute } from '#lib/site.js';
	import { reveal } from '#lib/reveal.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// The release read at build time (+page.server.ts).
	const downloads = $derived(data.downloads);
	let mac = $state(false);
	onMount(() => {
		mac = /Mac/i.test(navigator.platform) || /Macintosh/.test(navigator.userAgent);
	});

	const tour: Array<{ shot: ShotName; label: string; alt: string; caption: string }> = [
		{
			shot: 'group', label: 'Group',
			alt: 'Tomo, Scout and Quill each recommend a café for the writing club in Roundtable mode.',
			caption: 'Bring 2–12 bots together. Give them roles, pick a lead and decide who answers each question.'
		},
		{
			shot: 'chat', label: 'Chat',
			alt: 'Scout compares three quiet cafés in a direct chat.',
			caption: 'Select a bot to pick up its conversation and unsent draft. Start a new topic with the same bot whenever you like.'
		},
		{
			shot: 'browser', label: 'Browser',
			alt: 'Café reviews open in the built-in desktop browser beside Scout’s reply.',
			caption: 'Give Scout access to the built-in browser and follow along as it looks up reviews.'
		},
		{
			shot: 'artifact', label: 'Artifact',
			alt: 'An HTML comparison card ranks three cafés by noise, Wi-Fi and seats with outlets.',
			caption: 'Ask for a comparison card. Tomo opens the HTML in a sandboxed panel beside your chat, where you can switch between the preview and the code.'
		}
	];
	let tab = $state('group');

	const ICONS = { 'git-branch': GitBranch, brain: Brain, paperclip: Paperclip, plug: Plug, clock: Clock, book: Book, film: Film, palette: Palette };

	// What search and AI answer engines read about the page (the same facts it shows: lib/content.ts).
	const title = `${NAME} — Direct and group chats with AI bots for Windows and Mac`;
	const home = absolute();
	const ogImage = absolute('og.png');
	const jsonLd = $derived(
		JSON.stringify([
			{
				'@context': 'https://schema.org',
				'@type': 'SoftwareApplication',
				name: NAME,
				description: SUMMARY,
				applicationCategory: 'ProductivityApplication',
				applicationSubCategory: 'AI assistant',
				operatingSystem: 'Windows, macOS',
				...(downloads.version ? { softwareVersion: downloads.version.replace(/^v/, '') } : {}),
				downloadUrl: [downloads.windows, downloads.mac],
				offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
				isAccessibleForFree: true,
				license: LICENSE_URL,
				featureList: HIGHLIGHTS,
				sameAs: [REPO],
				author: { '@type': 'Person', name: 'pandacover', url: 'https://github.com/pandacover' },
				...(home ? { url: home, screenshot: tour.map(({ shot }) => absolute(`shots/${shot}-light.webp`)) } : {}),
				...(ogImage ? { image: ogImage } : {})
			},
			{
				'@context': 'https://schema.org',
				'@type': 'FAQPage',
				mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } }))
			}
		]).replace(/</g, '\\u003c')
	);
</script>

<svelte:head>
	<title>{title}</title>
	<meta name="description" content={DESCRIPTION} />
	{#if home}<link rel="canonical" href={home} />{/if}
	<link rel="alternate" type="text/plain" title="{NAME} for language models" href={resolve('/llms.txt')} />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content={NAME} />
	<meta property="og:title" content={title} />
	<meta property="og:description" content={DESCRIPTION} />
	{#if home}<meta property="og:url" content={home} />{/if}
	{#if ogImage}
		<meta property="og:image" content={ogImage} />
		<meta property="og:image:width" content="1200" />
		<meta property="og:image:height" content="630" />
		<meta property="og:image:alt" content="Three bots comparing cafés in a Tomo group chat" />
	{/if}
	<meta name="twitter:card" content={ogImage ? 'summary_large_image' : 'summary'} />
	<meta name="twitter:title" content={title} />
	<meta name="twitter:description" content={DESCRIPTION} />
	{#if ogImage}<meta name="twitter:image" content={ogImage} />{/if}
	{@html `<script type="application/ld+json">${jsonLd}</script>`}
</svelte:head>

{#snippet downloadButtons(size: 'default' | 'lg')}
	{@const win = { href: downloads.windows, label: 'Download for Windows', os: 'windows' as const }}
	{@const mc = { href: downloads.mac, label: 'Download for Mac', os: 'apple' as const }}
	{#each mac ? [mc, win] : [win, mc] as d, i (d.label)}
		<Button href={d.href} {size} variant={i === 0 ? 'default' : 'outline'} data-download={d.os === 'apple' ? 'mac' : 'windows'}>
			<BrandIcon name={d.os} class={d.os === 'apple' ? 'size-[17px] -translate-y-px' : 'size-[15px]'} />
			{d.label}
		</Button>
	{/each}
{/snippet}

{#snippet feature(f: { span?: string; title: string; text?: string; shot: ShotName; alt: string; narrow?: boolean })}
	<div class="flex {f.span ?? ''}" use:reveal>
		<Card.Root class="w-full">
			<Card.Header>
				<h3 class="display text-[26px] !leading-[1.15]">{f.title}</h3>
				{#if f.text}<Card.Description class="text-[14.5px] leading-relaxed text-fg-3">{f.text}</Card.Description>{/if}
			</Card.Header>
			<Card.Content class="mt-auto pt-3">
				<div class="mx-auto overflow-hidden rounded-[14px] shadow-[0_0_0_1px_var(--ring)] {f.narrow ? 'max-w-[320px]' : ''}">
					<Shot name={f.shot} alt={f.alt} sizes={f.narrow ? '320px' : '(min-width: 1024px) 720px, 90vw'} />
				</div>
			</Card.Content>
		</Card.Root>
	</div>
{/snippet}

<!-- The app bar: the strip of sidebar colour above the canvas, as in the app. -->
<header class="sticky top-0 z-40 bg-side/80 backdrop-blur-xl backdrop-saturate-150">
	<nav class="flex h-14 items-center gap-2 px-4 sm:px-5" aria-label="Main">
		<a href="#top" class="mr-auto flex items-center gap-2 rounded-full pr-2 text-[15px] font-medium">
			<img src={asset('logo-176.webp')} alt="" width="26" height="26" class="size-[26px]" />
			Tomo
		</a>
		<div class="hidden items-center gap-1 md:flex">
			<Button href="#tour" variant="ghost" size="sm">Tour</Button>
			<Button href="#features" variant="ghost" size="sm">Features</Button>
			<Button href={REPO} variant="ghost" size="sm">GitHub <ArrowUpRight class="size-3.5" /></Button>
		</div>
		<div class="hidden sm:block"><ThemeSwitch compact /></div>
		<Button href="#download" size="sm" class="ml-1">Download</Button>
	</nav>
</header>

<!-- The canvas: the white workspace inset on the sidebar colour, with its faint glow. -->
<main id="top" class="relative mx-2 overflow-hidden rounded-[20px] bg-canvas shadow-[0_0_0_1px_var(--ring),var(--shadow-sm)] sm:mx-3">
	<div class="pointer-events-none absolute inset-0" style="background: var(--canvas-glow)"></div>

	<section class="relative flex flex-col items-center px-4 pt-10 pb-6 text-center sm:pt-14">
		<img src={asset('tomo.svg')} alt="" width="72" height="72" fetchpriority="high" class="size-14 sm:size-[72px]" />
		<h1 class="display mt-4 mb-4 text-[42px] sm:text-[60px] lg:text-[72px]">Chat with one bot or a whole group.</h1>
		<p class="max-w-[620px] text-[16px] leading-relaxed text-fg-3 sm:text-[17px]">
			Give each bot its own instructions and tools. Ask for a second opinion, compare independent answers or let your bots work together.
		</p>
		<div class="mt-6 flex flex-wrap items-center justify-center gap-2.5">
			{@render downloadButtons('lg')}
		</div>
		<p class="mt-4 text-[13px] text-fg-3">Free and open source{downloads.version ? ` · ${downloads.version}` : ''} · Sign in with ChatGPT or use an OpenAI API key</p>
		<div class="mt-8 w-full"><HeroDemo /></div>
	</section>

	<section id="tour" class="relative mx-auto max-w-[1180px] px-4 pt-12 pb-24 sm:px-8">
		<div class="mb-8 flex flex-col items-center text-center" use:reveal>
			<h2 class="display text-[34px] sm:text-[48px]">Find a café for the writing club.</h2>
		</div>
		<Tabs.Root bind:value={tab} class="flex flex-col items-center">
			<Tabs.List aria-label="App tour" class="mb-6">
				{#each tour as t (t.shot)}
					<Tabs.Trigger value={t.shot} class="px-2 text-xs sm:px-3.5 sm:text-[13px]">{t.label}</Tabs.Trigger>
				{/each}
			</Tabs.List>
			{#each tour as t (t.shot)}
				<Tabs.Content value={t.shot} class="w-full">
					<figure>
						<div class="overflow-hidden rounded-[18px] shadow-[var(--shadow-shot)]">
							<Shot name={t.shot} alt={t.alt} />
						</div>
						<figcaption class="mx-auto mt-6 max-w-[560px] text-center text-[15px] leading-relaxed text-fg-3">{t.caption}</figcaption>
					</figure>
				</Tabs.Content>
			{/each}
		</Tabs.Root>
		<div class="mt-10 grid gap-6 sm:grid-cols-3">
			{#each Object.entries(MODES) as [mode, text] (mode)}
				<div>
					<h3 class="text-base font-medium">{mode}</h3>
					<p class="mt-1 text-[14px] leading-relaxed text-fg-3">{text}</p>
				</div>
			{/each}
		</div>
	</section>

	<section id="features" class="relative mx-auto max-w-[1180px] px-4 pb-24 sm:px-8">
		<div class="mb-10 flex flex-col items-center text-center" use:reveal>
			<h2 class="display text-[34px] sm:text-[48px]">Choose how your bots help.</h2>
		</div>

		<div class="grid gap-4 lg:grid-cols-6">
			{@render feature({
				span: 'lg:col-span-3',
				title: 'Review an action before it runs.',
				text: 'Enable Computer for a bot, then choose what it can do on its own, what needs your approval and what to block.',
				shot: 'approval',
				alt: 'Otto asks for approval to delete three named installers from Downloads.'
			})}
			{@render feature({
				span: 'lg:col-span-3',
				title: 'Follow a step or hand it over.',
				text: 'In the + menu, choose Auto, Show me or Do it. During a lesson, ask for help finding a control or let the bot finish.',
				shot: 'teach',
				alt: 'Otto shows the first step for turning on Night light, with options for help or taking over.'
			})}
			{@render feature({
				span: 'lg:col-span-2',
				title: 'Pick up on your phone.',
				text: 'Scan the QR code in Settings → Devices. Chats, files and approvals stay in sync while Tomo runs on your computer.',
				shot: 'phone',
				alt: 'The same café comparison in Scout’s chat on a paired phone.',
				narrow: true
			})}
			<div class="grid gap-4 lg:col-span-4">
				{@render feature({
					title: 'Make a bot your own.',
					text: 'Pick a doodle or upload a photo. Set a default model and reasoning effort, then adjust them in chat using the models available to your account.',
					shot: 'bots',
					alt: 'Scout’s bot profile with a frog avatar, a model picker and a reasoning effort control.'
				})}
				{@render feature({
					title: 'Dictate a message.',
					text: 'Hold the mic or press Ctrl+M to start and stop. Choose OpenAI or ElevenLabs in Voice settings.',
					shot: 'voice',
					alt: 'The message box recording voice input, with a timer and the Tomo fox.'
				})}
			</div>
		</div>
	</section>

	<!-- The rest, in a line each. -->
	<section class="relative mx-auto max-w-[1180px] px-4 pb-24 sm:px-8">
		<div class="mb-10 flex flex-col items-center text-center" use:reveal>
			<h2 class="display text-[34px] sm:text-[48px]">Tools for everyday work.</h2>
		</div>
		<div class="grid gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
			{#each FEATURES as e, i (e.title)}
				{@const Icon = ICONS[e.icon as keyof typeof ICONS]}
				<div use:reveal={(i % 4) * 60}>
					<span class="glass mb-3.5 grid size-9 place-items-center rounded-[11px] text-fg-2"><Icon class="size-[17px]" /></span>
					<h3 class="text-[15px] font-medium">{e.title}</h3>
					<p class="mt-1 text-[14px] leading-relaxed text-fg-3">{e.text}</p>
				</div>
			{/each}
		</div>
	</section>

	<!-- Questions, answered plainly: the same text is in the page's structured data and /llms.txt. -->
	<section id="faq" class="relative mx-auto max-w-[820px] px-4 pb-24 sm:px-8">
		<h2 class="display mb-8 text-center text-[34px] sm:text-[48px]" use:reveal>Questions</h2>
		<div class="border-t border-line">
			{#each FAQ as f (f.q)}
				<details class="group border-b border-line">
					<summary class="flex cursor-pointer list-none items-center gap-4 rounded-none py-4 [&::-webkit-details-marker]:hidden">
						<h3 class="flex-1 text-[16px] font-medium text-fg">{f.q}</h3>
						<Plus class="size-4 shrink-0 text-fg-3 transition-transform duration-200 group-open:rotate-45" />
					</summary>
					<p class="pb-5 text-[15px] leading-relaxed text-fg-3">{f.a}</p>
				</details>
			{/each}
		</div>
	</section>

	<!-- Download. -->
	<section id="download" class="relative flex flex-col items-center px-5 pt-8 pb-24 text-center">
		<img src={asset('logo-176.webp')} alt="" width="72" height="72" loading="lazy" class="size-[72px]" />
		<h2 class="display mt-6 mb-3 text-[38px] sm:text-[56px]">Say hi to Tomo.</h2>
		<p class="max-w-[520px] text-[15.5px] leading-relaxed text-fg-3">
			Download Tomo for Windows or an Apple silicon Mac. Sign in with ChatGPT or add an OpenAI API key in Settings → Account.
		</p>
		<div class="mt-8 flex flex-wrap items-center justify-center gap-2.5">
			{@render downloadButtons('lg')}
		</div>
		<p class="mt-5 max-w-[460px] text-[12.5px] leading-relaxed text-fg-3">
			The Mac app isn’t notarized yet. On first open, choose <span class="text-fg-2">Open Anyway</span> in Privacy & Security.
		</p>
	</section>
</main>

<footer class="flex flex-wrap items-center gap-x-5 gap-y-3 px-5 py-7 text-[13px] text-fg-3 sm:px-6">
	<span class="flex items-center gap-2 text-fg-2"><img src={asset('logo-176.webp')} alt="" width="18" height="18" loading="lazy" class="size-[18px]" />Tomo</span>
	<span>Powered by OpenAI models</span>
	<a href={LICENSE_URL} class="hover:text-fg">MIT license</a>
	<a href={REPO} class="hover:text-fg">GitHub</a>
	<!-- The bar has the theme switch on wider screens. -->
	<span class="ml-auto sm:hidden"><ThemeSwitch /></span>
</footer>
