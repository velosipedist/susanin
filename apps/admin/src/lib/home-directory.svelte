<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import {
		GROUPS,
		isGroup,
		type AdminCohortResponse,
		type AdminLearnerListResponse,
		type AdminQuizListResponse
	} from '@susanin/shared';
	import { putApi, request } from './api';
	import { sectionGroup } from './cohort';

	type State =
		| { status: 'loading' }
		| { status: 'error'; message: string }
		| {
				status: 'ready';
				cohort: AdminCohortResponse;
				quizList: AdminQuizListResponse;
				learnerList: AdminLearnerListResponse;
		  };

	let view = $state<State>({ status: 'loading' });
	let actionMessage = $state('');

	onMount(() => {
		void load();
	});

	async function load(): Promise<void> {
		view = { status: 'loading' };
		const [cohortResponse, quizzesResponse, learnersResponse] = await Promise.all([
			request('/api/admin/cohort'),
			request('/api/admin/quizzes'),
			request('/api/admin/learners')
		]);
		if (
			!cohortResponse ||
			!quizzesResponse ||
			!learnersResponse ||
			!cohortResponse.ok ||
			!quizzesResponse.ok ||
			!learnersResponse.ok
		) {
			view = { status: 'error', message: 'Could not load the admin directory. Try again.' };
			return;
		}

		const cohort = (await cohortResponse.json()) as AdminCohortResponse;
		const quizList = (await quizzesResponse.json()) as AdminQuizListResponse;
		const learnerList = (await learnersResponse.json()) as AdminLearnerListResponse;
		view = { status: 'ready', cohort, quizList, learnerList };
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
</script>

{#if actionMessage}
	<p class="notice notice-error" role="alert">{actionMessage}</p>
{/if}

{#if view.status === 'loading'}
	<p class="muted">Loading sections, quizzes and learners…</p>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>Admin directory unavailable</h2>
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
								value={sectionGroup(view.cohort, section.number) ?? ''}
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

	<section class="table-panel home-table" aria-labelledby="quizzes-heading">
		<div class="table-heading">
			<h2 id="quizzes-heading">Quizzes</h2>
		</div>
		<table>
			<thead>
				<tr>
					<th scope="col">Quiz</th>
					<th scope="col">Quiz Code</th>
					<th scope="col">Admin-touched</th>
				</tr>
			</thead>
			<tbody>
				{#each view.quizList.quizzes as quiz (quiz.code)}
					<tr>
						<td class="name">
							<a class="name-link" href={resolve('/quizzes/[code]', { code: quiz.code })}>
								{quiz.name}
							</a>
						</td>
						<td><code>{quiz.code}</code></td>
						<td>
							{#if quiz.adminTouched}
								<span class="admin-touched">Admin-touched</span>
							{:else}
								<span class="muted">—</span>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</section>

	<section class="table-panel home-table" aria-labelledby="learners-heading">
		<div class="table-heading">
			<h2 id="learners-heading">Learners</h2>
		</div>
		<table>
			<thead>
				<tr>
					<th scope="col">Learner</th>
					<th scope="col">Group</th>
				</tr>
			</thead>
			<tbody>
				{#each view.learnerList.learners as learner (learner.telegramId)}
					<tr>
						<td class="name">
							<a
								class="name-link"
								href={resolve('/learners/[telegramId]', {
									telegramId: String(learner.telegramId)
								})}
							>
								{learner.displayName}
							</a>
						</td>
						<td>{learner.group}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</section>
{/if}
