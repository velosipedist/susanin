<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	import {
		GROUPS,
		isGroup,
		type AdminCohortResponse,
		type AdminSectionDraft,
		type AdminSectionOrderResponse,
		type AdminSectionSaveResponse,
		type Group,
		type Side
	} from '@susanin/shared';
	import { parseRouteId, putApi, request } from '../../../lib/api';

	let { params }: PageProps = $props();

	type State =
		| { status: 'loading' }
		| { status: 'not-found' }
		| { status: 'error'; message: string }
		| { status: 'ready'; draft: AdminSectionDraft; group: Group | null; busy: boolean };

	let view = $state<State>({ status: 'loading' });
	let draggedTopicId = $state<number | null>(null);
	let notice = $state<{ tone: 'ok' | 'error'; text: string } | null>(null);
	let loadId = 0;

	$effect(() => {
		const sectionParam = params.number;
		void load(sectionParam);
	});

	async function load(raw: string): Promise<void> {
		const id = ++loadId;
		view = { status: 'loading' };
		notice = null;

		const sectionNumber = parseRouteId(raw);
		if (sectionNumber === undefined) {
			view = { status: 'not-found' };
			return;
		}

		const [draftResponse, cohortResponse] = await Promise.all([
			request(`/api/admin/sections/${sectionNumber}`),
			request('/api/admin/cohort')
		]);
		if (id !== loadId) return;

		if (!draftResponse || !cohortResponse) {
			view = {
				status: 'error',
				message: 'The admin API could not be reached. Try again in a moment.'
			};
			return;
		}

		if (draftResponse.status === 404) {
			view = { status: 'not-found' };
			return;
		}

		if (!draftResponse.ok || !cohortResponse.ok) {
			view = { status: 'error', message: 'Could not load this section. Try again.' };
			return;
		}

		const draft = (await draftResponse.json()) as AdminSectionDraft;
		const cohort = (await cohortResponse.json()) as AdminCohortResponse;
		if (id !== loadId) return;

		view = {
			status: 'ready',
			draft,
			group: cohort.sections.find((section) => section.number === sectionNumber)?.group ?? null,
			busy: false
		};
	}

	async function saveSectionName(): Promise<void> {
		const current = view;
		if (current.status !== 'ready' || current.busy) return;

		notice = null;
		if (current.draft.section.name.trim() === '') {
			notice = { tone: 'error', text: 'The section name cannot be empty.' };
			return;
		}

		current.busy = true;
		const response = await putApi(`/api/admin/sections/${current.draft.section.number}`, {
			name: current.draft.section.name,
			topics: current.draft.topics
		});
		if (view !== current) return;
		current.busy = false;

		if (!response) {
			notice = { tone: 'error', text: 'The save request could not be made. Try again.' };
			return;
		}

		if (!response.ok) {
			notice = {
				tone: 'error',
				text:
					response.status === 400
						? 'This section draft is invalid. Nothing has been written.'
						: 'The section could not be saved. Try again.'
			};
			return;
		}

		const saved = (await response.json()) as AdminSectionSaveResponse;
		if (view !== current) return;
		current.draft = saved.draft;
		notice = { tone: 'ok', text: `Section ${current.draft.section.number} saved.` };
	}

	async function assignSectionGroup(value: string): Promise<void> {
		const current = view;
		if (current.status !== 'ready') return;

		const group = isGroup(value) ? value : null;
		notice = null;
		const response = await putApi(`/api/admin/sections/${current.draft.section.number}/group`, {
			group
		});
		if (view !== current) return;

		if (!response || !response.ok) {
			notice = { tone: 'error', text: 'Could not assign this section. Try again.' };
			return;
		}

		const cohort = (await response.json()) as AdminCohortResponse;
		if (view !== current) return;
		current.group =
			cohort.sections.find((section) => section.number === current.draft.section.number)
				?.group ?? null;
		notice = { tone: 'ok', text: 'Section group saved.' };
	}

	function startTopicDrag(event: DragEvent, topicId: number): void {
		draggedTopicId = topicId;
		if (event.dataTransfer) {
			event.dataTransfer.effectAllowed = 'move';
			event.dataTransfer.setData('text/plain', String(topicId));
		}
	}

	function allowTopicDrop(event: DragEvent): void {
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
	}

	/** Saves a dragged order immediately; only positions change on the server. */
	async function dropOnTopic(event: DragEvent, targetId: number): Promise<void> {
		event.preventDefault();
		const draggedId = draggedTopicId;
		draggedTopicId = null;

		const current = view;
		if (draggedId === null || draggedId === targetId || current.status !== 'ready' || current.busy) {
			return;
		}

		const from = current.draft.topics.findIndex((topic) => topic.id === draggedId);
		const to = current.draft.topics.findIndex((topic) => topic.id === targetId);
		if (from < 0 || to < 0) return;

		const previous = current.draft.topics;
		const next = [...previous];
		const [moved] = next.splice(from, 1);
		next.splice(to, 0, moved);

		current.draft.topics = next;
		current.busy = true;
		notice = null;

		const response = await putApi(
			`/api/admin/sections/${current.draft.section.number}/order`,
			{ topicIds: next.map((topic) => topic.id) }
		);
		if (view !== current) return;
		current.busy = false;

		if (!response || !response.ok) {
			current.draft.topics = previous;
			notice = { tone: 'error', text: 'The new order could not be saved. Try again.' };
			return;
		}

		const saved = (await response.json()) as AdminSectionOrderResponse;
		if (view !== current) return;
		current.draft = saved.draft;
		notice = { tone: 'ok', text: 'Topic order saved.' };
	}

	function sideLabel(side: Side): string {
		switch (side) {
			case 'left':
				return "Passengers' left";
			case 'supplementary':
				return 'Supplementary';
			case 'right':
				return "Passengers' right";
		}
	}
</script>

{#if view.status === 'loading'}
	<p class="muted">Loading section…</p>
{:else if view.status === 'not-found'}
	<section class="panel sign-in">
		<h2>Section not found</h2>
		<p>This section does not exist.</p>
		<a class="button button-quiet" href={resolve('/')}>Back to Sections</a>
	</section>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>Section unavailable</h2>
		<p>{view.message}</p>
		<button class="button button-quiet" type="button" onclick={() => void load(params.number)}>
			Retry
		</button>
	</section>
{:else}
	<p class="crumbs">
		<a href={resolve('/')}>← All Sections</a>
	</p>

	{#if notice}
		<p class="notice" class:notice-error={notice.tone === 'error'} role="alert">{notice.text}</p>
	{/if}

	<section class="editor-panel" aria-labelledby="section-heading">
		<div class="editor-heading">
			<div>
				<p class="eyebrow">Section</p>
				<h2 id="section-heading">Section {view.draft.section.number}</h2>
			</div>
		</div>

		<div class="section-fields">
			<label class="section-name">
				<span>Section number</span>
				<input type="text" value={view.draft.section.number} readonly aria-readonly="true" />
			</label>
			<label class="section-name">
				<span>Section name</span>
				<input type="text" bind:value={view.draft.section.name} maxlength="200" />
			</label>
			<label class="section-name">
				<span>Group</span>
				<select
					class="group-select"
					aria-label={`Group for section ${view.draft.section.number}`}
					value={view.group ?? ''}
					onchange={(event) => void assignSectionGroup(event.currentTarget.value)}
				>
					<option value="">Unassigned</option>
					{#each GROUPS as group (group)}
						<option value={group}>{group}</option>
					{/each}
				</select>
			</label>
		</div>

		<div class="editor-actions">
			<button
				class="button"
				type="button"
				onclick={() => void saveSectionName()}
				disabled={view.busy}
			>
				{view.busy ? 'Saving…' : 'Save name'}
			</button>
		</div>
	</section>

	<section class="topics-panel" aria-labelledby="topics-heading">
		<div class="table-heading">
			<h2 id="topics-heading">Topics</h2>
			<p>
				Drag a topic's handle to reorder it; the new order saves immediately. Topics arrive
				with Tour installation and cannot be added or deleted here.
			</p>
		</div>

		{#if view.draft.topics.length === 0}
			<p class="topic-empty">This section has no topics.</p>
		{:else}
			<ol class="topic-list">
				{#each view.draft.topics as topic, topicIndex (topic.id)}
					<li
						class="topic-row"
						class:dragging={draggedTopicId === topic.id}
						ondragover={allowTopicDrop}
						ondrop={(event) => void dropOnTopic(event, topic.id)}
					>
						<button
							class="drag-handle"
							type="button"
							draggable="true"
							title="Drag to reorder"
							aria-label={`Drag topic ${topicIndex + 1} to reorder`}
							ondragstart={(event) => startTopicDrag(event, topic.id)}
							ondragend={() => (draggedTopicId = null)}
						>
							⠿
						</button>
						<span class="topic-order">{topicIndex + 1}</span>
						<a
							class="name-link"
							href={resolve('/topics/[id]', { id: String(topic.id) })}
						>
							{topic.name}
						</a>
						{#if topic.side}
							<span class="topic-side muted">{sideLabel(topic.side)}</span>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
	</section>
{/if}
