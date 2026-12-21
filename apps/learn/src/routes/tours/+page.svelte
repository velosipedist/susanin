<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { loadTourList, type TourListResult } from '#lib/api';
	import BackLink from '#lib/back-link.svelte';
	import { statusMessage } from '#lib/status';

	let result = $state<TourListResult | null>(null);

	onMount(async () => {
		const loaded = await loadTourList();
		if (loaded.status === 'ready' && loaded.list.tours.length === 0) {
			await goto(resolve('/'));
			return;
		}
		result = loaded;
	});

	const list = $derived(result?.status === 'ready' ? result.list : null);
	const message = $derived(statusMessage(result?.status ?? null, 'Loading Tours…'));
</script>

<svelte:head>
	<title>Susanin · Tours</title>
</svelte:head>

{#if list}
<main class="tours">
	<header class="tours-header">
		<BackLink href={resolve('/')} label="Back to hub" />
		<div class="tours-title">
			<p class="eyebrow">Susanin</p>
			<h1>Tours</h1>
		</div>
	</header>

	<ol class="tour-list">
		{#each list.tours as tour (tour.alias)}
			<li class="tour-item">
				<a class="tour-row" href={resolve('/tours/[alias]', { alias: tour.alias })}>
					<span class="tour-body">
						<span class="tour-name">{tour.name}</span>
						<span class="tour-alias">{tour.alias}</span>
					</span>
					<span class="chevron" aria-hidden="true">›</span>
				</a>
			</li>
		{/each}
	</ol>
</main>
{:else}
<main class="status">
	<p>{message}</p>
</main>
{/if}

<style>
	.status {
		max-width: 430px;
		margin: 0 auto;
		padding: 4rem 1.5rem;
		text-align: center;
		color: #3c4a3f;
		line-height: 1.5;
	}

	.tours {
		width: 100%;
		max-width: 430px;
		margin: 0 auto;
		padding: 1.5rem 1.15rem calc(2rem + env(safe-area-inset-bottom));
	}

	.tours-header {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin-bottom: 0.9rem;
	}

	.tours-title {
		min-width: 0;
	}

	.eyebrow {
		margin: 0 0 0.2rem;
		font-size: 0.72rem;
		font-weight: 600;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.tours-title h1 {
		margin: 0;
		font-size: 1.65rem;
		line-height: 1.1;
		letter-spacing: -0.025em;
	}

	.tour-list {
		list-style: none;
		margin: 0;
		padding: 0;
		background: #fff;
		border: 1px solid #e1e7dc;
		border-radius: 22px;
		overflow: hidden;
		box-shadow: 0 8px 22px rgba(20, 34, 26, 0.05);
	}

	.tour-item + .tour-item {
		border-top: 1px solid #edf1e9;
	}

	.tour-row {
		display: flex;
		align-items: center;
		gap: 0.8rem;
		padding: 0.95rem 1rem;
		color: inherit;
		text-decoration: none;
	}

	.tour-row:active {
		background: #f7faf5;
	}

	.tour-body {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 0.2rem;
	}

	.tour-name {
		font-size: 0.96rem;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.tour-alias {
		font-size: 0.72rem;
		color: #6d7c71;
	}

	.chevron {
		flex: none;
		font-size: 1.5rem;
		line-height: 1;
		color: #90a095;
	}
</style>
