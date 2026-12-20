<script lang="ts">
	type Props = {
		href: string;
		label: string;
		glyph?: 'chevron' | 'home';
		align?: 'start' | 'end';
	};

	let { href, label, glyph = 'chevron', align = 'start' }: Props = $props();
</script>

<a class="back" class:end={align === 'end'} {href} aria-label={label}>
	{#if glyph === 'home'}
		<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true">
			<path d="M3.5 10.8 12 4l8.5 6.8"></path>
			<path d="M5.8 9.4V20h12.4V9.4"></path>
		</svg>
	{:else}
		<span aria-hidden="true">‹</span>
	{/if}
</a>

<style>
	.back {
		display: grid;
		place-items: center;
		flex: none;
		width: 2.4rem;
		height: 2.4rem;
		border-radius: 50%;
		background: #fff;
		border: 1px solid #e1e7dc;
		color: #14221a;
		font-size: 1.7rem;
		line-height: 1;
		text-decoration: none;
	}

	.back span {
		margin-top: -0.15rem;
	}

	.end {
		margin-left: auto;
	}

	.glyph {
		width: 1.25rem;
		height: 1.25rem;
	}

	.glyph path {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
</style>
