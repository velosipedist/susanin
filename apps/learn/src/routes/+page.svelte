<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { loadTourList, type TourListResult } from '#lib/api';

	let tours = $state<TourListResult | null>(null);

	onMount(async () => {
		tours = await loadTourList();
	});

	const showTours = $derived(tours?.status === 'ready' && tours.list.tours.length > 0);
</script>

<svelte:head>
	<title>Susanin</title>
</svelte:head>

<main class="hub">
	<header class="hub-header">
		<p class="eyebrow">Susanin</p>
		<h1>What will you study?</h1>
	</header>

	<div class="entries">
		{#if showTours}
			<a class="entry" href={resolve('/tours')}>
				<span class="entry-mark entry-mark-tours" aria-hidden="true">↻</span>
				<span class="entry-text">
					<span class="entry-title">Tours</span>
					<span class="entry-detail">Choose a Tour and drill its Sections and facts.</span>
				</span>
				<span class="entry-chevron" aria-hidden="true">›</span>
			</a>
		{/if}

		<a class="entry" href={resolve('/quizzes')}>
			<span class="entry-mark entry-mark-quizzes" aria-hidden="true">?</span>
			<span class="entry-text">
				<span class="entry-title">Quizzes</span>
				<span class="entry-detail">Rehearse the written test and measure your readiness.</span>
			</span>
			<span class="entry-chevron" aria-hidden="true">›</span>
		</a>
	</div>
</main>

<style>
	.hub {
		width: 100%;
		max-width: 430px;
		margin: 0 auto;
		padding: 2rem 1.15rem calc(2rem + env(safe-area-inset-bottom));
	}

	.hub-header {
		margin-bottom: 1rem;
	}

	.eyebrow {
		margin: 0 0 0.35rem;
		font-size: 0.72rem;
		font-weight: 600;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.hub-header h1 {
		margin: 0;
		font-size: 2.2rem;
		line-height: 1.05;
		letter-spacing: -0.035em;
	}

	.entries {
		display: grid;
		gap: 0.6rem;
		margin-top: 0.9rem;
	}

	.entry {
		display: flex;
		align-items: center;
		gap: 0.8rem;
		width: 100%;
		background: #fff;
		border: 1px solid #e1e7dc;
		border-radius: 18px;
		padding: 0.9rem 1rem;
		text-align: left;
		font: inherit;
		color: inherit;
		text-decoration: none;
		box-shadow: 0 4px 12px rgba(20, 34, 26, 0.04);
	}

	.entry:active {
		transform: scale(0.995);
	}

	.entry-mark {
		display: grid;
		place-items: center;
		flex: none;
		width: 2.35rem;
		height: 2.35rem;
		border-radius: 12px;
		font-size: 1.35rem;
		font-weight: 600;
	}

	.entry-mark-tours {
		background: #e3f1e6;
		color: #2f7d4f;
	}

	.entry-mark-quizzes {
		background: #e5edfb;
		color: #2f5fa8;
	}

	.entry-text {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 0.1rem;
	}

	.entry-title {
		font-size: 1rem;
		font-weight: 650;
	}

	.entry-detail {
		font-size: 0.8rem;
		color: #5f6f63;
	}

	.entry-chevron {
		flex: none;
		font-size: 1.5rem;
		line-height: 1;
		color: #90a095;
	}
</style>
