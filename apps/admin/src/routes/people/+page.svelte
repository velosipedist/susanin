<script lang="ts">
	import { onMount } from 'svelte';
	import {
		GROUPS,
		isGroup,
		type AdminPeopleResponse,
		type AdminPerson
	} from '@susanin/shared';
	import { putApi, request } from '../../lib/api';

	type State =
		| { status: 'loading' }
		| { status: 'error'; message: string }
		| { status: 'ready'; people: AdminPeopleResponse };

	let view = $state<State>({ status: 'loading' });
	let actionMessage = $state('');

	onMount(() => {
		void load();
	});

	async function load(): Promise<void> {
		view = { status: 'loading' };
		const response = await request('/api/admin/people');
		if (!response || !response.ok) {
			view = { status: 'error', message: 'Could not load people. Try again.' };
			return;
		}

		view = { status: 'ready', people: (await response.json()) as AdminPeopleResponse };
	}

	async function movePerson(person: AdminPerson, value: string): Promise<void> {
		const current = view;
		if (current.status !== 'ready' || !isGroup(value)) return;

		const response = await putApi(`/api/admin/accounts/${person.telegramId}/group`, {
			group: value
		});
		if (!response || !response.ok) {
			actionMessage = `Could not move ${person.displayName}. Try again.`;
			return;
		}

		actionMessage = '';
		const people = (await response.json()) as AdminPeopleResponse;
		if (view !== current) return;
		current.people = people;
	}

	async function toggleAdmin(person: AdminPerson): Promise<void> {
		const current = view;
		if (current.status !== 'ready') return;

		const response = await putApi(`/api/admin/accounts/${person.telegramId}/admin`, {
			isAdmin: !person.isAdmin
		});
		if (!response || !response.ok) {
			actionMessage = `Could not change admin rights for ${person.displayName}. Try again.`;
			return;
		}

		actionMessage = '';
		const people = (await response.json()) as AdminPeopleResponse;
		if (view !== current) return;
		current.people = people;
	}
</script>

{#if actionMessage}
	<p class="notice notice-error" role="alert">{actionMessage}</p>
{/if}

{#if view.status === 'loading'}
	<p class="muted">Loading people…</p>
{:else if view.status === 'error'}
	<section class="panel sign-in">
		<h2>People unavailable</h2>
		<p>{view.message}</p>
		<button class="button button-quiet" type="button" onclick={() => void load()}>
			Retry
		</button>
	</section>
{:else}
	<section class="table-panel people-panel" aria-labelledby="people-heading">
		<div class="table-heading">
			<h2 id="people-heading">People</h2>
			<p>
				Every account with its Telegram id, group and the number of sections it has touched.
				Moving a learner changes their scope immediately and leaves progress untouched.
				<code>ADMIN_IDS</code> remains an admin grant.
			</p>
		</div>

		<table>
			<thead>
				<tr>
					<th class="number" scope="col">Telegram id</th>
					<th scope="col">Name</th>
					<th scope="col">Group</th>
					<th class="count" scope="col">Sections touched</th>
					<th scope="col">Admin</th>
				</tr>
			</thead>
			<tbody>
				{#each view.people.people as person (person.telegramId)}
					<tr>
						<td class="number telegram-id">{person.telegramId}</td>
						<td class="name">{person.displayName}</td>
						<td>
							<select
								class="group-select"
								aria-label={`Group for ${person.displayName}`}
								value={person.group ?? ''}
								onchange={(event) => void movePerson(person, event.currentTarget.value)}
							>
								<option value="" disabled>No group</option>
								{#each GROUPS as group (group)}
									<option value={group}>{group}</option>
								{/each}
							</select>
						</td>
						<td class="count">{person.touchedSections}</td>
						<td>
							<button
								class="button button-small"
								class:button-quiet={person.isAdmin}
								type="button"
								onclick={() => void toggleAdmin(person)}
							>
								{person.isAdmin ? 'Revoke admin' : 'Grant admin'}
							</button>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</section>
{/if}
