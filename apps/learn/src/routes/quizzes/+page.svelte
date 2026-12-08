<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { initTelegram, PAGE_COLOR } from '#lib/telegram';

	onMount(() => {
		initTelegram();
	});
</script>

<svelte:head>
	<title>Susanin · Quizzes</title>
	<meta name="theme-color" content={PAGE_COLOR} />
</svelte:head>

<main class="quizzes">
	<header class="quizzes-header">
		<a class="back" href={resolve('/')} aria-label="Back to hub">
			<span aria-hidden="true">‹</span>
		</a>
		<div class="quizzes-title">
			<p class="eyebrow">Susanin</p>
			<h1>Quizzes</h1>
		</div>
	</header>

	<section class="empty" aria-labelledby="empty-title">
		<p class="empty-mark" aria-hidden="true">✓</p>
		<h2 class="empty-title" id="empty-title">No quizzes installed yet</h2>
		<p class="empty-copy">
			Quizzes appear here once an admin installs one from its YAML file.
		</p>
	</section>
</main>

<style>
	.quizzes {
		width: 100%;
		max-width: 430px;
		margin: 0 auto;
		padding: 1.5rem 1.15rem calc(2rem + env(safe-area-inset-bottom));
	}

	.quizzes-header {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin-bottom: 0.9rem;
	}

	.back {
		display: grid;
		place-items: center;
		flex: none;
		width: 2.4rem;
		height: 2.4rem;
		border-radius: 50%;
		background: #fff;
		border: 1px solid #e1e7dc;
		color: #14221a;
		font-size: 1.7rem;
		line-height: 1;
		text-decoration: none;
	}

	.back span {
		margin-top: -0.15rem;
	}

	.quizzes-title {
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

	.quizzes-title h1 {
		margin: 0;
		font-size: 1.65rem;
		line-height: 1.1;
		letter-spacing: -0.025em;
	}

	.empty {
		margin-top: 1.2rem;
		padding: 2.2rem 1.2rem;
		text-align: center;
		background: #fff;
		border: 1px solid #e1e7dc;
		border-radius: 22px;
		box-shadow: 0 8px 22px rgba(20, 34, 26, 0.05);
	}

	.empty-mark {
		display: grid;
		place-items: center;
		width: 2.6rem;
		height: 2.6rem;
		margin: 0 auto 0.8rem;
		border-radius: 50%;
		background: #e5edfb;
		color: #2f5fa8;
		font-size: 1.25rem;
		font-weight: 700;
	}

	.empty-title {
		margin: 0;
		font-size: 1.1rem;
		line-height: 1.2;
	}

	.empty-copy {
		margin: 0.45rem 0 0;
		font-size: 0.85rem;
		line-height: 1.45;
		color: #5f6f63;
	}
</style>
