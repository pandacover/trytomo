<script lang="ts">
	import { asset } from '$app/paths';
	import { MEMBERS, type ChatId } from './intent';

	let { chat, size = 24 }: { chat: ChatId; size?: number } = $props();
</script>

{#if chat === 'club'}
	<span class="grid shrink-0 grid-cols-2 place-items-center" style:width="{size}px" style:height="{size}px">
		{#each MEMBERS as id, i (id)}
			<img class={i === 2 ? 'col-span-2' : ''} src={asset(`${id}.svg`)} alt="" width={size / 2} height={size / 2} />
		{/each}
	</span>
{:else}
	<img class="shrink-0" src={asset(`${chat}.svg`)} alt="" width={size} height={size} />
{/if}
