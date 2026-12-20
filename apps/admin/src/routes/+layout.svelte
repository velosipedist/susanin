<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import type { AdminAccount, AdminAuthMethodsResponse, AdminSessionResponse } from '@susanin/shared';
	import type { LayoutProps } from './$types';
	import { request } from '../lib/api';
	import '../app.css';

	type View =
		| { status: 'loading' }
		| { status: 'signed-out' }
		| { status: 'forbidden'; account: AdminAccount }
		| { status: 'unavailable' }
		| { status: 'ready'; account: AdminAccount };

	let { children }: LayoutProps = $props();

	let view = $state<View>({ status: 'loading' });
	let authMethods = $state<AdminAuthMethodsResponse | null>(null);
	let loginMessage = $state('');

	onMount(() => {
		loginMessage = loginErrorMessage(
			new URLSearchParams(window.location.search).get('error')
		);
		void loadAuthMethods();
		void load();
	});

	async function loadAuthMethods(): Promise<void> {
		const response = await request('/api/admin/auth/methods');
		if (!response?.ok) return;
		authMethods = (await response.json()) as AdminAuthMethodsResponse;
	}

	async function load(): Promise<void> {
		view = { status: 'loading' };

		const session = await request('/api/admin/session');
		if (!session) {
			view = { status: 'unavailable' };
			return;
		}

		if (session.status === 401) {
			view = { status: 'signed-out' };
			return;
		}

		if (!session.ok) {
			view = { status: 'unavailable' };
			return;
		}

		const body = (await session.json()) as AdminSessionResponse;
		if (!body.account.isAdmin) {
			view = { status: 'forbidden', account: body.account };
			return;
		}

		view = { status: 'ready', account: body.account };
	}

	function loginErrorMessage(code: string | null): string {
		switch (code) {
			case 'not-invited':
				return 'This Telegram account has not joined the tour yet. Use the invite code in the bot first.';
			case 'login-failed':
				return 'Telegram sign-in did not complete. Try again.';
			case 'login-unavailable':
				return 'Admin sign-in is not configured. Set the Telegram OIDC credentials in .env.';
			default:
				return '';
		}
	}
</script>

<svelte:head>
	<title>Susanin · Admin</title>
	<meta name="theme-color" content="#f4f6f2" />
</svelte:head>

<main class="shell">
	<header class="masthead">
		<div>
			<p class="eyebrow">Susanin</p>
			<h1>Tour content admin</h1>
		</div>
		{#if view.status === 'ready'}
			<nav class="top-nav" aria-label="Admin sections">
				<a href={resolve('/')}>Sections</a>
				<a href={resolve('/people')}>People</a>
				<span class="account-label">
					Signed in as <strong>{view.account.displayName}</strong>
					{#if view.account.group}
						· Group {view.account.group}
					{/if}
				</span>
			</nav>
		{/if}
	</header>

	{#if loginMessage}
		<p class="notice" role="alert">{loginMessage}</p>
	{/if}

	{#if view.status === 'loading'}
		<p class="muted">Checking your session…</p>
	{:else if view.status === 'signed-out'}
		<section class="panel sign-in">
			<h2>Sign in to correct the tour</h2>
			<p>
				Admins sign in with their Telegram account. Editing happens here on a desktop browser;
				learning stays in the Mini App.
			</p>
			{#if authMethods === null}
				<p class="muted">Checking sign-in options…</p>
			{:else}
				<div class="sign-in-actions">
					{#if authMethods.telegram}
						<a class="button" href="/api/admin/auth/login">Sign in with Telegram</a>
					{/if}
				</div>
				{#if !authMethods.telegram}
					<p class="notice notice-error" role="alert">
						Admin sign-in is not configured. Set TELEGRAM_OIDC_CLIENT_ID and
						TELEGRAM_OIDC_CLIENT_SECRET in .env, then restart the API.
					</p>
				{/if}
			{/if}
		</section>
	{:else if view.status === 'forbidden'}
		<section class="panel sign-in">
			<h2>Not an admin</h2>
			<p>
				Signed in as {view.account.displayName}, but this account does not have admin rights.
				Ask an existing admin or the owner to grant them.
			</p>
			<p class="muted">
				Local development: add Telegram id {view.account.telegramId} to ADMIN_IDS in .env,
				then restart the API and sign in again.
			</p>
			<a class="button button-quiet" href="/learn/">Open the learner app</a>
		</section>
	{:else if view.status === 'unavailable'}
		<section class="panel sign-in">
			<h2>Admin unavailable</h2>
			<p>The admin API could not be reached. Try again in a moment.</p>
			<button class="button button-quiet" type="button" onclick={() => void load()}>
				Retry
			</button>
		</section>
	{:else}
		{@render children()}
	{/if}
</main>
