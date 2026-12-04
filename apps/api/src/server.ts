import { serve } from '@hono/node-server';
import { createApp } from './app';
import { loadConfig, type ApiConfig } from './config';
import { openDatabase } from './db';

const config = loadConfigOrExit();
// The API only opens and migrates; db:reset is the sole provisioning path.
const { db, close } = openDatabase(config.databaseFile);

const app = createApp({ db, config });

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
	console.log(`Susanin API listening on http://localhost:${info.port}`);
	console.log(`Database (${config.instance}): ${config.databaseFile}`);
});

function shutdown(): void {
	server.close();
	close();
	process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function loadConfigOrExit(): ApiConfig {
	try {
		return loadConfig();
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
