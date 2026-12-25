<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	import type {
		AdminDraftMilestone,
		AdminMilestoneDiff,
		AdminProgressConflict,
		AdminSectionDraft,
		AdminSectionDraftBody,
		AdminSectionReview,
		AdminSectionSaveBody,
		AdminSectionSaveResponse
	} from '@susanin/shared';
	import { parseRouteId, postApi, putApi, request } from '../../../../../../../lib/api';

	let { params }: PageProps = $props();

	type State =
		| { status: 'loading' }
		| { status: 'not-found' }
		| { status: 'error'; message: string }
		| {
				status: 'ready';
				alias: string;
				topicId: number;
				milestoneId: number;
				draft: AdminSectionDraft;
				milestone: AdminDraftMilestone;
				review: AdminSectionReview | null;
				conflict: AdminProgressConflict | null;
				busy: boolean;
		  };

	type ReadyState = Extract<State, { status: 'ready' }>;

	let view = $state<State>({ status: 'loading' });
	let notice = $state<{ tone: 'ok' | 'error'; text: string } | null>(null);
	let loadId = 0;

	$effect(() => {
		const alias = params.alias;
		const topicParam = params.id;
		const milestoneParam = params.milestoneId;
		void load(alias, topicParam, milestoneParam);
	});

	async function load(
		alias: string,
		rawTopic: string,
		rawMilestone: string
	): Promise<void> {
		const id = ++loadId;
		view = { status: 'loading' };
		notice = null;

		const topicId = parseRouteId(rawTopic);
		const milestoneId = parseRouteId(rawMilestone);
		if (topicId === undefined || milestoneId === undefined) {
			view = { status: 'not-found' };
			return;
		}

		const response = await request(
			`/api/admin/tours/${encodeURIComponent(alias)}/topics/${topicId}`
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
			view = { status: 'error', message: 'Could not load this Milestone. Try again.' };
			return;
		}

		const draft = (await response.json()) as AdminSectionDraft;
		if (id !== loadId) return;
		const topic = draft.topics.find((candidate) => candidate.id === topicId);
		const milestone = topic?.milestones.find((candidate) => candidate.id === milestoneId);
		if (!milestone) {
			view = { status: 'not-found' };
			return;
		}

		view = {
			status: 'ready',
			alias,
			topicId,
			milestoneId,
			draft,
			milestone,
			review: null,
			conflict: null,
			busy: false
		};
	}

	function draftBody(current: ReadyState): AdminSectionDraftBody {
		return {
			name: current.draft.section.name,
			topics: current.draft.topics.map((topic) =>
				topic.id === current.topicId
					? {
							...topic,
							milestones: topic.milestones.map((milestone) =>
								milestone.id === current.milestoneId ? current.milestone : milestone
							)
						}
					: topic
			)
		};
	}

	/** Drops the review panel and any pending Keep/Reset choice. */
	function dismissReview(): void {
		if (view.status !== 'ready') return;
		view.review = null;
		view.conflict = null;
	}

	/** Any edit after a review makes that review stale, so it is dropped. */
	function invalidateReview(): void {
		if (view.status !== 'ready') return;
		if (!view.review && !view.conflict) return;
		dismissReview();
		if (notice?.tone === 'error') notice = null;
	}

	async function reviewDraft(): Promise<void> {
		const current = view;
		if (current.status !== 'ready' || current.busy) return;

		current.busy = true;
		notice = null;

		const response = await postApi(
			`/api/admin/tours/${encodeURIComponent(current.alias)}/sections/${current.draft.section.number}/review`,
			draftBody(current)
		);
		if (view !== current) return;
		current.busy = false;

		if (!response) {
			notice = { tone: 'error', text: 'The review could not be prepared. Try again.' };
			return;
		}

		if (!response.ok) {
			const text =
				response.status === 400
					? 'This draft is invalid. Every Milestone needs a name and exactly six distinct fields.'
					: 'The review could not be prepared. Try again.';
			notice = { tone: 'error', text };
			return;
		}

		const review = (await response.json()) as AdminSectionReview;
		if (view !== current) return;
		current.review = review;
		current.conflict = null;
	}

	/**
	 * Saves the reviewed Milestone. The optional choice answers the 409's
	 * question: false keeps progress, true resets it. Without a choice the API
	 * refuses to write while a changed Milestone carries verdicts.
	 */
	async function saveDraft(resetProgress?: boolean): Promise<void> {
		const current = view;
		if (current.status !== 'ready' || current.busy) return;

		const sectionNumber = current.draft.section.number;
		const body: AdminSectionSaveBody = draftBody(current);
		if (resetProgress !== undefined) body.resetProgress = resetProgress;

		current.busy = true;
		notice = null;

		const response = await putApi(
			`/api/admin/tours/${encodeURIComponent(current.alias)}/sections/${sectionNumber}`,
			body
		);
		if (view !== current) return;
		current.busy = false;

		if (!response) {
			notice = { tone: 'error', text: 'The save request could not be made. Try again.' };
			return;
		}

		if (response.status === 409) {
			const conflict = (await response.json()) as AdminProgressConflict;
			if (view !== current) return;
			current.conflict = conflict;
			current.review = conflict.review;
			return;
		}

		if (!response.ok) {
			const text =
				response.status === 400
					? 'This draft is invalid. Nothing has been written.'
					: 'The Milestone could not be saved. Try again.';
			notice = { tone: 'error', text };
			return;
		}

		const saved = (await response.json()) as AdminSectionSaveResponse;
		if (view !== current) return;
		const savedTopic = saved.draft.topics.find((topic) => topic.id === current.topicId);
		const savedMilestone = savedTopic?.milestones.find(
			(milestone) => milestone.id === current.milestoneId
		);
		if (!savedMilestone) {
			view = { status: 'not-found' };
			return;
		}

		current.draft = saved.draft;
		current.milestone = savedMilestone;
		current.review = null;
		current.conflict = null;
		notice = { tone: 'ok', text: 'Milestone saved.' };
	}

	/** The changed Milestones whose verdicts a Reset would clear. */
	function affectedMilestoneNames(review: AdminSectionReview): string[] {
		const ids = new Set(review.affectedMilestoneIds);
		return review.topics.flatMap((topic) =>
			topic.milestones
				.filter((milestone) => ids.has(milestone.id))
				.map((milestone) => milestone.previousName)
		);
	}

	function changedMilestones(
		review: AdminSectionReview
	): Array<{ topicName: string; milestone: AdminMilestoneDiff }> {
		return review.topics.flatMap((topic) =>
			topic.milestones.map((milestone) => ({ topicName: topic.name, milestone }))
		);
	}

	function sectionHref(alias: string, sectionNumber: number): string {
		return resolve('/tours/[alias]/sections/[number]', {
			alias,
			number: String(sectionNumber)
		});
	}

	function topicHref(alias: string, topicId: number): string {
		return resolve('/tours/[alias]/topics/[id]', {
			alias,
			id: String(topicId)
		});
	}
</script>

{#if view.status === 'loading'}
	<p class="muted">Loading Milestone…</p>
{:else if view.status === 'not-found'}
	<section class="panel sign-in">
		<h2>Milestone not found</h2>
		<p>This Milestone does not exist.</p>
		<a class="button button-quiet" href={resolve('/')}>Back to all Tours</a>
	</section>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>Milestone unavailable</h2>
		<p>{view.message}</p>
		<button
			class="button button-quiet"
			type="button"
			onclick={() => void load(params.alias, params.id, params.milestoneId)}
		>
			Retry
		</button>
	</section>
{:else}
	<p class="crumbs">
		<a href={sectionHref(view.alias, view.draft.section.number)}>
			← {view.alias} · Section {view.draft.section.number}: {view.draft.section.name}
		</a>
		·
		<a href={topicHref(view.alias, view.topicId)}>
			Topic {view.topicId}
		</a>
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

	<section class="editor-panel" aria-labelledby="milestone-heading">
		<div class="editor-heading">
			<div>
				<p class="eyebrow">Tour {view.alias} · Topic {view.topicId} · Milestone</p>
				<h2 id="milestone-heading">Milestone {view.milestone.id}</h2>
			</div>
		</div>

		<div class="topic-heading">
			<label>
				<span>Name</span>
				<input
					type="text"
					bind:value={view.milestone.name}
					maxlength="200"
					oninput={invalidateReview}
				/>
			</label>
		</div>

		<div class="field-editors">
			{#each view.milestone.fields as field (field.key)}
				<label class="field-editor" class:not-applicable={field.notApplicable}>
					<span class="field-key">{field.key}</span>
					<span class="na-toggle">
						<input
							type="checkbox"
							bind:checked={field.notApplicable}
							onchange={invalidateReview}
						/>
						Not applicable
					</span>
					<textarea
						bind:value={field.text}
						rows="2"
						placeholder={`Write the ${field.key} fact…`}
						oninput={invalidateReview}
					></textarea>
				</label>
			{/each}
		</div>

		<div class="editor-actions">
			<button
				class="button"
				type="button"
				onclick={() => void reviewDraft()}
				disabled={view.busy}
			>
				{view.busy ? 'Working…' : 'Review save…'}
			</button>
			<a class="button button-quiet" href={topicHref(view.alias, view.topicId)}>
				Back to topic
			</a>
		</div>

		{#if view.review}
			{@const review = view.review}
			{@const milestones = changedMilestones(review)}
			{@const affectedLearners = review.affectedLearners}
			{@const learnersHave = affectedLearners === 1 ? 'learner has' : 'learners have'}
			<section class="review-panel" aria-labelledby="review-heading">
				<h3 id="review-heading">Review before saving</h3>

				{#if milestones.length === 0}
					<p class="muted">No Milestone content changes.</p>
				{:else}
					<p>
						{milestones.length} changed
						{milestones.length === 1 ? 'Milestone' : 'Milestones'}:
					</p>
					<ul class="review-topics">
						{#each milestones as entry (entry.milestone.id)}
							{@const milestone = entry.milestone}
							<li>
								<h4>
									{entry.topicName} · {milestone.previousName}
									{#if milestone.previousName !== milestone.name}
										→ <strong>{milestone.name}</strong>
									{/if}
								</h4>
								{#if milestone.fields.length === 0}
									<p class="muted">Name changed only.</p>
								{:else}
									<ul class="review-fields">
										{#each milestone.fields as field (field.key)}
											<li>
												<span class="field-key">{field.key}</span>
												{#if field.previousNotApplicable !== field.notApplicable}
													<span>
														{field.previousNotApplicable ? 'Not applicable' : 'Applicable'}
														→ {field.notApplicable ? 'not applicable' : 'applicable'}
													</span>
												{/if}
												{#if field.previousText !== field.text}
													<span class="old">{field.previousText || 'empty'}</span> →
													<span>{field.text || 'empty'}</span>
												{/if}
											</li>
										{/each}
									</ul>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}

				{#if view.conflict}
					{@const affected = affectedMilestoneNames(view.conflict.review)}
					{@const gradedMilestones =
						affected.length === 1 ? 'this Milestone' : 'these Milestones'}
					<section class="choice-panel" aria-labelledby="choice-heading">
						<h4 id="choice-heading">Keep or reset progress?</h4>
						<p>
							{affectedLearners}
							{learnersHave}
							graded {gradedMilestones}:
							<strong>{affected.join(', ')}</strong>.
						</p>
						<p class="muted">
							Nothing has been written yet. <strong>Keep</strong> preserves every verdict,
							which will then certify the corrected text. <strong>Reset</strong> returns
							every field of {gradedMilestones} to Untouched for every learner, so they must be
							learned again.
						</p>
						<div class="editor-actions">
							<button
								class="button"
								type="button"
								onclick={() => void saveDraft(false)}
								disabled={view.busy}
							>
								{view.busy ? 'Working…' : 'Keep progress'}
							</button>
							<button
								class="button button-danger"
								type="button"
								onclick={() => void saveDraft(true)}
								disabled={view.busy}
							>
								Reset progress
							</button>
							<button class="button button-quiet" type="button" onclick={dismissReview}>
								Back to editing
							</button>
						</div>
					</section>
				{:else}
					{#if review.affectedMilestoneIds.length > 0}
						<p class="notice">
							{affectedLearners}
							{learnersHave}
							graded the affected Milestones. Saving will ask whether to keep or reset their
							progress before anything is written.
						</p>
					{/if}

					<div class="editor-actions">
						<button
							class="button"
							type="button"
							onclick={() => void saveDraft()}
							disabled={view.busy}
						>
							Confirm save
						</button>
						<button class="button button-quiet" type="button" onclick={dismissReview}>
							Back to editing
						</button>
					</div>
				{/if}
			</section>
		{/if}
	</section>
{/if}
