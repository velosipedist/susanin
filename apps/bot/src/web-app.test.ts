import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openKeyboard, resolveWebAppTarget } from './web-app';

test('a public HTTPS URL opens as a Mini App', () => {
	const target = resolveWebAppTarget('https://random-words.trycloudflare.com/learn/');

	assert.deepEqual(target, {
		url: 'https://random-words.trycloudflare.com/learn/',
		kind: 'mini-app'
	});
	assert.deepEqual(openKeyboard(target), {
		inline_keyboard: [
			[{ text: 'Open Susanin', web_app: { url: target.url } }],
			[{ text: 'Change group', callback_data: 'change-group' }]
		]
	});
});

test('localhost becomes a browser button and is rewritten to 127.0.0.1', () => {
	assert.deepEqual(resolveWebAppTarget('http://localhost:5173/learn/'), {
		url: 'http://127.0.0.1:5173/learn/',
		kind: 'browser'
	});
});

test('HTTPS on localhost still uses the browser fallback', () => {
	assert.deepEqual(resolveWebAppTarget('https://localhost:5173/learn/'), {
		url: 'https://127.0.0.1:5173/learn/',
		kind: 'browser'
	});
});

test('a plain HTTP LAN URL uses a browser button', () => {
	const target = resolveWebAppTarget('http://10.0.1.159:5173/learn/');

	assert.deepEqual(target, {
		url: 'http://10.0.1.159:5173/learn/',
		kind: 'browser'
	});
	assert.deepEqual(openKeyboard(target), {
		inline_keyboard: [
			[{ text: 'Open Susanin', url: 'http://10.0.1.159:5173/learn/' }],
			[{ text: 'Change group', callback_data: 'change-group' }]
		]
	});
});
