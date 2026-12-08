#!/usr/bin/env bash
# Piku release phase for the temporary isusanin instance (ADR 0008).
# Runs on the VPS as the piku user with cwd = the app checkout root,
# after Piku's own (partial) package-manager step and before workers start.
set -euo pipefail

APP_NAME="$(basename "$PWD")"
ENV_FILE="$HOME/.piku/envs/$APP_NAME/ENV"

# Secrets and live settings are installed by scripts/deploy-isusanin.sh setup.
# The copy lets `node --env-file-if-exists=.env` and one-off commands see them.
if [ -f "$ENV_FILE" ]; then
  cp "$ENV_FILE" .env
fi

# Piku's deploy_node creates node_modules as a symlink into
# ~/.piku/envs/<app>/node_modules. pnpm cannot install through that symlink
# (ENOTDIR: not a directory), so let pnpm own a real workspace node_modules
# directory in the checkout.
if [ -L node_modules ]; then
  rm node_modules
fi

# Full install including devDependencies: the API and bot run through tsx,
# and the SPA builds need Vite/SvelteKit. NODE_ENV=production (set for the
# runtime workers in the Procfile) would make pnpm skip devDependencies.
env NODE_ENV=development pnpm install --frozen-lockfile

# Build both SPAs sequentially (learn, then admin). NODE_ENV is unset so Vite
# builds in production mode; the heap cap keeps the ~1 GB VPS away from the
# OOM killer (ADR 0004's warning). If builds still OOM, the fallback is local
# builds rsynced into apps/*/build — the nginx include serves the same paths.
env -u NODE_ENV NODE_OPTIONS=--max-old-space-size=512 pnpm build
