<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	import type {
		AdminQuizQuestionAnswer,
		AdminQuizQuestionEditor,
		AdminQuizQuestionSaveBody,
		AdminQuizQuestionSaveResponse
	} from '@susanin/shared';
	import { parseRouteId, putApi, request } from '../../../../../lib/api';

	let { params }: PageProps = $props();

	type State =
		| { status: 'loading' }
		| { status: 'not-found' }
		| { status: 'error'; message: string }
		| {
				status: 'ready';
				question: AdminQuizQuestionEditor;
				answers: AdminQuizQuestionAnswer[];
				busy: boolean;
		  };

	let view = $state<State>({ status: 'loading' });
	let notice = $state<{ tone: 'ok' | 'error'; text: string } | null>(null);
	let loadId = 0;

	$effect(() => {
		const code = params.code;
		const number = params.number;
		void load(code, number);
	});

	function cloneAnswers(
		answers: readonly AdminQuizQuestionAnswer[]
	): AdminQuizQuestionAnswer[] {
		return answers.map((answer) => ({
			slot: answer.slot,
			answer: answer.answer,
			distractors: [...answer.distractors]
		}));
	}

	async function load(code: string, rawNumber: string): Promise<void> {
		const id = ++loadId;
		view = { status: 'loading' };
		notice = null;

		const number = parseRouteId(rawNumber);
		if (number === undefined) {
			view = { status: 'not-found' };
			return;
		}

		const response = await request(
			`/api/admin/quizzes/${encodeURIComponent(code)}/questions/${number}`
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
			view = { status: 'error', message: 'Could not load this Question. Try again.' };
			return;
		}

		const question = (await response.json()) as AdminQuizQuestionEditor;
		if (id !== loadId) return;
		view = {
			status: 'ready',
			question,
			answers: cloneAnswers(question.answers),
			busy: false
		};
	}

	async function save(): Promise<void> {
		const current = view;
		if (current.status !== 'ready' || current.busy) return;

		current.busy = true;
		notice = null;
		const body: AdminQuizQuestionSaveBody = { answers: cloneAnswers(current.answers) };
		const response = await putApi(
			`/api/admin/quizzes/${encodeURIComponent(current.question.quizCode)}/questions/${current.question.number}`,
			body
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
			notice = {
				tone: 'error',
				text:
					response.status === 400
						? 'This Question is invalid. Answers and Distractors must be non-empty, distinct and different from the correct answer. Nothing has been written.'
						: 'The Question could not be saved. Try again.'
			};
			return;
		}

		const saved = (await response.json()) as AdminQuizQuestionSaveResponse;
		if (view !== current) return;
		current.question = saved.question;
		current.answers = cloneAnswers(saved.question.answers);
		notice = {
			tone: 'ok',
			text: `Question saved. Replies reset: ${saved.repliesReset}.`
		};
	}

	function answerLabel(slot: number | null): string {
		return slot === null ? 'Whole answer' : `Slot ${slot}`;
	}

	function markersText(question: AdminQuizQuestionEditor): string {
		if (question.markers.length === 0) return 'None';
		return question.markers.map((marker) => `{${marker}}`).join(' ');
	}

	function slotsText(question: AdminQuizQuestionEditor): string {
		if (question.slots.length === 0) return 'None (Slot-less)';
		return question.slots.join(', ');
	}

	function shapeText(question: AdminQuizQuestionEditor): string {
		if (question.shape === 'slot-less') return 'Slot-less';
		return `Slotted (${question.slotCount} ${question.slotCount === 1 ? 'Slot' : 'Slots'})`;
	}

	function quizHref(code: string): string {
		return resolve('/quizzes/[code]', { code });
	}
</script>

{#if view.status === 'loading'}
	<p class="muted">Loading Question…</p>
{:else if view.status === 'not-found'}
	<section class="panel sign-in">
		<h2>Question not found</h2>
		<p>This Quiz or Question does not exist.</p>
		<a class="button button-quiet" href={resolve('/')}>Back to Admin home</a>
	</section>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>Question unavailable</h2>
		<p>{view.message}</p>
		<button
			class="button button-quiet"
			type="button"
			onclick={() => void load(params.code, params.number)}
		>
			Retry
		</button>
	</section>
{:else}
	<p class="crumbs">
		<a href={quizHref(view.question.quizCode)}>← Quiz {view.question.quizCode}</a>
	</p>

	{#if notice}
		<p
			class="notice"
			class:notice-error={notice.tone === 'error'}
			role={notice.tone === 'error' ? 'alert' : 'status'}
		>
			{notice.text}
		</p>
	{/if}

	<section class="editor-panel" aria-labelledby="question-heading">
		<div class="editor-heading">
			<div>
				<p class="eyebrow">Question editor</p>
				<h2 id="question-heading">Question {view.question.number}</h2>
			</div>
		</div>

		<div class="section-fields">
			<label class="section-name">
				<span>Quiz Code</span>
				<input type="text" value={view.question.quizCode} readonly aria-readonly="true" />
			</label>
			<label class="section-name">
				<span>Question number</span>
				<input type="text" value={view.question.number} readonly aria-readonly="true" />
			</label>
			<label class="section-name">
				<span>Shape</span>
				<input type="text" value={shapeText(view.question)} readonly aria-readonly="true" />
			</label>
			<label class="section-name">
				<span>Markers</span>
				<input type="text" value={markersText(view.question)} readonly aria-readonly="true" />
			</label>
			<label class="section-name">
				<span>Slot positions</span>
				<input type="text" value={slotsText(view.question)} readonly aria-readonly="true" />
			</label>
		</div>

		<label class="section-name question-readonly">
			<span>Question text</span>
			<textarea rows="3" readonly aria-readonly="true">{view.question.text}</textarea>
		</label>

		<p class="muted">
			Question text, markers, Slot structure, number and Quiz Code are read-only. There is no
			pre-save diff: saving reports how many replies were reset. Changing a correct answer
			resets this Question's replies; changing Distractors keeps them.
		</p>
	</section>

	<section class="editor-panel" aria-labelledby="answers-heading">
		<div class="editor-heading">
			<div>
				<p class="eyebrow">Editable</p>
				<h2 id="answers-heading">Answers and Distractors</h2>
			</div>
		</div>

		{#each view.answers as answer (answer.slot)}
			<div class="answer-set">
				<h3>{answerLabel(answer.slot)}</h3>
				<label class="section-name">
					<span>Correct answer</span>
					<input type="text" bind:value={answer.answer} />
				</label>
				{#each answer.distractors as _distractor, distractorIndex (distractorIndex)}
					<label class="section-name">
						<span>Distractor {distractorIndex + 1}</span>
						<input type="text" bind:value={answer.distractors[distractorIndex]} />
					</label>
				{/each}
			</div>
		{/each}

		<div class="editor-actions">
			<button class="button" type="button" onclick={() => void save()} disabled={view.busy}>
				{view.busy ? 'Saving…' : 'Save Question'}
			</button>
			<a class="button button-quiet" href={quizHref(view.question.quizCode)}>Back to Quiz</a>
		</div>
	</section>
{/if}
