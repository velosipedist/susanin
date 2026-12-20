<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	import type { AdminQuizLearnerDetail, AdminQuizAnswerMark } from '@susanin/shared';
	import { parseRouteId, request } from '../../../../../lib/api';

	let { params }: PageProps = $props();

	type State =
		| { status: 'loading' }
		| { status: 'not-found' }
		| { status: 'error'; message: string }
		| { status: 'ready'; detail: AdminQuizLearnerDetail };

	let view = $state<State>({ status: 'loading' });
	let loadId = 0;

	$effect(() => {
		const code = params.code;
		const telegramId = params.telegramId;
		void load(code, telegramId);
	});

	async function load(code: string, rawTelegramId: string): Promise<void> {
		const id = ++loadId;
		view = { status: 'loading' };

		const telegramId = parseRouteId(rawTelegramId);
		if (telegramId === undefined) {
			view = { status: 'not-found' };
			return;
		}

		const response = await request(
			`/api/admin/quizzes/${encodeURIComponent(code)}/learners/${telegramId}`
		);
		if (id !== loadId) return;

		if (!response) {
			view = {
				status: 'error',
				message: 'The admin API could not be reached. Try again in a moment.'
			};
			return;
		}

		if (response.status === 404) {
			view = { status: 'not-found' };
			return;
		}

		if (!response.ok) {
			view = { status: 'error', message: 'Could not load these Quiz stats. Try again.' };
			return;
		}

		const detail = (await response.json()) as AdminQuizLearnerDetail;
		if (id !== loadId) return;
		view = { status: 'ready', detail };
	}

	function formatTimestamp(value: number | null): string {
		if (value === null) return '—';
		return new Date(value).toISOString();
	}

	function slotLabel(slot: number | null): string {
		return slot === null ? 'Whole answer' : `Slot ${slot}`;
	}

	function statusText(status: string): string {
		switch (status) {
			case 'dont-know':
				return "Don't know";
			case 'right':
				return 'Right';
			case 'wrong':
				return 'Wrong';
			case 'unanswered':
				return 'Unanswered';
			case 'answered':
				return 'Answered';
			default:
				return status;
		}
	}

	function markClass(mark: AdminQuizAnswerMark | 'answered'): string {
		return `stats-mark stats-mark-${mark}`;
	}
</script>

{#if view.status === 'loading'}
	<p class="muted">Loading learner stats…</p>
{:else if view.status === 'not-found'}
	<section class="panel sign-in">
		<h2>Learner stats not found</h2>
		<p>This learner or Quiz does not exist.</p>
		<a class="button button-quiet" href={resolve('/')}>Back to Admin home</a>
	</section>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>Learner stats unavailable</h2>
		<p>{view.message}</p>
		<button
			class="button button-quiet"
			type="button"
			onclick={() => void load(params.code, params.telegramId)}
		>
			Retry
		</button>
	</section>
{:else}
	<p class="crumbs">
		<a href={resolve('/quizzes/[code]', { code: view.detail.quiz.code })}>
			← {view.detail.quiz.name}
		</a>
	</p>

	<section class="editor-panel" aria-labelledby="learner-heading">
		<div class="editor-heading">
			<div>
				<p class="eyebrow">Learner Quiz stats</p>
				<h2 id="learner-heading">{view.detail.learner.displayName}</h2>
			</div>
		</div>
		<p class="muted">
			Telegram id {view.detail.learner.telegramId} · Group {view.detail.learner.group} · Quiz
			<code>{view.detail.quiz.code}</code>
		</p>
	</section>

	<section class="stats-block" aria-labelledby="blind-result-heading">
		<div class="table-heading">
			<h2 id="blind-result-heading">Latest completed Blind Result</h2>
			{#if view.detail.blindResult}
				<p>
					Right {view.detail.blindResult.right} · Failed {view.detail.blindResult.failed} ·
					Total {view.detail.blindResult.total} · Rating
					{view.detail.blindResult.rating === null ? '—' : `${view.detail.blindResult.rating}%`}
				</p>
				<p class="stats-meta">
					Started {formatTimestamp(view.detail.blindResult.startedAt)} · Completed
					{formatTimestamp(view.detail.blindResult.completedAt)}
				</p>
			{/if}
		</div>

		{#if !view.detail.blindResult}
			<p class="topic-empty">No completed Blind Result.</p>
		{:else if view.detail.blindResult.questions.length === 0}
			<p class="topic-empty">This Quiz has no Questions.</p>
		{:else}
			<ol class="stats-questions">
				{#each view.detail.blindResult.questions as question (question.number)}
					<li class="stats-question">
						<div class="stats-question-heading">
							<span class="stats-question-number">Q{question.number}</span>
							<span class="stats-question-text">{question.text}</span>
							<span class={markClass(question.status === 'dont-know' ? 'wrong' : question.status)}>
								{statusText(question.status)}
							</span>
						</div>
						<p class="stats-meta">
							Started {formatTimestamp(question.startedAt)} · Completed
							{formatTimestamp(question.completedAt)}
						</p>
						<ul class="stats-slots">
							{#each question.slots as slot (slot.slot)}
								<li class="stats-slot">
									<span class="muted">{slotLabel(slot.slot)}</span>
									<span class={markClass(slot.mark)}>{statusText(slot.mark)}</span>
									{#if slot.chosenOption === null}
										<span>No chosen Option</span>
									{:else}
										<span>Chosen: {slot.chosenOption}</span>
									{/if}
									<span>Correct: {slot.correctAnswer}</span>
								</li>
							{/each}
						</ul>
					</li>
				{/each}
			</ol>
		{/if}
	</section>

	<section class="stats-block" aria-labelledby="open-run-heading">
		<div class="table-heading">
			<h2 id="open-run-heading">Current open Blind Run</h2>
			{#if view.detail.openBlindRun}
				<p>
					Answered {view.detail.openBlindRun.answered}/{view.detail.openBlindRun.total}
				</p>
				<p class="stats-meta">
					Started {formatTimestamp(view.detail.openBlindRun.startedAt)}
				</p>
			{/if}
		</div>

		{#if !view.detail.openBlindRun}
			<p class="topic-empty">No open Blind Run.</p>
		{:else}
			<ol class="stats-questions">
				{#each view.detail.openBlindRun.questions as question (question.number)}
					<li class="stats-question">
						<div class="stats-question-heading">
							<span class="stats-question-number">Q{question.number}</span>
							<span class="stats-question-text">{question.text}</span>
							<span class={markClass(question.status === 'answered' ? 'answered' : 'unanswered')}>
								{statusText(question.status)}
							</span>
						</div>
						{#if question.dontKnow}
							<p class="stats-meta">Don't know</p>
						{/if}
						{#if question.choices.length > 0}
							<ul class="stats-slots">
								{#each question.choices as choice (choice.slot)}
									<li class="stats-slot">
										<span class="muted">{slotLabel(choice.slot)}</span>
										<span>Chosen: {choice.text}</span>
									</li>
								{/each}
							</ul>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
	</section>

	<section class="stats-block" aria-labelledby="feedback-run-heading">
		<div class="table-heading">
			<h2 id="feedback-run-heading">Latest Feedback Run</h2>
			{#if view.detail.feedbackRun}
				<p>
					Right {view.detail.feedbackRun.right} · Wrong {view.detail.feedbackRun.wrong} · Total
					{view.detail.feedbackRun.total}
				</p>
				<p class="stats-meta">
					Started {formatTimestamp(view.detail.feedbackRun.startedAt)} · Completed
					{formatTimestamp(view.detail.feedbackRun.completedAt)}
				</p>
			{/if}
		</div>

		{#if !view.detail.feedbackRun}
			<p class="topic-empty">No Feedback Run.</p>
		{:else if view.detail.feedbackRun.questions.length === 0}
			<p class="topic-empty">This Feedback Run has no Questions.</p>
		{:else}
			<ol class="stats-questions">
				{#each view.detail.feedbackRun.questions as question (question.number)}
					<li class="stats-question">
						<div class="stats-question-heading">
							<span class="stats-question-number">Q{question.number}</span>
							<span class="stats-question-text">{question.text}</span>
							<span class={markClass(question.status)}>{statusText(question.status)}</span>
						</div>
						<ul class="stats-slots">
							{#each question.slots as slot (slot.slot)}
								<li class="stats-slot">
									<span class="muted">{slotLabel(slot.slot)}</span>
									<span class={markClass(slot.mark)}>{statusText(slot.mark)}</span>
									{#if slot.chosenOption === null}
										<span>No chosen Option</span>
									{:else}
										<span>Chosen: {slot.chosenOption}</span>
									{/if}
									<span>Correct: {slot.correctAnswer}</span>
								</li>
							{/each}
						</ul>
					</li>
				{/each}
			</ol>
		{/if}
	</section>
{/if}
