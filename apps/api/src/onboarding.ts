import { and, eq, gte, sql } from 'drizzle-orm';
import type { OnboardingStage } from '@susanin/shared';
import type { ApiConfig } from './config';
import { constantTimeEqual } from './constant-time';
import type { SusaninDatabase } from './db';
import { accounts, inviteAttempts } from './db/schema';

export const FAILED_ATTEMPT_LIMIT = 20;
const FAILED_ATTEMPT_WINDOW_MS = 60 * 60 * 1000;

export type StartResult = {
	stage: OnboardingStage;
};

export type InviteResult =
	| { status: 'joined' }
	| { status: 'already-member' }
	| { status: 'invalid' }
	| { status: 'rate-limited' };

function displayNameFor(firstName: string): string {
	return firstName.trim() || 'Learner';
}

export function startOnboarding(
	db: SusaninDatabase,
	input: { telegramId: number; firstName: string }
): StartResult {
	const displayName = displayNameFor(input.firstName);

	db.update(accounts)
		.set({ displayName })
		.where(eq(accounts.telegramId, input.telegramId))
		.run();

	const account = findAccountByTelegramId(db, input.telegramId);
	if (!account) return { stage: 'awaiting-invite' };

	return { stage: 'ready' };
}

export function submitInvite(
	db: SusaninDatabase,
	config: ApiConfig,
	input: { telegramId: number; firstName: string; code: string }
): InviteResult {
	const existing = findAccountByTelegramId(db, input.telegramId);
	if (existing) {
		return { status: 'already-member' };
	}

	const now = config.now();
	const cutoff = now - FAILED_ATTEMPT_WINDOW_MS;

	const failed = db
		.select({ count: sql<number>`count(*)` })
		.from(inviteAttempts)
		.where(
			and(
				eq(inviteAttempts.telegramId, input.telegramId),
				gte(inviteAttempts.attemptedAt, cutoff)
			)
		)
		.get();

	if ((failed?.count ?? 0) >= FAILED_ATTEMPT_LIMIT) {
		return { status: 'rate-limited' };
	}

	if (!constantTimeEqual(input.code, config.inviteCode)) {
		db.insert(inviteAttempts)
			.values({ telegramId: input.telegramId, attemptedAt: now })
			.run();
		return { status: 'invalid' };
	}

	db.transaction((tx) => {
		tx.delete(inviteAttempts)
			.where(eq(inviteAttempts.telegramId, input.telegramId))
			.run();

		tx.insert(accounts)
			.values({
				telegramId: input.telegramId,
				displayName: displayNameFor(input.firstName),
				isAdmin: config.adminIds.includes(input.telegramId),
				createdAt: now
			})
			.run();
	});

	return { status: 'joined' };
}

export function findAccountByTelegramId(
	db: SusaninDatabase,
	telegramId: number
): typeof accounts.$inferSelect | undefined {
	return db.select().from(accounts).where(eq(accounts.telegramId, telegramId)).get();
}

export function findAccountById(
	db: SusaninDatabase,
	accountId: number
): typeof accounts.$inferSelect | undefined {
	return db.select().from(accounts).where(eq(accounts.id, accountId)).get();
}
