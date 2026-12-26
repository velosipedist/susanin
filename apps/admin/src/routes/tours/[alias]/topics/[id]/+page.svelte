<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	import type {
		AdminDraftField,
		AdminDraftTopic,
		AdminSectionDraft,
		AdminSectionDraftBody,
		AdminSectionSaveResponse
	} from '@susanin/shared';
	import { parseRouteId, putApi, request } from '../../../../../lib/api';

	let { params }: PageProps = $props();

	type State =
		| { status: 'loading' }
		| { status: 'not-found' }
		| { status: 'error'; message: string }
		| {
				status: 'ready';
				alias: string;
				draft: AdminSectionDraft;
				topic: AdminDraftTopic;
				busy: boolean;
		  };

	type ReadyState = Extract<State, { status: 'ready' }>;

	let view = $state<State>({ status: 'loading' });
	let notice = $state<{ tone: 'ok' | 'error'; text: string } | null>(null);
	let loadId = 0;

	$effect(() => {
		const alias = params.alias;
		const topicParam = params.id;
		void load(alias, topicParam);
	});

	async function load(alias: string, rawTopic: string): Promise<void> {
		const id = ++loadId;
		view = { status: 'loading' };
		notice = null;

		const topicId = parseRouteId(rawTopic);
		if (topicId === undefined) {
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
			view = { status: 'error', message: 'Could not load this topic. Try again.' };
			return;
		}

		const draft = (await response.json()) as AdminSectionDraft;
		if (id !== loadId) return;
		const topic = draft.topics.find((candidate) => candidate.id === topicId);
		if (!topic) {
			view = { status: 'not-found' };
			return;
		}

		view = {
			status: 'ready',
			alias,
			draft,
			topic,
			busy: false
		};
	}

	function draftBody(current: ReadyState): AdminSectionDraftBody {
		return {
			name: current.draft.section.name,
			topics: current.draft.topics.map((topic) =>
				topic.id === current.topic.id ? current.topic : topic
			)
		};
	}

	async function saveTopicName(): Promise<void> {
		const current = view;
		if (current.status !== 'ready' || current.busy) return;

		notice = null;
		if (current.topic.name.trim() === '') {
			notice = { tone: 'error', text: 'The topic name cannot be empty.' };
			return;
		}

		current.busy = true;
		const response = await putApi(
			`/api/admin/tours/${encodeURIComponent(current.alias)}/sections/${current.draft.section.number}`,
			draftBody(current)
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
					? 'This topic draft is invalid. Nothing has been written.'
					: 'The topic could not be saved. Try again.';
			notice = { tone: 'error', text };
			return;
		}

		const saved = (await response.json()) as AdminSectionSaveResponse;
		if (view !== current) return;
		const savedTopic = saved.draft.topics.find((candidate) => candidate.id === current.topic.id);
		if (!savedTopic) {
			view = { status: 'not-found' };
			return;
		}

		current.draft = saved.draft;
		current.topic = savedTopic;
		notice = { tone: 'ok', text: 'Topic saved.' };
	}

	type FieldState = 'authored' | 'not-applicable' | 'unwritten';

	function fieldState(field: AdminDraftField): FieldState {
		if (field.notApplicable) return 'not-applicable';
		return field.text.trim() !== '' ? 'authored' : 'unwritten';
	}

	function fieldStateLabel(state: FieldState): string {
		switch (state) {
			case 'authored':
				return 'Authored';
			case 'not-applicable':
				return 'Not applicable';
			case 'unwritten':
				return 'Unwritten';
		}
	}

	function sectionHref(alias: string, sectionNumber: number): string {
		return resolve('/tours/[alias]/sections/[number]', {
			alias,
			number: String(sectionNumber)
		});
	}

	function milestoneHref(alias: string, topicId: number, milestoneId: number): string {
		return resolve('/tours/[alias]/topics/[id]/milestones/[milestoneId]', {
			alias,
			id: String(topicId),
			milestoneId: String(milestoneId)
		});
	}
</script>

{#if view.status === 'loading'}
	<p class="muted">Loading topic…</p>
{:else if view.status === 'not-found'}
	<section class="panel sign-in">
		<h2>Topic not found</h2>
		<p>This topic does not exist.</p>
		<a class="button button-quiet" href={resolve('/')}>Back to all Tours</a>
	</section>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>Topic unavailable</h2>
		<p>{view.message}</p>
		<button
			class="button button-quiet"
			type="button"
			onclick={() => void load(params.alias, params.id)}
		>
			Retry
		</button>
	</section>
{:else}
	<p class="crumbs">
		<a href={sectionHref(view.alias, view.draft.section.number)}>
			← {view.alias} · Section {view.draft.section.number}: {view.draft.section.name}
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

	<section class="editor-panel" aria-labelledby="topic-heading">
		<div class="editor-heading">
			<div>
				<p class="eyebrow">Tour {view.alias} · Topic</p>
				<h2 id="topic-heading">Topic {view.topic.id}</h2>
			</div>
		</div>

		<div class="topic-heading">
			<label>
				<span>Name</span>
				<input type="text" bind:value={view.topic.name} maxlength="200" />
			</label>
		</div>

		<div class="editor-actions">
			<button
				class="button"
				type="button"
				onclick={() => void saveTopicName()}
				disabled={view.busy}
			>
				{view.busy ? 'Saving…' : 'Save name'}
			</button>
			<a class="button button-quiet" href={sectionHref(view.alias, view.draft.section.number)}>
				Back to section
			</a>
		</div>
	</section>

	<section class="topics-panel" aria-labelledby="milestones-heading">
		<div class="table-heading">
			<h2 id="milestones-heading">Milestones</h2>
			<p>
				Milestones arrive with Tour installation and cannot be added, deleted, reordered or
				removed here. Open a Milestone to edit its name and six Fields.
			</p>
		</div>

		{#if view.topic.milestones.length === 0}
			<p class="topic-empty">This topic has no milestones.</p>
		{:else}
			<ol class="topic-list">
				{#each view.topic.milestones as milestone, milestoneIndex (milestone.id)}
					<li class="milestone-row">
						<span class="topic-order">{milestoneIndex + 1}</span>
						<div class="milestone-summary">
							<a
								class="name-link"
								href={milestoneHref(view.alias, view.topic.id, milestone.id)}
							>
								{milestone.name}
							</a>
							<ul class="milestone-fields">
								{#each milestone.fields as field (field.key)}
									{@const state = fieldState(field)}
									<li class={`milestone-field milestone-field-${state}`}>
										<span class="field-key">{field.key}</span>
										<span>{fieldStateLabel(state)}</span>
									</li>
								{/each}
							</ul>
						</div>
					</li>
				{/each}
			</ol>
		{/if}
	</section>
{/if}
