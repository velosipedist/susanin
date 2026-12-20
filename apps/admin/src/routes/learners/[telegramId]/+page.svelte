<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	import type {
		AdminLearnerFeedbackStatus,
		AdminLearnerQuizStatus,
		AdminLearnerSummary
	} from '@susanin/shared';
	import { parseRouteId, request } from '../../../lib/api';
	import HomeDirectory from '../../../lib/home-directory.svelte';

	let { params }: PageProps = $props();

	type State =
		| { status: 'loading' }
		| { status: 'not-found' }
		| { status: 'error'; message: string }
		| { status: 'ready'; summary: AdminLearnerSummary };

	let view = $state<State>({ status: 'loading' });
	let dialog = $state<HTMLDialogElement | null>(null);
	let loadId = 0;

	$effect(() => {
		const raw = params.telegramId;
		void load(raw);
	});

	$effect(() => {
		if (dialog && !dialog.open) dialog.showModal();
	});

	async function load(raw: string): Promise<void> {
		const id = ++loadId;
		view = { status: 'loading' };

		const telegramId = parseRouteId(raw);
		if (telegramId === undefined) {
			view = { status: 'not-found' };
			return;
		}

		const response = await request(`/api/admin/learners/${telegramId}`);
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
			view = { status: 'error', message: 'Could not load this learner summary. Try again.' };
			return;
		}

		const summary = (await response.json()) as AdminLearnerSummary;
		if (id !== loadId) return;
		view = { status: 'ready', summary };
	}

	function closeModal(): void {
		void goto(resolve('/'));
	}

	function blindStatusLabel(status: AdminLearnerQuizStatus): string {
		switch (status) {
			case 'not-started':
				return 'Not started';
			case 'open':
				return 'Open';
			case 'completed':
				return 'Completed';
		}
	}

	function feedbackStatusLabel(status: AdminLearnerFeedbackStatus): string {
		switch (status) {
			case 'none':
				return 'None';
			case 'open':
				return 'Open';
			case 'completed':
				return 'Completed';
		}
	}

	function summaryHeading(current: State): string {
		if (current.status === 'ready') return current.summary.learner.displayName;
		if (current.status === 'not-found') return 'Learner not found';
		return 'Learner summary';
	}

	const heading = $derived(summaryHeading(view));
</script>

<HomeDirectory />

<dialog
	bind:this={dialog}
	class="modal-dialog"
	aria-labelledby="learner-summary-heading"
	oncancel={(event) => {
		event.preventDefault();
		closeModal();
	}}
>
	<div class="modal-content">
		<div class="modal-heading">
			<div>
				<p class="eyebrow">Learner summary</p>
				<h2 id="learner-summary-heading">{heading}</h2>
			</div>
			<a class="button button-quiet button-small" href={resolve('/')}>Close</a>
		</div>

		{#if view.status === 'loading'}
			<p class="muted">Loading learner summary…</p>
		{:else if view.status === 'not-found'}
			<p>This learner does not exist.</p>
		{:else if view.status === 'error'}
			<p class="notice notice-error" role="alert">{view.message}</p>
			<button
				class="button button-quiet"
				type="button"
				onclick={() => void load(params.telegramId)}
			>
				Retry
			</button>
		{:else}
			<p class="muted modal-meta">
				Telegram id {view.summary.learner.telegramId} · Group {view.summary.learner.group}
			</p>

			{#if view.summary.quizzes.length === 0}
				<p class="topic-empty">No quizzes installed yet.</p>
			{:else}
				<div class="table-panel modal-table">
					<table>
						<thead>
							<tr>
								<th scope="col">Quiz</th>
								<th scope="col">Status</th>
								<th scope="col">Rating</th>
								<th scope="col">Feedback</th>
							</tr>
						</thead>
						<tbody>
							{#each view.summary.quizzes as quiz (quiz.code)}
								<tr>
									<td class="name">
										<a
											class="name-link"
											href={resolve('/quizzes/[code]/learners/[telegramId]', {
												code: quiz.code,
												telegramId: String(view.summary.learner.telegramId)
											})}
										>
											{quiz.name}
										</a>
										<div class="muted quiz-code"><code>{quiz.code}</code></div>
									</td>
									<td>{blindStatusLabel(quiz.status)}</td>
									<td>
										{#if quiz.rating !== null}
											{quiz.rating}%
										{:else}
											<span class="muted">—</span>
										{/if}
									</td>
									<td>{feedbackStatusLabel(quiz.feedbackStatus)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		{/if}
	</div>
</dialog>
