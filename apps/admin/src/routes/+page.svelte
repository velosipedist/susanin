<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { GROUPS, isGroup, type AdminCohortResponse } from '@susanin/shared';
	import { putApi, request } from '../lib/api';

	type State =
		| { status: 'loading' }
		| { status: 'error'; message: string }
		| { status: 'ready'; cohort: AdminCohortResponse };

	let view = $state<State>({ status: 'loading' });
	let actionMessage = $state('');

	onMount(() => {
		void load();
	});

	async function load(): Promise<void> {
		view = { status: 'loading' };
		const response = await request('/api/admin/cohort');
		if (!response || !response.ok) {
			view = { status: 'error', message: 'Could not load sections. Try again.' };
			return;
		}

		view = { status: 'ready', cohort: (await response.json()) as AdminCohortResponse };
	}

	async function assignSectionGroup(sectionNumber: number, value: string): Promise<void> {
		const current = view;
		if (current.status !== 'ready') return;

		const group = isGroup(value) ? value : null;
		const response = await putApi(`/api/admin/sections/${sectionNumber}/group`, { group });
		if (!response || !response.ok) {
			actionMessage = `Could not assign section ${sectionNumber}. Try again.`;
			return;
		}

		actionMessage = '';
		const cohort = (await response.json()) as AdminCohortResponse;
		if (view !== current) return;
		current.cohort = cohort;
	}

	function sectionGroup(cohort: AdminCohortResponse, sectionNumber: number): string {
		return cohort.sections.find((section) => section.number === sectionNumber)?.group ?? '';
	}
</script>

{#if actionMessage}
	<p class="notice notice-error" role="alert">{actionMessage}</p>
{/if}

{#if view.status === 'loading'}
	<p class="muted">Loading sections…</p>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>Sections unavailable</h2>
		<p>{view.message}</p>
		<button class="button button-quiet" type="button" onclick={() => void load()}>
			Retry
		</button>
	</section>
{:else}
	<section class="table-panel" aria-labelledby="sections-heading">
		<div class="table-heading">
			<h2 id="sections-heading">Sections</h2>
		</div>
		<table>
			<thead>
				<tr>
					<th class="number" scope="col">#</th>
					<th scope="col">Section</th>
					<th scope="col">Group</th>
				</tr>
			</thead>
			<tbody>
				{#each view.cohort.sections as section (section.number)}
					<tr>
						<td class="number">{section.number}</td>
						<td class="name">
							<a
								class="name-link"
								href={resolve('/sections/[number]', {
									number: String(section.number)
								})}
							>
								{section.name}
							</a>
						</td>
						<td>
							<select
								class="group-select"
								aria-label={`Group for section ${section.number}`}
								value={sectionGroup(view.cohort, section.number)}
								onchange={(event) =>
									void assignSectionGroup(section.number, event.currentTarget.value)}
							>
								<option value="">Unassigned</option>
								{#each GROUPS as group (group)}
									<option value={group}>{group}</option>
								{/each}
							</select>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</section>
{/if}
