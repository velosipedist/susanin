<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	import type {
		AdminQuizDetail,
		AdminQuizLearnerRow,
		AdminQuizNameSaveResponse,
		AdminQuizQuestionSummary,
		AdminQuizSummary
	} from '@susanin/shared';
	import { putApi, request } from '../../../lib/api';

	let { params }: PageProps = $props();

	type State =
		| { status: 'loading' }
		| { status: 'not-found' }
		| { status: 'error'; message: string }
		| {
				status: 'ready';
				quiz: AdminQuizSummary;
				questions: AdminQuizQuestionSummary[];
				roster: AdminQuizLearnerRow[];
				nameDraft: string;
				busy: boolean;
		  };

	let view = $state<State>({ status: 'loading' });
	let notice = $state<{ tone: 'ok' | 'error'; text: string } | null>(null);
	let loadId = 0;

	$effect(() => {
		const code = params.code;
		void load(code);
	});

	async function load(code: string): Promise<void> {
		const id = ++loadId;
		view = { status: 'loading' };
		notice = null;

		const response = await request(`/api/admin/quizzes/${encodeURIComponent(code)}`);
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
			view = { status: 'error', message: 'Could not load this quiz. Try again.' };
			return;
		}

		const detail = (await response.json()) as AdminQuizDetail;
		if (id !== loadId) return;

		view = {
			status: 'ready',
			quiz: detail.quiz,
			questions: detail.questions,
			roster: detail.roster,
			nameDraft: detail.quiz.name,
			busy: false
		};
	}

	async function saveName(): Promise<void> {
		const current = view;
		if (current.status !== 'ready' || current.busy) return;

		notice = null;
		if (current.nameDraft.trim() === '') {
			notice = { tone: 'error', text: 'The quiz display name cannot be empty.' };
			return;
		}

		current.busy = true;
		const response = await putApi(
			`/api/admin/quizzes/${encodeURIComponent(current.quiz.code)}`,
			{ name: current.nameDraft }
		);
		if (view !== current) return;
		current.busy = false;

		if (!response) {
			notice = { tone: 'error', text: 'The save request could not be made. Try again.' };
			return;
		}

		if (response.status === 404) {
			view = { status: 'not-found' };
			return;
		}

		if (!response.ok) {
			const text =
				response.status === 400
					? 'The quiz display name is invalid. Nothing has been written.'
					: 'The quiz could not be saved. Try again.';
			notice = { tone: 'error', text };
			return;
		}

		const saved = (await response.json()) as AdminQuizNameSaveResponse;
		if (view !== current) return;
		current.quiz = saved.quiz;
		current.nameDraft = saved.quiz.name;
		notice = { tone: 'ok', text: 'Quiz display name saved.' };
	}

	function questionHref(code: string, number: number): string {
		return resolve('/quizzes/[code]/questions/[number]', {
			code,
			number: String(number)
		});
	}
</script>

{#if view.status === 'loading'}
	<p class="muted">Loading quiz…</p>
{:else if view.status === 'not-found'}
	<section class="panel sign-in">
		<h2>Quiz not found</h2>
		<p>This Quiz does not exist.</p>
		<a class="button button-quiet" href={resolve('/')}>Back to Admin home</a>
	</section>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>Quiz unavailable</h2>
		<p>{view.message}</p>
		<button class="button button-quiet" type="button" onclick={() => void load(params.code)}>
			Retry
		</button>
	</section>
{:else}
	<p class="crumbs">
		<a href={resolve('/')}>← Admin home</a>
	</p>

	{#if notice}
		<p class="notice" class:notice-error={notice.tone === 'error'} role="alert">{notice.text}</p>
	{/if}

	<section class="editor-panel" aria-labelledby="quiz-heading">
		<div class="editor-heading">
			<div>
				<p class="eyebrow">Quiz</p>
				<h2 id="quiz-heading">{view.quiz.name}</h2>
			</div>
			{#if view.quiz.adminTouched}
				<span class="admin-touched">Admin-touched</span>
			{:else}
				<span class="muted">Not admin-touched</span>
			{/if}
		</div>

		<div class="section-fields">
			<label class="section-name">
				<span>Quiz Code</span>
				<input type="text" value={view.quiz.code} readonly aria-readonly="true" />
			</label>
			<label class="section-name">
				<span>Display name</span>
				<input type="text" bind:value={view.nameDraft} maxlength="200" />
			</label>
		</div>

		<div class="editor-actions">
			<button
				class="button"
				type="button"
				onclick={() => void saveName()}
				disabled={view.busy}
			>
				{view.busy ? 'Saving…' : 'Save name'}
			</button>
		</div>
	</section>

	<section class="topics-panel" aria-labelledby="questions-heading">
		<div class="table-heading">
			<h2 id="questions-heading">Questions</h2>
			<p>
				Questions arrive with Quiz installation and cannot be added, deleted or renumbered
				here.
			</p>
		</div>

		{#if view.questions.length === 0}
			<p class="topic-empty">This Quiz has no Questions.</p>
		{:else}
			<table>
				<thead>
					<tr>
						<th class="number" scope="col">#</th>
						<th scope="col">Question</th>
						<th scope="col">Shape</th>
					</tr>
				</thead>
				<tbody>
					{#each view.questions as question (question.number)}
						<tr>
							<td class="number">
								<a
									class="name-link"
									href={questionHref(view.quiz.code, question.number)}
								>
									{question.number}
								</a>
							</td>
							<td class="question-text">
								<a
									class="name-link"
									href={questionHref(view.quiz.code, question.number)}
								>
									{question.text}
								</a>
							</td>
							<td>
								{#if question.slots.length === 0}
									Slot-less
								{:else}
									{question.slots.length}
									Slot{question.slots.length === 1 ? '' : 's'}
									<span class="muted">({question.slots.join(', ')})</span>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</section>

	<section class="topics-panel" aria-labelledby="roster-heading">
		<div class="table-heading">
			<h2 id="roster-heading">Learners</h2>
			<p>Every learner with a Group, including those who have not started.</p>
		</div>

		{#if view.roster.length === 0}
			<p class="topic-empty">No learners have chosen a Group yet.</p>
		{:else}
			<table>
				<thead>
					<tr>
						<th scope="col">Learner</th>
						<th scope="col">Group</th>
						<th scope="col">Blind Result</th>
						<th class="count" scope="col">Rating</th>
						<th scope="col">Open Blind Run</th>
						<th scope="col">Feedback Run</th>
					</tr>
				</thead>
				<tbody>
					{#each view.roster as learner (learner.telegramId)}
						<tr>
							<td class="name">
								<a
									class="name-link"
									href={resolve('/quizzes/[code]/learners/[telegramId]', {
										code: view.quiz.code,
										telegramId: String(learner.telegramId)
									})}
								>
									{learner.displayName}
								</a>
							</td>
							<td>{learner.group}</td>
							<td>
								{#if learner.blindResult}
									{learner.blindResult.right} right / {learner.blindResult.failed} failed /
									{learner.blindResult.total} total
								{:else}
									<span class="muted">None</span>
								{/if}
							</td>
							<td class="count">
								{#if learner.rating !== null}
									{learner.rating}%
								{:else}
									<span class="muted">—</span>
								{/if}
							</td>
							<td>
								{#if learner.openBlindRun}
									{learner.openBlindRun.answered}/{learner.openBlindRun.total}
								{:else}
									<span class="muted">None</span>
								{/if}
							</td>
							<td>
								{#if learner.feedbackRun}
									{learner.feedbackRun.right} right / {learner.feedbackRun.wrong} wrong /
									{learner.feedbackRun.total} total
								{:else}
									<span class="muted">None</span>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</section>
{/if}
