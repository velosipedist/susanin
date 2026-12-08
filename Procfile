release: bash scripts/piku-release.sh
web: env NODE_ENV=production node --env-file-if-exists=.env --import tsx apps/api/src/server.ts
bot: node --env-file-if-exists=.env --import tsx apps/bot/src/index.ts
