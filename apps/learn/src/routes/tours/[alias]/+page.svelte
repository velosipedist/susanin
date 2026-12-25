<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import {
		allTopicsState,
		currentTopicMilestone,
		gradeMilestoneField,
		milestoneStudyState,
		planTopicLeave,
		preselectedTopicIds,
		runFromSection,
		runnableTopics,
		startTopicStudyState,
		stepRun,
		switchTopicMilestone,
		toggleAllTopics,
		toggleMilestoneReveal,
		type FieldKey,
		type FieldStateValue,
		type MilestoneLeaveWrite,
		type Run,
		type SectionRun,
		type TopicCard,
		type TopicLeavePlan,
		type TopicStudyState,
		type TourRunKind
	} from '@susanin/shared';
	import {
		loadSectionRun,
		loadTourHome,
		loadTourHomeForSession,
		loadTourRun,
		saveMilestoneProgress,
		type TourHomeResult
	} from '#lib/api';
	import BackLink from '#lib/back-link.svelte';
	import { fieldLabel } from '#lib/card';
	import { overallStats, sectionStats } from '#lib/home';
	import { statusMessage } from '#lib/status';

	type NavAction = 'next' | 'back' | 'exit';

	const alias = $derived(page.params.alias ?? '');

	let result = $state<TourHomeResult | null>(null);
	let note = $state('');
	let runError = $state('');
	let openingSection = $state<number | null>(null);
	let startingRun = $state<TourRunKind | null>(null);
	let runFinished = $state(false);

	let run = $state<Run | null>(null);
	let cardIndex = $state(0);
	let topicState = $state<TopicStudyState | null>(null);
	let saving = $state(false);
	let pendingAction = $state<NavAction | null>(null);

	let sectionPicker = $state<SectionRun | null>(null);
	let pickerSelected = $state<number[]>([]);
	let allTopicsCheckbox = $state<HTMLInputElement | null>(null);

	onMount(async () => {
		const loaded = await loadTourHome(alias);
		if (loaded.status === 'not-found') {
			await goto(resolve('/tours'));
			return;
		}
		result = loaded;

		const section = requestedSection();
		if (section !== null && result.status === 'ready') {
			clearRequestedSection();
			await openSection(section);
		}
	});

	const home = $derived(result?.status === 'ready' ? result.home : null);
	const overall = $derived(home ? overallStats(home.sections) : null);
	const stops = $derived(home ? home.sections.map(sectionStats) : []);
	const firstName = $derived(home?.account.firstName ?? '');
	const longName = $derived(firstName.length > 15);

	const message = $derived(
		result === null || result.status === 'not-found'
			? 'Loading this Tour…'
			: statusMessage(result.status, 'Loading this Tour…')
	);

	const card = $derived(run ? (run.cards[cardIndex] ?? null) : null);
	const cardCount = $derived(run?.cards.length ?? 0);
	const milestone = $derived(
		card && topicState ? currentTopicMilestone(card, topicState) : null
	);
	const milestoneStudy = $derived(
		milestone && topicState
			? milestoneStudyState(topicState, milestone.id)
			: { verdicts: {}, revealed: null }
	);
	const verdicts = $derived(milestoneStudy.verdicts);
	const revealed = $derived(milestoneStudy.revealed);
	const milestoneIndex = $derived(topicState?.milestoneIndex ?? 0);
	const cardFields = $derived(milestone?.fields ?? []);
	const leavePlan = $derived(card && topicState ? planTopicLeave(card, topicState) : null);
	const partialMilestoneCount = $derived(leavePlan?.partialMilestoneIds.length ?? 0);
	const milestoneCount = $derived(card?.milestones.length ?? 0);
	const runPercent = $derived(
		cardCount === 0 ? 0 : Math.round(((cardIndex + 1) / cardCount) * 100)
	);

	const pickerTopics = $derived(sectionPicker ? runnableTopics(sectionPicker.cards) : []);
	const pickerAllState = $derived(allTopicsState(pickerTopics, pickerSelected));
	const pickerSelectedCount = $derived(
		pickerTopics.filter((topic) => pickerSelected.includes(topic.id)).length
	);

	$effect(() => {
		if (allTopicsCheckbox) {
			allTopicsCheckbox.indeterminate = pickerAllState === 'some';
		}
	});

	/** The Section requested by a deep link, if any. */
	function requestedSection(): number | null {
		const raw = new URLSearchParams(window.location.search).get('section');
		const number = Number(raw);
		return Number.isInteger(number) && number > 0 ? number : null;
	}

	/** Drops the deep-link query so a refresh or back navigation lands on this Tour's home. */
	function clearRequestedSection() {
		window.history.replaceState(null, '', window.location.pathname);
	}

	async function openSection(number: number) {
		if (openingSection !== null) return;

		openingSection = number;
		runError = '';
		note = '';
		sectionPicker = null;
		pickerSelected = [];

		const loaded = await loadSectionRun(alias, number);
		openingSection = null;

		if (loaded.status === 'ready') {
			const topics = runnableTopics(loaded.run.cards);
			if (topics.length === 0) {
				runError = 'That section has no authored content to train yet.';
				return;
			}
			sectionPicker = loaded.run;
			pickerSelected = preselectedTopicIds(topics);
			return;
		}

		switch (loaded.status) {
			case 'empty':
				runError = 'That section has no authored content to train yet.';
				break;
			case 'signed-out':
				runError = 'Your session has ended. Open Susanin from the bot again.';
				break;
			case 'unavailable':
				runError = 'That section could not be loaded. Try again in a moment.';
				break;
		}
	}

	function togglePickerTopic(topicId: number) {
		pickerSelected = pickerSelected.includes(topicId)
			? pickerSelected.filter((id) => id !== topicId)
			: [...pickerSelected, topicId];
	}

	function toggleAllPickerTopics() {
		pickerSelected = toggleAllTopics(pickerTopics, pickerSelected);
	}

	function confirmTopicSelection() {
		if (!sectionPicker) return;

		const selected = new Set(pickerSelected);
		const chosenIds = pickerTopics
			.filter((topic) => selected.has(topic.id))
			.map((topic) => topic.id);
		if (chosenIds.length === 0) return;

		const picker = sectionPicker;
		sectionPicker = null;
		pickerSelected = [];
		beginRun(runFromSection(picker, chosenIds));
	}

	function cancelTopicSelection() {
		sectionPicker = null;
		pickerSelected = [];
		runError = '';
	}

	async function startTourRun(kind: TourRunKind) {
		if (startingRun !== null) return;

		startingRun = kind;
		runError = '';
		note = '';

		const loaded = await loadTourRun(alias, kind);
		startingRun = null;

		if (loaded.status === 'ready') {
			beginRun(loaded.run);
			return;
		}

		switch (loaded.status) {
			case 'empty':
				note =
					kind === 'repeat-gaps'
						? 'Nothing to repeat — no section has a gap.'
						: 'No authored content to train yet.';
				break;
			case 'signed-out':
				runError = 'Your session has ended. Open Susanin from the bot again.';
				break;
			case 'unavailable':
				runError = 'That run could not be loaded. Try again in a moment.';
				break;
		}
	}

	function beginRun(next: Run) {
		run = next;
		runFinished = false;
		cardIndex = 0;
		startTopic(next.cards[0]);
	}

	function startTopic(card: TopicCard | undefined) {
		topicState = card ? startTopicStudyState(card) : null;
		pendingAction = null;
		runError = '';
	}

	function grade(key: FieldKey, value: FieldStateValue) {
		if (!card || !topicState) return;
		topicState = gradeMilestoneField(card, topicState, key, value);
	}

	function toggleReveal(key: FieldKey) {
		if (!card || !topicState) return;
		topicState = toggleMilestoneReveal(card, topicState, key);
	}

	function switchMilestone(index: number) {
		if (!card || !topicState || saving) return;
		topicState = switchTopicMilestone(card, topicState, index);
	}

	async function requestLeave(action: NavAction) {
		if (!card || !topicState || saving) return;

		const plan = planTopicLeave(card, topicState);

		if (plan.needsConfirmation) {
			pendingAction = action;
			return;
		}

		await leaveWithPlan(action, plan);
	}

	async function leaveWithPlan(action: NavAction, plan: TopicLeavePlan) {
		if (plan.writes.length > 0) {
			const saved = await persistMilestones(plan.writes);
			if (!saved) return;
		}

		performLeave(action);
	}

	async function persistMilestones(writes: readonly MilestoneLeaveWrite[]): Promise<boolean> {
		saving = true;
		runError = '';

		try {
			for (const write of writes) {
				const outcome = await saveMilestoneProgress(alias, write.milestoneId, write.verdicts);

				switch (outcome) {
					case 'ok':
						continue;
					case 'rejected':
						runError = 'That milestone was not complete. Grade every fact and try again.';
						return false;
					case 'unavailable':
						runError = 'Progress could not be saved. Try again in a moment.';
						return false;
				}
			}

			await refreshHome();
			return true;
		} finally {
			saving = false;
		}
	}

	function performLeave(action: NavAction) {
		pendingAction = null;

		if (action === 'exit') {
			void closeRun();
			return;
		}

		const nextIndex = stepRun(cardCount, cardIndex, action);

		if (nextIndex === null) {
			void finishRun();
			return;
		}

		cardIndex = nextIndex;
		startTopic(run?.cards[nextIndex]);
	}

	async function finishRun() {
		runFinished = true;
		await closeRun();
	}

	async function closeRun() {
		run = null;
		cardIndex = 0;
		topicState = null;
		pendingAction = null;
		runError = '';
		await refreshHome();
	}

	async function refreshHome() {
		const refreshed = await loadTourHomeForSession(alias);
		if (refreshed.status === 'ready') result = refreshed;
		else if (refreshed.status === 'not-found') await goto(resolve('/tours'));
	}

	async function confirmLeave() {
		if (!pendingAction || saving || !card || !topicState) return;

		const action = pendingAction;
		const plan = planTopicLeave(card, topicState);
		pendingAction = null;
		await leaveWithPlan(action, plan);
	}
</script>

<svelte:head>
	<title>Susanin · {home?.tour.name ?? 'Tours'}</title>
</svelte:head>

{#if run && card && milestone}
<main class="run">
	<header class="run-header">
		<button
			class="chevron"
			type="button"
			aria-label="Back to this Tour"
			onclick={() => requestLeave('exit')}
		>
			<span aria-hidden="true">‹</span>
		</button>
		<p class="run-count">Card {cardIndex + 1} of {cardCount}</p>
		<span class="run-spacer" aria-hidden="true"></span>
	</header>

	<div
		class="run-bar"
		role="progressbar"
		aria-label="Run progress"
		aria-valuemin="0"
		aria-valuemax="100"
		aria-valuenow={runPercent}
	>
		<span class="run-bar-fill" style:width={`${runPercent}%`}></span>
	</div>

	<article class="card" aria-labelledby="card-title">
		<p class="card-eyebrow">Section {card.section.number} · {card.section.name}</p>
		<h1 class="card-title" id="card-title">{card.name}</h1>
		<p class="card-meta">{milestone.name}</p>

		<ol class="facts">
			{#each cardFields as field (field.key)}
				<li
					class="fact"
					class:fact-learned={verdicts[field.key] === 'learned'}
					class:fact-unlearned={verdicts[field.key] === 'unlearned'}
				>
					<div class="fact-head">
						<span class="fact-label">{fieldLabel(field.key)}</span>
						<div class="fact-actions">
							<button
								class="verdict verdict-remember"
								class:chosen={verdicts[field.key] === 'learned'}
								type="button"
								aria-pressed={verdicts[field.key] === 'learned'}
								onclick={() => grade(field.key, 'learned')}
							>
								Remember
							</button>
							<button
								class="verdict verdict-forgot"
								class:chosen={verdicts[field.key] === 'unlearned'}
								type="button"
								aria-pressed={verdicts[field.key] === 'unlearned'}
								onclick={() => grade(field.key, 'unlearned')}
							>
								Forgot
							</button>
							<button
								class="reveal"
								type="button"
								aria-expanded={revealed === field.key}
								onclick={() => toggleReveal(field.key)}
							>
								{revealed === field.key ? 'Hide' : 'Show'}
								<span class="reveal-word"> answer</span>
							</button>
						</div>
					</div>
					{#if revealed === field.key}
						<p class="answer">{field.text}</p>
					{/if}
				</li>
			{/each}
		</ol>
	</article>

	{#if runError}
		<p class="run-error" role="alert">{runError}</p>
	{/if}

	<nav class="run-nav" aria-label="Card navigation">
		{#if card.milestones.length > 1}
			<div class="milestone-pills" aria-label="Milestones">
				{#each card.milestones as pill, index (pill.id)}
					<button
						class="milestone-pill"
						class:chosen={index === milestoneIndex}
						type="button"
						aria-pressed={index === milestoneIndex}
						disabled={saving}
						onclick={() => switchMilestone(index)}
					>
						{pill.name}
					</button>
				{/each}
			</div>
		{/if}
		<div class="run-nav-buttons">
			<button
				class="nav-back"
				type="button"
				disabled={cardIndex === 0 || saving}
				onclick={() => requestLeave('back')}
			>
				Back
			</button>
			<button
				class="nav-next"
				type="button"
				disabled={saving}
				onclick={() => requestLeave('next')}
			>
				{saving ? 'Saving…' : 'Next'}
			</button>
		</div>
	</nav>
</main>
{:else if home && overall}
<main class="home">
	<header class="hero">
		<BackLink href={resolve('/tours')} label="Back to Tours" />
		<div class="hero-title">
			<p class="eyebrow">{home.tour.name}</p>
			<h1 class="name" class:name-long={longName}>{firstName}</h1>
			<p class="tour-alias">Tour Alias: {home.tour.alias}</p>
		</div>
		<BackLink href={resolve('/')} label="Back to hub" glyph="home" align="end" />
	</header>

	<section class="overall" aria-label="Overall progress">
		<p class="overall-value">
			{overall.percent}<span class="percent-sign">%</span>
		</p>
		<div class="overall-copy">
			<p class="overall-label">Overall</p>
			<p class="overall-detail">{overall.learned} of {overall.authored} facts learned</p>
			<div
				class="bar"
				role="progressbar"
				aria-label="Overall progress"
				aria-valuemin="0"
				aria-valuemax="100"
				aria-valuenow={overall.percent}
			>
				<span class="bar-fill" style:width={`${overall.percent}%`}></span>
			</div>
		</div>
	</section>

	{#if runFinished}
		<section class="run-finished" role="status">
			<p class="run-finished-copy"><strong>Run finished.</strong> Your progress is up to date.</p>
			<button class="run-finished-dismiss" type="button" onclick={() => (runFinished = false)}>
				Dismiss
			</button>
		</section>
	{/if}

	<div class="entries">
		<button
			class="entry"
			type="button"
			disabled={startingRun !== null}
			onclick={() => startTourRun('learn-new')}
		>
			<span class="entry-mark entry-mark-learn" aria-hidden="true">+</span>
			<span class="entry-text">
				<span class="entry-title">Learn new</span>
				<span class="entry-detail"
					>{overall.authored} {overall.authored === 1 ? 'fact' : 'facts'} across {home.sections.length}
					sections</span
				>
			</span>
			<span class="entry-chevron" aria-hidden="true">›</span>
		</button>

		<button
			class="entry"
			type="button"
			disabled={startingRun !== null}
			onclick={() => startTourRun('repeat-gaps')}
		>
			<span class="entry-mark entry-mark-repeat" aria-hidden="true">↻</span>
			<span class="entry-text">
				<span class="entry-title">Repeat gaps</span>
				<span class="entry-detail">
					{#if overall.gapSections === 0}
						Nothing to repeat right now
					{:else}
						{overall.unlearned}
						{overall.unlearned === 1 ? 'fact' : 'facts'} left · {overall.gapSections}
						{overall.gapSections === 1 ? 'section' : 'sections'} with gaps
					{/if}
				</span>
			</span>
			<span class="entry-chevron" aria-hidden="true">›</span>
		</button>
	</div>

	<section class="stops" aria-labelledby="stops-heading">
		<h2 class="stops-heading" id="stops-heading">Your stops</h2>
		<ol class="stop-list">
			{#each stops as stop (stop.number)}
				<li class="stop-item">
					<button
						class="stop"
						type="button"
						disabled={openingSection !== null || startingRun !== null}
						onclick={() => openSection(stop.number)}
					>
						<span class="stop-number">{stop.number}</span>
						<span class="stop-body">
							<span class="stop-line">
								<span class="stop-name">{stop.name}</span>
								<span class="stop-percent">{stop.percent}%</span>
							</span>
							<span
								class="bar bar-small"
								role="progressbar"
								aria-label="{stop.name} progress"
								aria-valuemin="0"
								aria-valuemax="100"
								aria-valuenow={stop.percent}
							>
								<span class="bar-fill" style:width={`${stop.percent}%`}></span>
							</span>
							<span class="stop-counts">
								{stop.learned}/{stop.authored} learned{#if stop.unlearned > 0}
									· {stop.unlearned} to fix{/if}
							</span>
						</span>
						<span class="entry-chevron" aria-hidden="true">›</span>
					</button>
				</li>
			{/each}
		</ol>
		{#if openingSection !== null}
			<p class="home-note" aria-live="polite">Opening section {openingSection}…</p>
		{:else if startingRun !== null}
			<p class="home-note" aria-live="polite">Building your run…</p>
		{/if}
		{#if runError}
			<p class="home-error" role="alert">{runError}</p>
		{/if}
	</section>
</main>

{#if note || home.totalSections > 0}
<footer class="footer">
	{#if note}
		<p class="note" aria-live="polite">{note}</p>
	{/if}
	{#if home.totalSections > 0}
		<a
			class="all-sections"
			href={resolve('/tours/[alias]/sections', { alias: home.tour.alias })}
		>
			<span>
				All {home.totalSections}
				{home.totalSections === 1 ? 'section' : 'sections'}
			</span>
			<span class="entry-chevron" aria-hidden="true">›</span>
		</a>
	{/if}
</footer>
{/if}
{:else}
<main class="status">
	<p>{message}</p>
</main>
{/if}

{#if sectionPicker}
	<div class="dialog-backdrop">
		<div
			class="dialog picker-dialog"
			role="dialog"
			aria-modal="true"
			aria-labelledby="topic-picker-title"
		>
			<h2 class="dialog-title" id="topic-picker-title">Choose topics to study</h2>
			<p class="dialog-copy">
				Section {sectionPicker.section.number} · {sectionPicker.section.name}
			</p>
			<label class="picker-all">
				<input
					type="checkbox"
					bind:this={allTopicsCheckbox}
					checked={pickerAllState === 'all'}
					onchange={toggleAllPickerTopics}
				/>
				<span>All</span>
			</label>
			<ul class="picker-list" aria-label="Topics">
				{#each pickerTopics as topic (topic.id)}
					<li>
						<label class="picker-row">
							<input
								type="checkbox"
								checked={pickerSelected.includes(topic.id)}
								onchange={() => togglePickerTopic(topic.id)}
							/>
							<span>{topic.name}</span>
						</label>
					</li>
				{/each}
			</ul>
			<div class="dialog-actions">
				<button class="dialog-cancel" type="button" onclick={cancelTopicSelection}>Cancel</button>
				<button
					class="picker-ok"
					type="button"
					disabled={pickerSelectedCount === 0}
					onclick={confirmTopicSelection}
				>
					OK
				</button>
			</div>
		</div>
	</div>
{/if}

{#if pendingAction}
	<div class="dialog-backdrop">
		<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="discard-title">
			<h2 class="dialog-title" id="discard-title">Discard partial milestones?</h2>
			<p class="dialog-copy">
				{partialMilestoneCount} of {milestoneCount}
				{milestoneCount === 1 ? 'milestone is' : 'milestones are'} only partly graded. Complete
				milestones will be saved; partial work will be discarded.
			</p>
			<div class="dialog-actions">
				<button class="dialog-cancel" type="button" onclick={() => (pendingAction = null)}>
					Keep editing
				</button>
				<button class="dialog-confirm" type="button" onclick={confirmLeave}>
					Discard and leave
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

	.home {
		width: 100%;
		max-width: 430px;
		margin: 0 auto;
		padding: 2rem 1.15rem calc(9rem + env(safe-area-inset-bottom));
	}

	.hero {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin-bottom: 1.1rem;
	}

	.hero-title {
		min-width: 0;
	}

	.eyebrow {
		margin: 0 0 0.35rem;
		font-size: 0.72rem;
		font-weight: 600;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.name {
		margin: 0;
		font-size: 2.5rem;
		line-height: 1.05;
		letter-spacing: -0.035em;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.name-long {
		font-size: 1.25rem;
		letter-spacing: -0.01em;
	}

	.tour-alias {
		margin: 0.2rem 0 0;
		font-size: 0.74rem;
		color: #6d7c71;
	}

	.overall {
		display: flex;
		align-items: center;
		gap: 1.1rem;
		background: #fff;
		border: 1px solid #e1e7dc;
		border-radius: 22px;
		padding: 1.1rem 1.2rem;
		box-shadow: 0 8px 22px rgba(20, 34, 26, 0.05);
	}

	.overall-value {
		margin: 0;
		font-size: 2.4rem;
		line-height: 1;
		font-weight: 700;
		letter-spacing: -0.04em;
		color: #2f7d4f;
		font-variant-numeric: tabular-nums;
	}

	.percent-sign {
		margin-left: 0.05em;
		font-size: 1.2rem;
		font-weight: 600;
	}

	.overall-copy {
		flex: 1;
		min-width: 0;
	}

	.overall-label {
		margin: 0;
		font-size: 0.75rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.overall-detail {
		margin: 0.15rem 0 0.55rem;
		font-size: 0.88rem;
		color: #3c4a3f;
	}

	.bar {
		display: block;
		height: 9px;
		border-radius: 999px;
		background: #e6ece2;
		overflow: hidden;
	}

	.bar-fill {
		display: block;
		height: 100%;
		border-radius: inherit;
		background: linear-gradient(90deg, #3f925f, #2f7d4f);
	}

	.bar-small {
		height: 7px;
	}

	.run-finished {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.8rem;
		margin-top: 0.8rem;
		padding: 0.75rem 1rem;
		border: 1px solid #bfdcc6;
		border-radius: 16px;
		background: #e3f1e6;
		color: #246640;
		box-shadow: 0 4px 12px rgba(20, 34, 26, 0.04);
	}

	.run-finished-copy {
		margin: 0;
		font-size: 0.82rem;
		line-height: 1.35;
	}

	.run-finished-dismiss {
		flex: none;
		border: 0;
		background: transparent;
		padding: 0.2rem;
		font: inherit;
		font-size: 0.76rem;
		font-weight: 650;
		color: #246640;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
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
		cursor: pointer;
		box-shadow: 0 4px 12px rgba(20, 34, 26, 0.04);
	}

	.entry:active {
		transform: scale(0.995);
	}

	.entry:disabled {
		opacity: 0.7;
		cursor: progress;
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

	.entry-mark-learn {
		background: #e3f1e6;
		color: #2f7d4f;
	}

	.entry-mark-repeat {
		background: #fdf1de;
		color: #a86a1f;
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

	.stops {
		margin-top: 1.6rem;
	}

	.stops-heading {
		margin: 0 0 0.55rem;
		font-size: 0.72rem;
		font-weight: 700;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.stop-list {
		list-style: none;
		margin: 0;
		padding: 0;
		background: #fff;
		border: 1px solid #e1e7dc;
		border-radius: 22px;
		overflow: hidden;
		box-shadow: 0 8px 22px rgba(20, 34, 26, 0.05);
	}

	.stop-item + .stop-item {
		border-top: 1px solid #edf1e9;
	}

	.stop {
		display: flex;
		align-items: center;
		gap: 0.8rem;
		width: 100%;
		padding: 0.85rem 1rem;
		border: 0;
		background: transparent;
		text-align: left;
		font: inherit;
		color: inherit;
		cursor: pointer;
	}

	.stop:disabled {
		cursor: progress;
		opacity: 0.7;
	}

	.stop-number {
		display: grid;
		place-items: center;
		flex: none;
		width: 1.85rem;
		height: 1.85rem;
		border-radius: 50%;
		background: #f1f4ee;
		color: #4d5d52;
		font-size: 0.82rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}

	.stop-body {
		flex: 1;
		min-width: 0;
	}

	.stop-line {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 0.6rem;
	}

	.stop-name {
		font-size: 0.96rem;
		font-weight: 600;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.stop-percent {
		flex: none;
		font-size: 0.82rem;
		font-weight: 700;
		color: #2f7d4f;
		font-variant-numeric: tabular-nums;
	}

	.stop .bar {
		margin-top: 0.4rem;
	}

	.stop-counts {
		display: block;
		margin: 0.35rem 0 0;
		font-size: 0.72rem;
		color: #6d7c71;
		font-variant-numeric: tabular-nums;
	}

	.home-note,
	.home-error {
		margin: 0.7rem 0 0;
		font-size: 0.8rem;
		text-align: center;
	}

	.home-note {
		color: #5f6f63;
	}

	.home-error {
		color: #a3342c;
	}

	.footer {
		position: fixed;
		inset: auto 0 0;
		z-index: 10;
		max-width: 430px;
		margin: 0 auto;
		padding-bottom: env(safe-area-inset-bottom);
		background: rgba(241, 244, 238, 0.94);
		border-top: 1px solid #e1e7dc;
		backdrop-filter: blur(10px);
	}

	.note {
		margin: 0;
		padding: 0.6rem 1.25rem 0;
		font-size: 0.78rem;
		color: #5f6f63;
		text-align: center;
	}

	.all-sections {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.6rem;
		width: 100%;
		padding: 1.5em 1.25em;
		border: 0;
		background: transparent;
		font: inherit;
		font-weight: 650;
		color: #14221a;
		text-decoration: none;
		cursor: pointer;
	}

	.all-sections .entry-chevron {
		font-size: 1.35rem;
	}

	.run {
		width: 100%;
		max-width: 430px;
		min-height: 100dvh;
		margin: 0 auto;
		padding: 0.9rem 1.15rem calc(8.5rem + env(safe-area-inset-bottom));
	}

	.run-header {
		display: grid;
		grid-template-columns: 2.5rem 1fr 2.5rem;
		align-items: center;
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

	.run-spacer {
		width: 2.5rem;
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
		background: #2f7d4f;
		transition: width 180ms ease;
	}

	.card {
		background: #fff;
		border: 1px solid #e1e7dc;
		border-radius: 24px;
		padding: 1.2rem 1.1rem 0.5rem;
		box-shadow: 0 10px 26px rgba(20, 34, 26, 0.06);
	}

	.card-eyebrow {
		margin: 0;
		font-size: 0.72rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.card-title {
		margin: 0.3rem 0 0;
		font-size: 1.55rem;
		line-height: 1.15;
		letter-spacing: -0.02em;
	}

	.card-meta {
		margin: 0.25rem 0 0;
		font-size: 0.78rem;
		color: #6d7c71;
	}

	.facts {
		list-style: none;
		margin: 1rem 0 0;
		padding: 0;
	}

	.fact {
		padding: 0.75rem 0;
		border-top: 1px solid #edf1e9;
	}

	.fact-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}

	.fact-label {
		font-size: 0.74rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		text-transform: uppercase;
		color: #5f6f63;
	}

	.fact-actions {
		display: flex;
		align-items: center;
		gap: 0.35rem;
	}

	.verdict {
		border: 1px solid #d9e1d4;
		border-radius: 999px;
		padding: 0.32rem 0.6rem;
		font-size: 0.72rem;
		font-weight: 650;
		background: #fff;
		color: #4d5d52;
		cursor: pointer;
	}

	.verdict-remember.chosen {
		border-color: #2f7d4f;
		background: #e3f1e6;
		color: #246640;
	}

	.verdict-forgot.chosen {
		border-color: #b4453b;
		background: #fbe8e6;
		color: #9c352d;
	}

	.fact-learned {
		background: linear-gradient(90deg, rgba(227, 241, 230, 0.65), transparent 70%);
	}

	.fact-unlearned {
		background: linear-gradient(90deg, rgba(251, 232, 230, 0.75), transparent 70%);
	}

	.reveal {
		border: 0;
		background: transparent;
		padding: 0.32rem 0.15rem;
		font-size: 0.72rem;
		font-weight: 600;
		color: #5f6f63;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
		white-space: nowrap;
	}

	.answer {
		margin: 0.55rem 0 0;
		padding: 0.6rem 0.7rem;
		border-radius: 12px;
		background: #f6f8f3;
		font-size: 0.88rem;
		line-height: 1.45;
		color: #2c3a30;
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
		display: grid;
		gap: 0.55rem;
		width: 100%;
		max-width: 430px;
		margin: 0 auto;
		padding: 0.8rem 1.15rem calc(0.8rem + env(safe-area-inset-bottom));
		background: rgba(241, 244, 238, 0.96);
		border-top: 1px solid #e1e7dc;
		backdrop-filter: blur(10px);
	}

	.milestone-pills {
		display: flex;
		gap: 0.4rem;
		overflow-x: auto;
		scrollbar-width: none;
	}

	.milestone-pill {
		flex: none;
		border: 1px solid #d9e1d4;
		border-radius: 999px;
		padding: 0.42rem 0.75rem;
		background: #fff;
		color: #4d5d52;
		font: inherit;
		font-size: 0.78rem;
		font-weight: 650;
		white-space: nowrap;
		cursor: pointer;
	}

	.milestone-pill.chosen {
		border-color: #2f7d4f;
		background: #e3f1e6;
		color: #246640;
	}

	.run-nav-buttons {
		display: flex;
		gap: 0.7rem;
	}

	.nav-back,
	.nav-next {
		border-radius: 14px;
		padding: 0.8rem 1rem;
		font: inherit;
		font-weight: 650;
		cursor: pointer;
	}

	.nav-back {
		flex: 0 0 30%;
		border: 1px solid #d9e1d4;
		background: #fff;
		color: #3c4a3f;
	}

	.nav-back:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.nav-next {
		flex: 1;
		border: 1px solid #2f7d4f;
		background: #2f7d4f;
		color: #fff;
	}

	.nav-next:disabled {
		opacity: 0.7;
		cursor: progress;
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

	.picker-dialog {
		max-width: 380px;
	}

	.picker-all {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		margin-top: 0.85rem;
		padding: 0 0.1rem;
		font-size: 0.9rem;
		font-weight: 650;
		cursor: pointer;
	}

	.picker-all input,
	.picker-row input {
		flex: none;
		width: 1.05rem;
		height: 1.05rem;
		margin: 0;
		accent-color: #2f7d4f;
	}

	.picker-list {
		list-style: none;
		margin: 0.55rem 0 0;
		padding: 0;
		max-height: 45vh;
		overflow-y: auto;
		border: 1px solid #e1e7dc;
		border-radius: 14px;
	}

	.picker-list li + li {
		border-top: 1px solid #edf1e9;
	}

	.picker-row {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		padding: 0.65rem 0.75rem;
		font-size: 0.9rem;
		color: #14221a;
		cursor: pointer;
	}

	.picker-ok {
		border: 1px solid #2f7d4f;
		background: #2f7d4f;
		color: #fff;
	}

	.picker-ok:disabled {
		opacity: 0.45;
		cursor: default;
	}
</style>
