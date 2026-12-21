#!/usr/bin/env bash
# Temporary deploy commands for the Piku app `isusanin` at
# https://isusanin.konev.hk (ADR 0008). Production deployment remains the
# manual ADR 0004 path (Caddy + systemd, susanin.konev.hk); this script is
# the temporary stand-in and is meant to be torn down when that lands.
#
# Commands:
#   setup          one-time: install secrets on the VPS, first push, nginx +
#                  certbot, provision the database, health checks
#   deploy         push HEAD; Piku installs, builds and restarts on the VPS;
#                  reload nginx; health checks
#   provision      copy _local/content.yaml up, run db:init --prod and then
#                  tour:persist --prod (interactive: type "prod" at the prompt)
#   logs [proc]    tail VPS logs, optionally one process (web or bot)
#   status         Piku process counts and the public health check
#   bot-off        scale the VPS bot to 0 — run this BEFORE any local bot or
#                  full-stack run: one token, one getUpdates consumer
#   bot-on         scale the VPS bot back to 1 (stop any local bot first)
#   teardown       destroy the app and its nginx site; certificate and data
#                  are kept and their cleanup commands are printed
#
# Secrets come from the local .env (TELEGRAM_BOT_TOKEN, INVITE_CODE,
# ADMIN_IDS, TELEGRAM_OIDC_CLIENT_ID/SECRET); SESSION_SECRET and
# BOT_API_SECRET are generated fresh. A gitignored .env.isusanin overlay,
# if present, is appended last and wins. Nothing secret is committed.
#
# SSH access uses the ~/.ssh/config aliases `prod` (piku user) and
# `prod-root` (root) for the same VPS; no addresses or keys are hard-coded.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP=isusanin
DOMAIN=isusanin.konev.hk
VPS_ROOT=prod-root # ssh connection
VPS_PIKU=prod # ssh connection, piku user on the same VPS
PIKU_ROOT=/home/piku/.piku
APP_DIR="$PIKU_ROOT/apps/$APP"
ENV_DIR="$PIKU_ROOT/envs/$APP"
DATA_DIR="$PIKU_ROOT/data/$APP"
NGINX_DIR="$PIKU_ROOT/nginx"
REMOTE=piku-isusanin
REMOTE_URL="$VPS_PIKU:$APP"

say() { printf '%s\n' "-----> $*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# -n keeps non-interactive ssh calls from stealing stdin: the provision
# step's typed "prod" confirmation (or a piped one) must reach `piku run`.
# The two content pipes below call ssh directly because they feed stdin.
root_ssh() { ssh -n "$VPS_ROOT" "$@"; }
piku_ssh() { ssh "$VPS_PIKU" "$@"; }

# Read one key from a dotenv-style file: last occurrence wins, surrounding
# quotes stripped. Missing file or key yields an empty string.
env_value() {
	local key=$1 file=$2
	[ -f "$file" ] || return 0
	sed -n "s/^${key}=//p" "$file" | tail -n 1 |
		sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

require_committed() {
	local files=(Procfile ENV piku-includes/isusanin.conf scripts/piku-release.sh scripts/deploy-isusanin.sh)
	local f
	for f in "${files[@]}"; do
		git -C "$ROOT" ls-files --error-unmatch "$f" >/dev/null 2>&1 ||
			die "$f is not committed; commit the deploy files first"
	done
	[ -z "$(git -C "$ROOT" status --porcelain -- "${files[@]}")" ] ||
		die "the deploy files have uncommitted changes; commit them first"
}

ensure_remote() {
	if git -C "$ROOT" remote get-url "$REMOTE" >/dev/null 2>&1; then
		git -C "$ROOT" remote set-url "$REMOTE" "$REMOTE_URL"
	else
		git -C "$ROOT" remote add "$REMOTE" "$REMOTE_URL"
	fi
}

push() {
	require_committed
	say "pushing HEAD to $REMOTE_URL (Piku installs, builds and restarts on the VPS; this takes minutes)"
	git -C "$ROOT" push "$REMOTE" HEAD:main
}

sync_nginx() {
	# /etc/nginx/sites-enabled is a symlink to Piku's nginx conf directory,
	# so the vhost Piku generates on every deploy is already in place; a
	# graceful reload is all that is needed to apply it.
	root_ssh "nginx -t && systemctl reload nginx"
}

health_check() {
	local attempts=${1:-1} i
	for ((i = 1; i <= attempts; i++)); do
		if curl -fsS --max-time 10 "https://$DOMAIN/api/health" 2>/dev/null | grep -q '"ok":true'; then
			say "health ok: https://$DOMAIN/api/health"
			return 0
		fi
		sleep 2
	done
	die "health check failed: https://$DOMAIN/api/health (see: scripts/deploy-isusanin.sh logs)"
}

spa_check() {
	local path
	for path in /learn/ /admin/; do
		curl -fsS -o /dev/null --max-time 10 "https://$DOMAIN$path" ||
			die "SPA check failed: https://$DOMAIN$path"
		say "serving https://$DOMAIN$path"
	done
}

cmd_setup() {
	cd "$ROOT"
	[ -f .env ] || die "missing $ROOT/.env (copy .env.example and fill it in)"
	local token invite admins oidc_id oidc_secret
	token=$(env_value TELEGRAM_BOT_TOKEN .env)
	invite=$(env_value INVITE_CODE .env)
	admins=$(env_value ADMIN_IDS .env)
	oidc_id=$(env_value TELEGRAM_OIDC_CLIENT_ID .env)
	oidc_secret=$(env_value TELEGRAM_OIDC_CLIENT_SECRET .env)
	[ -n "$token" ] || die "TELEGRAM_BOT_TOKEN is empty in .env"
	[ -n "$invite" ] || die "INVITE_CODE is empty in .env"
	[ -n "$admins" ] || die "ADMIN_IDS is empty in .env; at least one admin Telegram id is needed"
	if [ -z "$oidc_id" ] || [ -z "$oidc_secret" ]; then
		say "warning: OIDC credentials missing in .env; admin login stays disabled until they are set"
	fi
	root_ssh "test ! -d '$APP_DIR'" ||
		die "the app $APP already exists on the VPS; use deploy (or teardown first)"
	require_committed
	ensure_remote

	# The secrets file repeats the committed ENV so the certbot renewal hook
	# (piku-sync-certs) finds NGINX_SERVER_NAME here, and so `piku run` and
	# the .env copy see one complete environment.
	say "installing secrets ENV and data directory on the VPS"
	local content
	content="$(cat ENV)
SESSION_SECRET=$(openssl rand -hex 32)
BOT_API_SECRET=$(openssl rand -hex 32)
TELEGRAM_BOT_TOKEN=$token
INVITE_CODE=$invite
ADMIN_IDS=$admins"
	if [ -n "$oidc_id" ] && [ -n "$oidc_secret" ]; then
		content+="
TELEGRAM_OIDC_CLIENT_ID=$oidc_id
TELEGRAM_OIDC_CLIENT_SECRET=$oidc_secret"
	fi
	if [ -f .env.isusanin ]; then
		content+="
$(cat .env.isusanin)"
	fi
	printf '%s\n' "$content" | ssh "$VPS_ROOT" "install -d -o piku -g piku -m 700 '$ENV_DIR' '$DATA_DIR' &&
		umask 077 && cat > '$ENV_DIR/ENV.new' &&
		chown piku:piku '$ENV_DIR/ENV.new' && chmod 600 '$ENV_DIR/ENV.new' &&
		mv '$ENV_DIR/ENV.new' '$ENV_DIR/ENV'"

	push

	say "reloading nginx (sites-enabled is Piku's conf directory; self-signed until certbot runs)"
	root_ssh "nginx -t && systemctl reload nginx"

	say "issuing the certificate (certbot webroot through Piku's ACME location)"
	root_ssh "certbot certonly --webroot -w '$PIKU_ROOT/acme' -d '$DOMAIN' --agree-tos -n"
	root_ssh "install -o piku -g piku -m 644 '/etc/letsencrypt/live/$DOMAIN/fullchain.pem' '$NGINX_DIR/$APP.crt' &&
		install -o piku -g piku -m 600 '/etc/letsencrypt/live/$DOMAIN/privkey.pem' '$NGINX_DIR/$APP.key' &&
		nginx -t && systemctl reload nginx"

	cmd_provision
	health_check 15
	spa_check

	say "done. Reminders:"
	echo "  - BotFather -> your bot -> Login Widget: add https://$DOMAIN/api/admin/auth/callback to the Allowed URLs"
	echo "  - the VPS bot polls the same token as local dev: run bot-off before any local bot/full-stack run"
	echo "  - repeat deploys: pnpm deploy:tmp"
}

cmd_deploy() {
	cd "$ROOT"
	ensure_remote
	push
	# Piku spawns workers before the release phase finishes, so restart to
	# make the API and bot load the freshly pushed code and .env.
	piku_ssh restart "$APP"
	sync_nginx
	health_check 15
	say "deployed https://$DOMAIN"
}

cmd_provision() {
	local file=${1:-$ROOT/_local/content.yaml}
	local has_content=false
	if [ -f "$file" ]; then
		has_content=true
		say "copying the content file to $DATA_DIR/content.yaml"
		root_ssh "install -d -o piku -g piku -m 700 '$DATA_DIR'"
		cat "$file" | ssh "$VPS_ROOT" "umask 077 && cat > '$DATA_DIR/content.yaml.new' &&
			chown piku:piku '$DATA_DIR/content.yaml.new' &&
			mv '$DATA_DIR/content.yaml.new' '$DATA_DIR/content.yaml'"
	else
		say "warning: $file not found; provisioning only an empty schema (onboarding works, no Tours or cards)"
	fi
	say "running db:init --prod on the VPS"
	piku_ssh run "$APP" -- pnpm db:init --prod
	if [ "$has_content" = true ]; then
		say "running tour:persist --prod on the VPS (type 'prod' at the confirmation prompt)"
		piku_ssh run "$APP" -- pnpm tour:persist --prod --file "$DATA_DIR/content.yaml"
	fi
	piku_ssh restart "$APP"
}

cmd_logs() {
	if [ $# -gt 0 ]; then
		piku_ssh logs "$APP" "$1"
	else
		piku_ssh logs "$APP"
	fi
}

cmd_status() {
	piku_ssh ps "$APP"
	health_check
}

cmd_bot_off() {
	piku_ssh ps:scale "$APP" bot=0
	say "VPS bot stopped; a local bot may poll the token now"
}

cmd_bot_on() {
	piku_ssh ps:scale "$APP" bot=1
	say "VPS bot polling; stop any local bot (one getUpdates consumer per token)"
}

cmd_teardown() {
	local answer
	read -r -p "Destroy the Piku app and nginx site for $DOMAIN? Type the domain to confirm: " answer
	[ "$answer" = "$DOMAIN" ] || die "aborted"
	piku_ssh destroy "$APP"
	root_ssh "rm -f '/etc/nginx/sites-enabled/$APP.conf' && nginx -t && systemctl reload nginx"
	git -C "$ROOT" remote remove "$REMOTE" 2>/dev/null || true
	say "app and nginx site removed. Kept, clean up manually if desired:"
	echo "  certificate: ssh $VPS_ROOT certbot delete --cert-name $DOMAIN"
	echo "  data:        ssh $VPS_ROOT rm -rf $DATA_DIR"
}

usage() {
	cat <<'EOF'
Usage: scripts/deploy-isusanin.sh <command>

  setup          one-time: secrets, first push, nginx + certbot, provision, checks
  deploy         push HEAD; Piku rebuilds and restarts; reload nginx; checks
  provision      copy _local/content.yaml up, run db:init --prod, then tour:persist (type "prod")
  logs [proc]    tail VPS logs (optionally one process: web or bot)
  status         Piku process counts and the public health check
  bot-off        scale the VPS bot to 0 before running a local bot
  bot-on         scale the VPS bot back to 1 (stop any local bot first)
  teardown       destroy the app and its nginx site; certificate and data kept
EOF
}

case "${1:-}" in
	setup) shift; cmd_setup "$@" ;;
	deploy) shift; cmd_deploy "$@" ;;
	provision) shift; cmd_provision "$@" ;;
	logs) shift; cmd_logs "$@" ;;
	status) shift; cmd_status "$@" ;;
	bot-off) shift; cmd_bot_off "$@" ;;
	bot-on) shift; cmd_bot_on "$@" ;;
	teardown) shift; cmd_teardown "$@" ;;
	*) usage; exit 1 ;;
esac
