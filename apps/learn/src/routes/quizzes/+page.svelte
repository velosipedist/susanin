<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { runProgressFraction } from '@susanin/shared';
	import { loadQuizList, type QuizListResult } from '#lib/api';
	import BackLink from '#lib/back-link.svelte';
	import { statusMessage } from '#lib/status';

	let result = $state<QuizListResult | null>(null);

	onMount(async () => {
		result = await loadQuizList();
	});

	const list = $derived(result?.status === 'ready' ? result.list : null);
	const message = $derived(statusMessage(result?.status ?? null, 'Loading your quizzes…'));
</script>

{#snippet progressRing(answered: number, total: number)}
	<svg class="ring" viewBox="0 0 36 36" aria-hidden="true">
		<circle class="ring-track" cx="18" cy="18" r="15"></circle>
		<circle
			class="ring-fill"
			cx="18"
			cy="18"
			r="15"
			pathLength="100"
			stroke-dasharray={`${runProgressFraction(answered, total) * 100} 100`}
		></circle>
	</svg>
{/snippet}

<svelte:head>
	<title>Susanin · Quizzes</title>
</svelte:head>

{#if list}
<main class="quizzes">
	<header class="quizzes-header">
		<BackLink href={resolve('/')} label="Back to hub" />
		<div class="quizzes-title">
			<p class="eyebrow">Susanin</p>
			<h1>Quizzes</h1>
		</div>
	</header>

	{#if list.quizzes.length === 0}
		<section class="empty" aria-labelledby="empty-title">
			<p class="empty-mark" aria-hidden="true">✓</p>
			<h2 class="empty-title" id="empty-title">No quizzes installed yet</h2>
			<p class="empty-copy">
				Quizzes appear here once an admin installs one from its YAML file.
			</p>
		</section>
	{:else}
		<details class="guide">
			<summary class="guide-summary">
				<span class="guide-title">How quizzes work</span>
				<span class="guide-mark" aria-hidden="true">?</span>
			</summary>
			<div class="guide-body">
				<ol class="guide-steps">
					<li>
						<strong>Start with Quiz Run.</strong> Answer every question without seeing right or
						wrong. Not sure? Tap <strong>Don't know</strong> to save that question for Learn. If a
						question has blanks, tap each blank and choose an option until all are filled. Leave
						any time; your place is saved. Use Back before finishing to change an answer.
					</li>
					<li>
						<strong>Then use Learn.</strong> After you finish your first Quiz Run, Learn appears if
						you missed any questions. Choose an answer and tap Next to see right or wrong; tap Next
						again to move on, or Finish on the last question. Back lets you review earlier answers,
						but they stay locked. Learn never changes your rating.
					</li>
					<li>
						<strong>Run again to improve.</strong> Your rating appears when you finish a Quiz Run.
					</li>
				</ol>

				<h3 class="guide-legend-title">List icons</h3>
				<ul class="guide-legend">
					<li>
						<span class="legend-button" aria-hidden="true"><span class="play"></span></span>
						<span>Quiz Run</span>
					</li>
					<li>
						<span class="legend-button" aria-hidden="true">
							<svg class="learn-glyph" viewBox="0 0 24 24">
								<path d="M4 5.6c2.7-.7 5.3-.2 8 1.4v11.8c-2.7-1.6-5.3-2.1-8-1.4z"></path>
								<path d="M20 5.6c-2.7-.7-5.3-.2-8 1.4v11.8c2.7-1.6 5.3-2.1 8-1.4z"></path>
							</svg>
						</span>
						<span>Learn</span>
					</li>
					<li>
						<span class="legend-button" aria-hidden="true">
							<svg class="ring" viewBox="0 0 36 36">
								<circle class="ring-track" cx="18" cy="18" r="15"></circle>
								<circle
									class="ring-fill"
									cx="18"
									cy="18"
									r="15"
									pathLength="100"
									stroke-dasharray="65 100"
								></circle>
							</svg>
						</span>
						<span>In progress</span>
					</li>
					<li>
						<span class="legend-value" aria-hidden="true">72%</span>
						<span>Your rating</span>
					</li>
				</ul>
			</div>
		</details>

		<ol class="quiz-list">
			{#each list.quizzes as quiz (quiz.code)}
				<li class="quiz-row">
					<span class="quiz-name">{quiz.name}</span>
					<span class="quiz-side">
						{#if quiz.rating !== null}
							<span class="quiz-rating">{quiz.rating}%</span>
						{/if}
						<a
							class="run-button"
							class:run-ring={quiz.blind.status === 'incomplete'}
							href={resolve('/quizzes/[code]/run', { code: quiz.code })}
							aria-label={quiz.blind.status === 'incomplete'
								? `Resume Quiz Run: ${quiz.name}`
								: `Start Quiz Run: ${quiz.name}`}
						>
							{#if quiz.blind.status === 'incomplete'}
								{@render progressRing(quiz.blind.answered, quiz.blind.total)}
							{:else}
								<span class="play" aria-hidden="true"></span>
							{/if}
						</a>
						{#if quiz.feedback.available}
							<a
								class="learn-button"
								class:run-ring={quiz.feedback.status === 'incomplete' &&
									quiz.feedback.answered > 0}
								href={resolve('/quizzes/[code]/learn', { code: quiz.code })}
								aria-label={quiz.feedback.status === 'incomplete'
									? `Resume Learning: ${quiz.name}`
									: `Start Learning: ${quiz.name}`}
							>
								{#if quiz.feedback.status === 'incomplete' && quiz.feedback.answered > 0}
									{@render progressRing(quiz.feedback.answered, quiz.feedback.total)}
								{:else}
									<svg class="learn-glyph" viewBox="0 0 24 24" aria-hidden="true">
										<path
											d="M4 5.6c2.7-.7 5.3-.2 8 1.4v11.8c-2.7-1.6-5.3-2.1-8-1.4z"
										></path>
										<path
											d="M20 5.6c-2.7-.7-5.3-.2-8 1.4v11.8c2.7-1.6 5.3-2.1 8-1.4z"
										></path>
									</svg>
								{/if}
							</a>
						{/if}
					</span>
				</li>
			{/each}
		</ol>
	{/if}
</main>
{:else}
<main class="status">
	<p>{message}</p>
</main>
{/if}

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

	.guide {
		margin-bottom: 0.9rem;
		background: #fffbdd;
		border: 1px solid #e1e7dc;
		border-radius: 18px;
		overflow: hidden;
		box-shadow: 0 8px 22px rgba(20, 34, 26, 0.05);
	}

	.guide-summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.85rem 1.1rem;
		list-style: none;
		cursor: pointer;
	}

	.guide-summary::-webkit-details-marker {
		display: none;
	}

	.guide-title {
		font-size: 0.9rem;
		font-weight: 400;
		line-height: 1.2;
		color: #6d602f;
	}

	.guide-mark {
		display: grid;
		place-items: center;
		flex: none;
		width: 1.35rem;
		height: 1.35rem;
		border: 1px solid #c9bb75;
		border-radius: 50%;
		background: #fff;
		color: #6d602f;
		font-size: 0.82rem;
		font-weight: 800;
		line-height: 1;
		transition:
			background 150ms ease,
			border-color 150ms ease,
			color 150ms ease;
	}

	.guide[open] .guide-summary {
		border-bottom: 1px solid #efe6b8;
	}

	.guide[open] .guide-mark {
		border-color: #2f5fa8;
		background: #2f5fa8;
		color: #fff;
	}

	.guide-body {
		padding: 0.85rem 1.1rem 1rem;
	}

	.guide-steps {
		display: grid;
		gap: 0.55rem;
		margin: 0;
		padding-left: 1.1rem;
		font-size: 0.8rem;
		line-height: 1.45;
		color: #6d602f;
	}

	.guide-steps li::marker {
		font-weight: 700;
		color: #2f5fa8;
	}

	.guide-steps strong {
		color: #6d602f;
	}

	.guide-legend-title {
		margin: 0.9rem 0 0;
		padding-top: 0.75rem;
		border-top: 1px solid #efe6b8;
		font-size: 0.68rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: #6d602f;
	}

	.guide-legend {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.45rem 0.75rem;
		margin: 0.45rem 0 0;
		padding: 0;
		list-style: none;
		font-size: 0.76rem;
		color: #6d602f;
	}

	.guide-legend li {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		min-width: 0;
	}

	.legend-button {
		display: grid;
		place-items: center;
		flex: none;
		width: 1.55rem;
		height: 1.55rem;
		border: 1px solid #cfdcf3;
		border-radius: 50%;
		background: #fff;
		color: #2f5fa8;
	}

	.legend-button .ring {
		width: 1.1rem;
		height: 1.1rem;
	}

	.legend-value {
		flex: none;
		min-width: 1.55rem;
		text-align: center;
		font-size: 0.76rem;
		font-weight: 700;
		color: #2f7d4f;
		font-variant-numeric: tabular-nums;
	}

	.quiz-list {
		list-style: none;
		margin: 0;
		padding: 0;
		background: #fff;
		border: 1px solid #e1e7dc;
		border-radius: 22px;
		overflow: hidden;
		box-shadow: 0 8px 22px rgba(20, 34, 26, 0.05);
	}

	.quiz-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.9rem;
		padding: 1rem 1.1rem;
	}

	.quiz-row + .quiz-row {
		border-top: 1px solid #edf1e9;
	}

	.quiz-name {
		min-width: 0;
		font-size: 1rem;
		font-weight: 650;
		line-height: 1.25;
	}

	.quiz-side {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		flex: none;
	}

	.quiz-rating {
		flex: none;
		font-size: 0.92rem;
		font-weight: 700;
		color: #2f7d4f;
		font-variant-numeric: tabular-nums;
	}

	.run-button,
	.learn-button {
		display: grid;
		place-items: center;
		flex: none;
		width: 2.35rem;
		height: 2.35rem;
		border: 1px solid #cfdcf3;
		border-radius: 50%;
		background: #fff;
		color: #2f5fa8;
		text-decoration: none;
	}

	.run-button:active,
	.learn-button:active {
		transform: scale(0.96);
	}

	.learn-glyph {
		width: 1.25rem;
		height: 1.25rem;
	}

	.learn-glyph path {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.run-ring {
		background: #eef3fc;
	}

	.play {
		width: 0;
		height: 0;
		margin-left: 0.16rem;
		border-top: 0.4rem solid transparent;
		border-bottom: 0.4rem solid transparent;
		border-left: 0.64rem solid #2f5fa8;
	}

	.ring {
		width: 1.55rem;
		height: 1.55rem;
		transform: rotate(-90deg);
	}

	.ring-track,
	.ring-fill {
		fill: none;
		stroke-width: 3.4;
	}

	.ring-track {
		stroke: #d5e2f8;
	}

	.ring-fill {
		stroke: #2f5fa8;
		stroke-linecap: round;
	}

	.status {
		max-width: 430px;
		margin: 0 auto;
		padding: 4rem 1.5rem;
		text-align: center;
		color: #3c4a3f;
		line-height: 1.5;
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
