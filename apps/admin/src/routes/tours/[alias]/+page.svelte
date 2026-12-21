<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	import type { AdminTourDetailResponse } from '@susanin/shared';
	import { request } from '../../../lib/api';

	let { params }: PageProps = $props();

	type State =
		| { status: 'loading' }
		| { status: 'not-found' }
		| { status: 'error'; message: string }
		| { status: 'ready'; detail: AdminTourDetailResponse };

	let view = $state<State>({ status: 'loading' });
	let loadId = 0;

	$effect(() => {
		const alias = params.alias;
		void load(alias);
	});

	async function load(alias: string): Promise<void> {
		const id = ++loadId;
		view = { status: 'loading' };

		const response = await request(`/api/admin/tours/${encodeURIComponent(alias)}`);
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
			view = { status: 'error', message: 'Could not load this Tour. Try again.' };
			return;
		}

		const detail = (await response.json()) as AdminTourDetailResponse;
		if (id !== loadId) return;
		view = { status: 'ready', detail };
	}
</script>

{#if view.status === 'loading'}
	<p class="muted">Loading Tour…</p>
{:else if view.status === 'not-found'}
	<section class="panel sign-in">
		<h2>Tour not found</h2>
		<p>This Tour does not exist.</p>
		<a class="button button-quiet" href={resolve('/')}>Back to all Tours</a>
	</section>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>Tour unavailable</h2>
		<p>{view.message}</p>
		<button class="button button-quiet" type="button" onclick={() => void load(params.alias)}>
			Retry
		</button>
	</section>
{:else}
	<p class="crumbs">
		<a href={resolve('/')}>← All Tours</a>
	</p>

	<section class="table-panel" aria-labelledby="sections-heading">
		<div class="table-heading">
			<p class="eyebrow">Tour</p>
			<h2 id="sections-heading">{view.detail.tour.name}</h2>
			<p>Tour Alias: <code>{view.detail.tour.alias}</code></p>
		</div>

		<table>
			<thead>
				<tr>
					<th class="number" scope="col">#</th>
					<th scope="col">Section</th>
				</tr>
			</thead>
			<tbody>
				{#each view.detail.sections as section (section.number)}
					<tr>
						<td class="number">{section.number}</td>
						<td class="name">
							<a
								class="name-link"
								href={resolve('/tours/[alias]/sections/[number]', {
									alias: view.detail.tour.alias,
									number: String(section.number)
								})}
							>
								{section.name}
							</a>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>

		{#if view.detail.sections.length === 0}
			<p class="topic-empty">This Tour has no Sections.</p>
		{/if}
	</section>
{/if}
