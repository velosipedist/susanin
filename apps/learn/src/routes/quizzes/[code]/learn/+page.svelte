<script lang="ts">
	import { page } from '$app/state';
	import QuizRunScreen from '#lib/quiz-run.svelte';

	const code = $derived(page.params.code ?? '');
</script>

<QuizRunScreen mode="feedback" {code} />
