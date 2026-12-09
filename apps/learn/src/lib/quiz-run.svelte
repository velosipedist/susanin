<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		finishReady,
		firstUnansweredIndex,
		focusedSlotPosition,
		nextReady,
		nextUnansweredIndex,
		questionAnswered,
		replyChoicesComplete,
		runProgressFraction,
		type QuizBlindRunView,
		type QuizFeedbackReveals,
		type QuizFeedbackRunView,
		type QuizOptionView,
		type QuizQuestionView,
		type QuizReplyChoice,
		type QuizResultCounts,
		type QuizRunReplies,
		type QuizRunView
	} from '@susanin/shared';
	import {
		finishBlindRun,
		finishFeedbackRun,
		restartBlindRun,
		saveBlindDontKnow,
		saveBlindReply,
		saveFeedbackReply,
		startBlindRun,
		startFeedbackRun,
		type FeedbackRunLoadResult,
		type QuizRunLoadResult,
		type SessionStatus
	} from '#lib/api';
	import {
		applyOptionChoice,
		createQuizDisplay,
		type QuizDisplay,
		type QuizDisplayOptionSet
	} from '#lib/quiz-display';
	import { statusMessage } from '#lib/status';

	type Segment = { kind: 'text'; text: string } | { kind: 'slot'; position: number };
	type Mode = 'blind' | 'feedback';
	type RunLoad = QuizRunLoadResult | FeedbackRunLoadResult;

	let { mode, code }: { mode: Mode; code: string } = $props();

	let load = $state<RunLoad | null>(null);
	let run = $state<QuizRunView | QuizFeedbackRunView | null>(null);
	let display = $state<QuizDisplay | null>(null);
	let replies = $state<QuizRunReplies>({});
	let dontKnow = $state<number[]>([]);
	let reveals = $state<QuizFeedbackReveals>({});
	let index = $state(0);
	let activeSlot = $state<number | null>(null);
	let busy = $state(false);
	let error = $state('');
	let promptOptions = $state(false);
	let showExit = $state(false);
	let showFinish = $state(false);
	let showRestart = $state(false);
	let finished = $state<{ name: string; counts: QuizResultCounts } | null>(null);

	onMount(async () => {
		if (!code) {
			load = { status: 'not-found' };
			return;
		}

		const result = mode === 'feedback' ? await startFeedbackRun(code) : await startBlindRun(code);
		load = result;
		if (result.status === 'ready') adoptRun(result.run);
	});

	const question = $derived(run ? (run.questions[index] ?? null) : null);
	const answered = $derived(run ? answeredFlags(run, replies) : []);
	const answeredCount = $derived(answered.filter(Boolean).length);
	const total = $derived(run?.questions.length ?? 0);
	const allAnswered = $derived(finishReady(answered));
	const progress = $derived(Math.round(runProgressFraction(answeredCount, total) * 100));
	const message = $derived(loadMessage(load?.status ?? null));

	const currentChoices = $derived(question ? (replies[String(question.number)] ?? []) : []);
	const currentReveal = $derived(
		question && mode === 'feedback' ? (reveals[String(question.number)] ?? null) : null
	);
	const currentMarked = $derived(question ? dontKnow.includes(question.number) : false);
	const marked = $derived(currentMarked && currentChoices.length === 0);
	const emptyDisplaySet: QuizDisplayOptionSet = { options: [], chosenText: '', feedback: null };

	function displaySetFor(slot: number | null): QuizDisplayOptionSet {
		if (!question || !display) return emptyDisplaySet;
		return display.resolve(question.number, slot, currentChoices, currentReveal);
	}

	const submitted = $derived(currentReveal !== null);
	const currentComplete = $derived(
		question ? replyChoicesComplete(question, currentChoices) : false
	);
	const segments = $derived(question ? questionSegments(question) : []);
	const visibleSlot = $derived(question ? focusedSlotPosition(question, activeSlot) : null);
	const visibleOptions = $derived(displaySetFor(visibleSlot).options);
	const nextLabel = $derived(allAnswered ? 'Finish' : 'Next');
	const nextDisabled = $derived(
		question !== null && !nextReady(question, currentChoices) && !currentMarked
	);

	function loadMessage(status: RunLoad['status'] | null): string {
		if (!status) return 'Loading your Quiz Run…';
		if (status === 'not-found') return 'This Quiz is no longer installed.';
		if (status === 'not-available') {
			return 'Learn opens after a Blind Run with failed Questions.';
		}
		if (status === 'unavailable') {
			return 'Susanin is unavailable right now. Try again in a moment.';
		}
		return statusMessage(status, 'Loading your Quiz Run…');
	}

	function answeredFlags(
		current: QuizRunView,
		currentReplies: QuizRunReplies,
		markedNumbers: number[] = dontKnow
	): boolean[] {
		if (mode === 'feedback') {
			return current.questions.map((item) => reveals[String(item.number)] !== undefined);
		}
		return current.questions.map((item) =>
			questionAnswered(
				item,
				currentReplies[String(item.number)] ?? [],
				markedNumbers.includes(item.number)
			)
		);
	}

	function applyRun(next: QuizBlindRunView | QuizFeedbackRunView) {
		run = next;
		replies = next.replies;
		dontKnow = 'dontKnow' in next ? next.dontKnow : [];
		reveals = mode === 'feedback' && 'reveals' in next ? next.reveals : {};
		finished = null;
	}

	function adoptRun(next: QuizBlindRunView | QuizFeedbackRunView) {
		applyRun(next);
		display = createQuizDisplay(next.questions);
		error = '';
		const flags = answeredFlags(next, next.replies);
		const first = firstUnansweredIndex(flags);
		index = first ?? Math.max(0, next.questions.length - 1);
		focusFirstUnfilled();
	}

	/** Shows the Question text with each `{n}` marker as an inline Slot button. */
	function questionSegments(item: QuizQuestionView): Segment[] {
		if (item.slots.length === 0) return [{ kind: 'text', text: item.text }];

		if (item.slots.length === 1 && !item.text.includes('{1}')) {
			return [
				{ kind: 'text', text: `${item.text} ` },
				{ kind: 'slot', position: item.slots[0].position }
			];
		}

		const segments: Segment[] = [];
		const marker = /\{(\d+)\}/g;
		let last = 0;
		let match: RegExpExecArray | null;

		while ((match = marker.exec(item.text)) !== null) {
			if (match.index > last) {
				segments.push({ kind: 'text', text: item.text.slice(last, match.index) });
			}
			const position = Number(match[1]);
			if (item.slots.some((slot) => slot.position === position)) {
				segments.push({ kind: 'slot', position });
			} else {
				segments.push({ kind: 'text', text: match[0] });
			}
			last = match.index + match[0].length;
		}

		if (last < item.text.length) {
			segments.push({ kind: 'text', text: item.text.slice(last) });
		}
		return segments;
	}

	function unfilledSlots(item: QuizQuestionView, choices: QuizReplyChoice[]): number[] {
		const filled = new Set(choices.map((choice) => choice.slot));
		return item.slots.map((slot) => slot.position).filter((position) => !filled.has(position));
	}

	function nextUnfilledSlot(
		item: QuizQuestionView,
		choices: QuizReplyChoice[],
		from: number | null
	): number | null {
		const empty = unfilledSlots(item, choices);
		if (empty.length === 0) return null;

		const positions = item.slots.map((slot) => slot.position);
		const start = from === null ? -1 : positions.indexOf(from);
		for (let step = 1; step <= positions.length; step += 1) {
			const position = positions[(start + step + positions.length) % positions.length];
			if (empty.includes(position)) return position;
		}
		return empty[0] ?? null;
	}

	/** Whether the stored run already resolves this Question with Don't know. */
	function hasMarker(item: QuizQuestionView): boolean {
		return dontKnow.includes(item.number);
	}

	/** Focuses the next unfilled Slot or asks for a whole answer; false when not ready. */
	function ensureAnswered(): boolean {
		const item = question;
		if (!item) return false;
		if (hasMarker(item)) return true;

		if (item.slots.length > 0) {
			const empty = unfilledSlots(item, currentChoices);
			if (empty.length > 0) {
				activeSlot = nextUnfilledSlot(item, currentChoices, activeSlot);
				return false;
			}
			return true;
		}

		if (!currentComplete) {
			promptOptions = true;
			error = 'Choose one Option for this Question.';
			return false;
		}
		return true;
	}

	function focusFirstUnfilled() {
		const item = question;
		if (!item || item.slots.length === 0) {
			activeSlot = null;
			return;
		}
		activeSlot = unfilledSlots(item, currentChoices)[0] ?? null;
	}

	function openQuestion(nextIndex: number) {
		index = nextIndex;
		error = '';
		promptOptions = false;
		focusFirstUnfilled();
	}

	function selectSlot(position: number) {
		if (busy) return;
		error = '';
		promptOptions = false;
		activeSlot = position;
	}

	function choose(option: QuizOptionView) {
		const item = question;
		if (!item || busy || submitted) return;

		const choices = applyOptionChoice(
			item,
			replies[String(item.number)] ?? [],
			activeSlot,
			option.id
		);
		replies = { ...replies, [String(item.number)]: choices };
		error = '';
		promptOptions = false;

		if (visibleSlot !== null) {
			activeSlot = nextUnfilledSlot(item, choices, visibleSlot) ?? visibleSlot;
		}
	}

	/**
	 * Saves the current Blind Question when it is fully answered; partial picks on
	 * a marked Question are discarded so the marker stays the committed reply.
	 */
	async function saveBlindQuestion(): Promise<boolean> {
		const item = question;
		if (!run || !item) return false;

		const choices = replies[String(item.number)] ?? [];
		if (!replyChoicesComplete(item, choices)) {
			if (hasMarker(item) && choices.length > 0) {
				replies = { ...replies, [String(item.number)]: [] };
			}
			return true;
		}

		const result = await saveBlindReply(run.code, item.number, choices);

		if (result.status === 'ready') {
			run = result.run;
			replies = result.run.replies;
			return true;
		}

		error = replyFailure(result.status);
		return false;
	}

	async function ensureBlindSaved(): Promise<boolean> {
		busy = true;
		const saved = await saveBlindQuestion();
		busy = false;
		return saved;
	}

	async function next() {
		if (mode === 'feedback') return feedbackNext();
		return blindNext();
	}

	async function blindNext() {
		const item = question;
		if (!run || !item || busy || !ensureAnswered()) return;

		busy = true;
		error = '';
		const saved = await saveBlindQuestion();
		if (!saved) {
			busy = false;
			return;
		}

		const flags = answeredFlags(run, replies);
		if (finishReady(flags)) {
			showFinish = true;
			busy = false;
			return;
		}

		const nextIndex = nextUnansweredIndex(run.questions.length, index, flags);
		if (nextIndex !== null) openQuestion(nextIndex);
		busy = false;
	}

	/** Feedback submits and reveals first; the following Next advances. */
	async function feedbackNext() {
		const item = question;
		if (!run || !item || busy) return;

		if (!currentReveal) {
			if (!ensureAnswered()) return;

			busy = true;
			error = '';
			const result = await saveFeedbackReply(run.code, item.number, currentChoices);
			busy = false;

			if (result.status === 'ready') {
				applyRun(result.run);
				return;
			}
			error = replyFailure(result.status);
			return;
		}

		const flags = answeredFlags(run, replies);
		if (finishReady(flags)) {
			await finishRun();
			return;
		}

		const nextIndex = nextUnansweredIndex(run.questions.length, index, flags);
		if (nextIndex !== null) openQuestion(nextIndex);
	}

	async function goBack() {
		if (index === 0 || busy) return;
		if (mode === 'feedback') {
			openQuestion(index - 1);
			return;
		}
		const saved = await ensureBlindSaved();
		if (!saved) return;
		openQuestion(index - 1);
	}

	/** Resolves the current Blind Question as Don't know, discarding local picks. */
	async function markDontKnow() {
		const item = question;
		if (!run || !item || busy) return;

		const alreadyMarked = hasMarker(item);
		replies = { ...replies, [String(item.number)]: [] };
		error = '';
		promptOptions = false;

		if (!alreadyMarked) {
			busy = true;
			const result = await saveBlindDontKnow(run.code, item.number);
			busy = false;

			if (result.status !== 'ready') {
				error = replyFailure(result.status);
				return;
			}
			applyRun(result.run);
		}

		const flags = answeredFlags(run, replies, dontKnow);
		if (finishReady(flags)) {
			showFinish = true;
			return;
		}

		const nextIndex = nextUnansweredIndex(run.questions.length, index, flags);
		if (nextIndex !== null) openQuestion(nextIndex);
	}

	async function leaveRun() {
		if (busy) return;
		showExit = false;
		if (mode === 'feedback') {
			await goto(resolve('/quizzes'));
			return;
		}
		const saved = await ensureBlindSaved();
		if (!saved) return;
		await goto(resolve('/quizzes'));
	}

	async function confirmRestart() {
		if (!run || busy) return;
		showRestart = false;
		busy = true;
		error = '';

		const result = await restartBlindRun(run.code);
		busy = false;

		if (result.status === 'ready') {
			adoptRun(result.run);
			return;
		}
		error = loadFailure(result.status);
	}

	async function confirmFinish() {
		if (!run || busy) return;
		showFinish = false;
		await finishRun();
	}

	async function finishRun() {
		if (!run || busy) return;
		busy = true;
		error = '';

		const name = run.name;
		const result =
			mode === 'feedback'
				? await finishFeedbackRun(run.code)
				: await finishBlindRun(run.code);
		busy = false;

		if (result.status === 'ready') {
			finished = { name, counts: result.counts };
			run = null;
			return;
		}

		if (result.status === 'incomplete') {
			error = 'Answer every Question before finishing.';
		} else if (result.status === 'locked') {
			error =
				mode === 'feedback'
					? 'This Feedback Run is already finished.'
					: 'This Blind Run is already finished.';
		} else {
			error = loadFailure(result.status);
		}
	}

	function replyFailure(status: SessionStatus | 'rejected' | 'locked'): string {
		switch (status) {
			case 'rejected':
				return 'That reply was not complete. Answer every blank and try again.';
			case 'locked':
				return mode === 'feedback'
					? 'This reply is already submitted.'
					: 'This Blind Run is already finished.';
			case 'signed-out':
				return 'Your session has ended. Open Susanin from the bot again.';
			case 'onboarding-required':
				return 'Join the tour with the invite code in the bot, then choose your group.';
			case 'group-required':
				return 'Choose your group in the bot before opening Susanin.';
			default:
				return 'That reply could not be saved. Try again in a moment.';
		}
	}

	function loadFailure(status: SessionStatus | 'not-found'): string {
		if (status === 'not-found') return 'This Quiz is no longer installed.';
		if (status === 'unavailable') {
			return 'Susanin is unavailable right now. Try again in a moment.';
		}
		return replyFailure(status);
	}
</script>

<svelte:head>
	<title>{mode === 'feedback' ? 'Susanin · Learn' : 'Susanin · Quiz Run'}</title>
</svelte:head>

{#if finished}
<main class="result">
	<header class="result-header">
		<p class="eyebrow">
			{mode === 'feedback' ? 'Feedback complete' : 'Blind Run complete'}
		</p>
		<h1>{finished.name}</h1>
	</header>

	<section class="result-counts" aria-label="Run result">
		<p class="result-primary">
			{finished.counts.correct}<span class="result-slash">/</span>{finished.counts.total}
		</p>
		<p class="result-copy">Questions answered right</p>
		<p class="result-failed">
			{finished.counts.failed}
			{finished.counts.failed === 1 ? 'Question failed' : 'Questions failed'}
		</p>
	</section>

	<div class="result-actions">
		{#if mode === 'blind' && finished.counts.failed > 0}
			<a class="result-learn" href={resolve('/quizzes/[code]/learn', { code })}>
				Learn Failures
			</a>
		{/if}
		<a class="result-back" href={resolve('/quizzes')}>Back</a>
	</div>
</main>
{:else if run && question}
<main class="run">
	<header class="run-header">
		<button class="chevron" type="button" aria-label="Leave this run" onclick={() => (showExit = true)}>
			<span aria-hidden="true">‹</span>
		</button>
		<p class="run-count">Question {index + 1} of {total}</p>
		{#if mode === 'blind'}
			<button class="restart" type="button" onclick={() => (showRestart = true)}>Start over</button>
		{:else}
			<span class="run-kind">Feedback</span>
		{/if}
	</header>

	<div
		class="run-bar"
		role="progressbar"
		aria-label="Run progress"
		aria-valuemin="0"
		aria-valuemax="100"
		aria-valuenow={progress}
	>
		<span class="run-bar-fill" style:width={`${progress}%`}></span>
	</div>

	<article class="question-card" aria-labelledby="question-title">
		<p class="question-eyebrow">Question {question.number}</p>
		<h1 class="question-text" id="question-title">
			{#each segments as segment}
				{#if segment.kind === 'text'}{segment.text}{:else}
					{@const blank = displaySetFor(segment.position)}
					<button
						class="blank"
						class:blank-filled={blank.chosenText !== ''}
						class:blank-active={visibleSlot === segment.position}
						class:blank-correct={blank.feedback === 'correct'}
						class:blank-wrong={blank.feedback === 'wrong'}
						type="button"
						disabled={busy}
						aria-label="Blank {segment.position}{blank.chosenText
							? `, ${blank.chosenText}`
							: ''}"
						onclick={() => selectSlot(segment.position)}
					>
						{blank.chosenText}
					</button>
				{/if}
			{/each}
		</h1>
		{#if submitted}
			<p class="question-hint">
				{#if question.slots.length > 0}
					This reply is locked. Tap a blank to review its Options.
				{:else}
					This reply is locked. The correct answer is highlighted below.
				{/if}
			</p>
		{:else if question.slots.length > 0}
			<p class="question-hint">Choose one Option for every blank.</p>
		{:else}
			<p class="question-hint">Choose the correct whole answer.</p>
		{/if}
	</article>

	{#if question.slots.length === 0 || visibleSlot !== null}
		<section class="options-panel" class:options-prompt={promptOptions}>
			<h2 class="options-title">
				{#if visibleSlot !== null && submitted}
					Blank {visibleSlot}
				{:else if visibleSlot !== null}
					Blank {visibleSlot}: choose an Option
				{:else if submitted}
					Answer
				{:else}
					Choose an Option
				{/if}
			</h2>
			<ol class="option-list">
				{#each visibleOptions as displayed}
					<li>
						<button
							class="option"
							class:option-chosen={displayed.chosen}
							class:option-correct={displayed.feedback === 'correct'}
							class:option-wrong={displayed.feedback === 'wrong'}
							type="button"
							disabled={busy || submitted}
							onclick={() => choose(displayed.option)}
						>
							<span class="option-letter" aria-hidden="true">{displayed.letter}</span>
							<span class="option-text">{displayed.option.text}</span>
						</button>
					</li>
				{/each}
			</ol>
		</section>
	{/if}

	{#if error}
		<p class="run-error" role="alert">{error}</p>
	{/if}

	<nav class="run-nav" aria-label="Question navigation">
		<button
			class="nav-back"
			type="button"
			disabled={index === 0 || busy}
			onclick={() => void goBack()}
		>
			Back
		</button>
		{#if mode === 'blind'}
			<button
				class="nav-dont-know"
				class:nav-dont-know-marked={marked}
				type="button"
				aria-pressed={marked}
				disabled={busy}
				onclick={() => void markDontKnow()}
			>
				Don't know
			</button>
		{/if}
		<button
			class="nav-next"
			type="button"
			disabled={busy || nextDisabled}
			onclick={() => void next()}
		>
			{busy ? 'Saving…' : nextLabel}
		</button>
	</nav>
</main>
{:else}
<main class="status">
	<p>{message}</p>
</main>
{/if}

{#if showExit}
	<div class="dialog-backdrop">
		<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="exit-title">
			<h2 class="dialog-title" id="exit-title">Leave this run?</h2>
			<p class="dialog-copy">
				{mode === 'feedback'
					? 'Submitted replies are saved and the pass resumes where you left it. Results appear only after you finish every Question.'
					: 'Your replies are saved and the run resumes where you left it. Results appear only after you finish every Question.'}
			</p>
			<div class="dialog-actions">
				<button class="dialog-cancel" type="button" onclick={() => (showExit = false)}>
					Keep going
				</button>
				<button class="dialog-confirm" type="button" onclick={() => void leaveRun()}>
					Exit
				</button>
			</div>
		</div>
	</div>
{/if}

{#if mode === 'blind' && showFinish}
	<div class="dialog-backdrop">
		<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="finish-title">
			<h2 class="dialog-title" id="finish-title">Finish this Blind Run?</h2>
			<p class="dialog-copy">
				Results appear after finishing, and the Feedback practice for this Quiz will be
				cleared.
			</p>
			<div class="dialog-actions">
				<button class="dialog-cancel" type="button" onclick={() => (showFinish = false)}>
					Keep going
				</button>
				<button class="dialog-confirm" type="button" onclick={() => void confirmFinish()}>
					Finish
				</button>
			</div>
		</div>
	</div>
{/if}

{#if mode === 'blind' && showRestart}
	<div class="dialog-backdrop">
		<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="restart-title">
			<h2 class="dialog-title" id="restart-title">Start over?</h2>
			<p class="dialog-copy">
				This discards every reply in this unfinished Blind Run. Any completed Blind Result is
				left untouched until the new run's first reply.
			</p>
			<div class="dialog-actions">
				<button class="dialog-cancel" type="button" onclick={() => (showRestart = false)}>
					Keep going
				</button>
				<button class="dialog-confirm" type="button" onclick={() => void confirmRestart()}>
					Start over
				</button>
			</div>
		</div>
	</div>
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

	.run {
		width: 100%;
		max-width: 430px;
		min-height: 100dvh;
		margin: 0 auto;
		padding: 0.9rem 1.15rem calc(6.5rem + env(safe-area-inset-bottom));
	}

	.run-header {
		display: grid;
		grid-template-columns: 2.5rem 1fr auto;
		align-items: center;
		gap: 0.5rem;
	}

	.chevron {
		display: grid;
		place-items: center;
		width: 2.5rem;
		height: 2.5rem;
		border: 0;
		border-radius: 50%;
		background: transparent;
		font-size: 2rem;
		line-height: 1;
		color: #14221a;
		cursor: pointer;
	}

	.chevron:active {
		background: #e6ece2;
	}

	.run-count {
		margin: 0;
		text-align: center;
		font-size: 0.86rem;
		font-weight: 650;
		color: #4d5d52;
		font-variant-numeric: tabular-nums;
	}

	.restart {
		border: 0;
		background: transparent;
		padding: 0.35rem 0.15rem;
		font: inherit;
		font-size: 0.74rem;
		font-weight: 650;
		color: #5f6f63;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	.run-kind {
		justify-self: end;
		font-size: 0.68rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.run-bar {
		display: block;
		height: 5px;
		margin: 0.35rem 0 1.1rem;
		border-radius: 999px;
		background: #e1e7dc;
		overflow: hidden;
	}

	.run-bar-fill {
		display: block;
		height: 100%;
		border-radius: inherit;
		background: #2f5fa8;
		transition: width 180ms ease;
	}

	.question-card {
		background: #fff;
		border: 1px solid #e1e7dc;
		border-radius: 24px;
		padding: 1.2rem 1.1rem;
		box-shadow: 0 10px 26px rgba(20, 34, 26, 0.06);
	}

	.question-eyebrow {
		margin: 0;
		font-size: 0.72rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.question-text {
		margin: 0.45rem 0 0;
		font-size: 1.1rem;
		font-weight: 600;
		line-height: 1.55;
		letter-spacing: -0.01em;
	}

	.question-hint {
		margin: 0.9rem 0 0;
		font-size: 0.78rem;
		color: #6d7c71;
	}

	.blank {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 6em;
		max-width: 100%;
		min-height: 1.9em;
		margin: 0 0.12em;
		padding: 0.08em 0.45em;
		border: 0;
		border-bottom: 2px solid #9db3dc;
		border-radius: 6px 6px 0 0;
		background: #eef3fc;
		font: inherit;
		font-size: 0.92em;
		font-weight: 650;
		line-height: 1.3;
		color: #23467f;
		vertical-align: baseline;
		cursor: pointer;
	}

	.blank-filled {
		border-bottom-color: #2f5fa8;
		background: #e1ebfb;
	}

	.blank-active {
		outline: 2px solid #2f5fa8;
		outline-offset: 2px;
	}

	.blank-correct {
		border-bottom-color: #2f7d4f;
		background: #e3f2e8;
		color: #1f5c39;
	}

	.blank-wrong {
		border-bottom-color: #b4453b;
		background: #fbe8e6;
		color: #8b2f27;
	}

	.options-panel {
		margin-top: 0.9rem;
		background: #fff;
		border: 1px solid #e1e7dc;
		border-radius: 22px;
		padding: 1rem;
		box-shadow: 0 8px 22px rgba(20, 34, 26, 0.05);
	}

	.options-prompt {
		outline: 2px solid #2f5fa8;
		outline-offset: 2px;
	}

	.options-title {
		margin: 0 0 0.65rem;
		font-size: 0.8rem;
		font-weight: 700;
		letter-spacing: 0.02em;
		color: #4d5d52;
	}

	.option-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.5rem;
	}

	.option {
		display: flex;
		align-items: flex-start;
		gap: 0.65rem;
		width: 100%;
		padding: 0.72rem 0.75rem;
		border: 1px solid #dce4d7;
		border-radius: 14px;
		background: #fff;
		text-align: left;
		font: inherit;
		font-size: 0.9rem;
		line-height: 1.4;
		color: #26352b;
		cursor: pointer;
	}

	.option-chosen {
		border-color: #2f5fa8;
		background: #eef3fc;
		color: #1e3f74;
	}

	.option-correct {
		border-color: #2f7d4f;
		background: #e3f2e8;
		color: #1f5c39;
	}

	.option-wrong {
		border-color: #b4453b;
		background: #fbe8e6;
		color: #8b2f27;
	}

	.option-letter {
		display: grid;
		place-items: center;
		flex: none;
		width: 1.45rem;
		height: 1.45rem;
		border-radius: 50%;
		background: #f1f4ee;
		color: #5f6f63;
		font-size: 0.72rem;
		font-weight: 700;
	}

	.option-chosen .option-letter {
		background: #2f5fa8;
		color: #fff;
	}

	.option-correct .option-letter {
		background: #2f7d4f;
		color: #fff;
	}

	.option-wrong .option-letter {
		background: #b4453b;
		color: #fff;
	}

	.option-text {
		flex: 1;
		min-width: 0;
	}

	.run-error {
		margin: 0.9rem 0 0;
		padding: 0.65rem 0.8rem;
		border-radius: 12px;
		background: #fbe8e6;
		font-size: 0.82rem;
		color: #9c352d;
	}

	.run-nav {
		position: fixed;
		inset: auto 0 0;
		z-index: 10;
		display: flex;
		gap: 0.55rem;
		width: 100%;
		max-width: 430px;
		margin: 0 auto;
		padding: 0.8rem 1.15rem calc(0.8rem + env(safe-area-inset-bottom));
		background: rgba(241, 244, 238, 0.96);
		border-top: 1px solid #e1e7dc;
		backdrop-filter: blur(10px);
	}

	.nav-back,
	.nav-dont-know,
	.nav-next {
		border-radius: 14px;
		padding: 0.8rem 0.9rem;
		font: inherit;
		font-size: 0.9rem;
		font-weight: 650;
		cursor: pointer;
	}

	.nav-back {
		flex: 0 0 24%;
		border: 1px solid #d9e1d4;
		background: #fff;
		color: #3c4a3f;
	}

	.nav-back:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.nav-dont-know {
		flex: 0 0 28%;
		border: 1px solid #d9e1d4;
		background: #fff;
		color: #5f6f63;
	}

	.nav-dont-know-marked {
		border-color: #2f5fa8;
		background: #eef3fc;
		color: #1e3f74;
	}

	.nav-next {
		flex: 1;
		border: 1px solid #2f5fa8;
		background: #2f5fa8;
		color: #fff;
	}

	.nav-dont-know:disabled {
		opacity: 0.7;
		cursor: progress;
	}

	.nav-next:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.result {
		width: 100%;
		max-width: 430px;
		margin: 0 auto;
		padding: 2rem 1.15rem calc(2rem + env(safe-area-inset-bottom));
	}

	.result-header h1 {
		margin: 0.2rem 0 0;
		font-size: 1.8rem;
		line-height: 1.15;
		letter-spacing: -0.02em;
	}

	.eyebrow {
		margin: 0 0 0.2rem;
		font-size: 0.72rem;
		font-weight: 700;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.result-counts {
		margin-top: 1rem;
		padding: 1.4rem 1.2rem;
		border: 1px solid #cfdcf3;
		border-radius: 22px;
		background: #fff;
		box-shadow: 0 8px 22px rgba(20, 34, 26, 0.05);
	}

	.result-primary {
		margin: 0;
		font-size: 2.6rem;
		line-height: 1;
		font-weight: 700;
		letter-spacing: -0.04em;
		color: #2f5fa8;
		font-variant-numeric: tabular-nums;
	}

	.result-slash {
		margin: 0 0.08em;
		font-size: 1.7rem;
		font-weight: 600;
		color: #90a095;
	}

	.result-copy {
		margin: 0.35rem 0 0;
		font-size: 0.9rem;
		color: #3c4a3f;
	}

	.result-failed {
		margin: 0.9rem 0 0;
		font-size: 0.82rem;
		font-weight: 650;
		color: #9c352d;
	}

	.result-actions {
		display: flex;
		gap: 0.6rem;
		margin-top: 1rem;
	}

	.result-actions a {
		flex: 1;
	}

	.result-learn {
		display: grid;
		place-items: center;
		padding: 0.85rem 1rem;
		border: 1px solid #2f5fa8;
		border-radius: 14px;
		background: #2f5fa8;
		font-size: 0.92rem;
		font-weight: 650;
		color: #fff;
		text-decoration: none;
	}

	.result-back {
		display: grid;
		place-items: center;
		padding: 0.85rem 1rem;
		border: 1px solid #d9e1d4;
		border-radius: 14px;
		background: #fff;
		font-size: 0.92rem;
		font-weight: 650;
		color: #3c4a3f;
		text-decoration: none;
	}

	.dialog-backdrop {
		position: fixed;
		inset: 0;
		z-index: 50;
		display: grid;
		place-items: center;
		padding: 1.25rem;
		background: rgba(20, 34, 26, 0.42);
	}

	.dialog {
		width: 100%;
		max-width: 360px;
		background: #fff;
		border-radius: 20px;
		padding: 1.3rem 1.2rem 1.1rem;
		box-shadow: 0 18px 40px rgba(20, 34, 26, 0.24);
	}

	.dialog-title {
		margin: 0;
		font-size: 1.15rem;
	}

	.dialog-copy {
		margin: 0.5rem 0 0;
		font-size: 0.88rem;
		line-height: 1.45;
		color: #4d5d52;
	}

	.dialog-actions {
		display: flex;
		gap: 0.6rem;
		margin-top: 1.1rem;
	}

	.dialog-actions button {
		flex: 1;
		border-radius: 12px;
		padding: 0.7rem 0.6rem;
		font: inherit;
		font-size: 0.82rem;
		font-weight: 650;
		cursor: pointer;
	}

	.dialog-cancel {
		border: 1px solid #d9e1d4;
		background: #fff;
		color: #3c4a3f;
	}

	.dialog-confirm {
		border: 1px solid #b4453b;
		background: #fbe8e6;
		color: #9c352d;
	}
</style>
