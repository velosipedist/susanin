<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import type {
		AdminDashboardResponse,
		AdminLearnerListResponse,
		AdminQuizListResponse
	} from '@susanin/shared';
	import { request } from './api';

	type State =
		| { status: 'loading' }
		| { status: 'error'; message: string }
		| {
				status: 'ready';
				dashboard: AdminDashboardResponse;
				quizList: AdminQuizListResponse;
				learnerList: AdminLearnerListResponse;
		  };

	let view = $state<State>({ status: 'loading' });

	onMount(() => {
		void load();
	});

	async function load(): Promise<void> {
		view = { status: 'loading' };
		const [dashboardResponse, quizzesResponse, learnersResponse] = await Promise.all([
			request('/api/admin/dashboard'),
			request('/api/admin/quizzes'),
			request('/api/admin/learners')
		]);
		if (
			!dashboardResponse ||
			!quizzesResponse ||
			!learnersResponse ||
			!dashboardResponse.ok ||
			!quizzesResponse.ok ||
			!learnersResponse.ok
		) {
			view = { status: 'error', message: 'Could not load the admin directory. Try again.' };
			return;
		}

		const dashboard = (await dashboardResponse.json()) as AdminDashboardResponse;
		const quizList = (await quizzesResponse.json()) as AdminQuizListResponse;
		const learnerList = (await learnersResponse.json()) as AdminLearnerListResponse;
		view = { status: 'ready', dashboard, quizList, learnerList };
	}
</script>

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
				</tr>
			</thead>
			<tbody>
				{#each view.dashboard.sections as section (section.number)}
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
					</tr>
				{/each}
			</tbody>
		</table>
	</section>
{/if}
