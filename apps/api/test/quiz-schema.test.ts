import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { openDatabase, type SusaninDatabase } from '../src/db';
import { ensureGroups } from '../src/db/groups';
import {
	accounts,
	blindReplyChoices,
	blindRuns,
	feedbackReplyChoices,
	feedbackRuns,
	feedbackRunQuestions,
	quizOptions,
	quizQuestions,
	quizSlots,
	quizzes
} from '../src/db/schema';
import { parseQuiz } from '../src/quiz/format';
import { persistQuiz } from '../src/quiz/persist';

const FIXTURE = fileURLToPath(new URL('./fixtures/quiz.yaml', import.meta.url));

function freshDatabase() {
	const handle = openDatabase(':memory:');
	ensureGroups(handle.db);
	persistQuiz({ db: handle.db, quiz: parseQuiz(readFileSync(FIXTURE, 'utf8')) });
	const account = handle.db
		.insert(accounts)
		.values({ telegramId: 9900, displayName: 'Schema Learner', groupName: 'A', createdAt: 0 })
		.returning({ id: accounts.id })
		.get();
	if (!account) throw new Error('Could not insert account');
	return { ...handle, account };
}

function questionRow(db: SusaninDatabase, number: number) {
	const quiz = db.select().from(quizzes).get();
	if (!quiz) throw new Error('Missing Quiz');
	return db
		.select()
		.from(quizQuestions)
		.where(eq(quizQuestions.quizId, quiz.id))
		.all()
		.find((question) => question.number === number)!;
}

describe('the Quiz schema keeps the run invariants', () => {
	it('allows one open and one completed Blind Run per learner and Quiz', () => {
		const { db, close, account } = freshDatabase();
		const quiz = db.select().from(quizzes).get()!;

		const completed = db
			.insert(blindRuns)
			.values({
				quizId: quiz.id,
				accountId: account.id,
				status: 'completed',
				startedAt: 1,
				completedAt: 2
			})
			.returning({ id: blindRuns.id })
			.get()!;
		db.insert(blindRuns)
			.values({
				quizId: quiz.id,
				accountId: account.id,
				status: 'incomplete',
				startedAt: 3
			})
			.run();

		expect(() =>
			db
				.insert(blindRuns)
				.values({
					quizId: quiz.id,
					accountId: account.id,
					status: 'incomplete',
					startedAt: 4
				})
				.run()
		).toThrow();
		expect(() =>
			db
				.insert(blindRuns)
				.values({
					quizId: quiz.id,
					accountId: account.id,
					status: 'completed',
					startedAt: 5,
					completedAt: 6
				})
				.run()
		).toThrow();

		// The Feedback baseline is the completed Blind Run.
		db.insert(feedbackRuns)
			.values({
				quizId: quiz.id,
				accountId: account.id,
				blindRunId: completed.id,
				status: 'incomplete',
				startedAt: 7
			})
			.run();
		expect(() =>
			db
				.insert(feedbackRuns)
				.values({
					quizId: quiz.id,
					accountId: account.id,
					blindRunId: completed.id,
					status: 'incomplete',
					startedAt: 8
				})
				.run()
		).toThrow();
		close();
	});

	it('allows one whole-answer reply and one reply per Slot, but never a duplicate', () => {
		const { db, close, account } = freshDatabase();
		const quiz = db.select().from(quizzes).get()!;
		const run = db
			.insert(blindRuns)
			.values({
				quizId: quiz.id,
				accountId: account.id,
				status: 'incomplete',
				startedAt: 1
			})
			.returning({ id: blindRuns.id })
			.get()!;

		const choice = questionRow(db, 3);
		const choiceOption = db
			.select()
			.from(quizOptions)
			.where(eq(quizOptions.questionId, choice.id))
			.all()[0];
		db.insert(blindReplyChoices)
			.values({
				runId: run.id,
				questionId: choice.id,
				slotId: null,
				optionId: choiceOption.id
			})
			.run();
		expect(() =>
			db
				.insert(blindReplyChoices)
				.values({
					runId: run.id,
					questionId: choice.id,
					slotId: null,
					optionId: choiceOption.id
				})
				.run()
		).toThrow();

		const slotted = questionRow(db, 2);
		const slots = db
			.select()
			.from(quizSlots)
			.where(eq(quizSlots.questionId, slotted.id))
			.orderBy(quizSlots.position)
			.all();
		for (const slot of slots) {
			const option = db
				.select()
				.from(quizOptions)
				.where(eq(quizOptions.slotId, slot.id))
				.all()[0];
			db.insert(blindReplyChoices)
				.values({
					runId: run.id,
					questionId: slotted.id,
					slotId: slot.id,
					optionId: option.id
				})
				.run();
		}
		expect(() =>
			db
				.insert(blindReplyChoices)
				.values({
					runId: run.id,
					questionId: slotted.id,
					slotId: slots[0].id,
					optionId: db
						.select()
						.from(quizOptions)
						.where(eq(quizOptions.slotId, slots[0].id))
						.all()[0].id
				})
				.run()
		).toThrow();
		close();
	});

	it('keeps a Feedback Run when a Blind retry replaces its baseline', () => {
		const { db, close, account } = freshDatabase();
		const quiz = db.select().from(quizzes).get()!;
		const blind = db
			.insert(blindRuns)
			.values({
				quizId: quiz.id,
				accountId: account.id,
				status: 'completed',
				startedAt: 1,
				completedAt: 2
			})
			.returning({ id: blindRuns.id })
			.get()!;
		const feedback = db
			.insert(feedbackRuns)
			.values({
				quizId: quiz.id,
				accountId: account.id,
				blindRunId: blind.id,
				status: 'incomplete',
				startedAt: 3
			})
			.returning({ id: feedbackRuns.id })
			.get()!;

		db.delete(blindRuns).where(eq(blindRuns.id, blind.id)).run();

		expect(db.select().from(feedbackRuns).where(eq(feedbackRuns.id, feedback.id)).get()).toEqual(
			expect.objectContaining({ blindRunId: null, status: 'incomplete' })
		);
		close();
	});

	it('cascades Feedback snapshots and replies when the run is deleted', () => {
		const { db, close, account } = freshDatabase();
		const quiz = db.select().from(quizzes).get()!;
		const blind = db
			.insert(blindRuns)
			.values({
				quizId: quiz.id,
				accountId: account.id,
				status: 'completed',
				startedAt: 1,
				completedAt: 2
			})
			.returning({ id: blindRuns.id })
			.get()!;
		const feedback = db
			.insert(feedbackRuns)
			.values({
				quizId: quiz.id,
				accountId: account.id,
				blindRunId: blind.id,
				status: 'incomplete',
				startedAt: 3
			})
			.returning({ id: feedbackRuns.id })
			.get()!;
		const question = questionRow(db, 3);
		const option = db
			.select()
			.from(quizOptions)
			.where(eq(quizOptions.questionId, question.id))
			.all()[0];

		db.insert(feedbackRunQuestions)
			.values({ runId: feedback.id, questionId: question.id })
			.run();
		db.insert(feedbackReplyChoices)
			.values({
				runId: feedback.id,
				questionId: question.id,
				slotId: null,
				optionId: option.id
			})
			.run();

		db.delete(feedbackRuns).where(eq(feedbackRuns.id, feedback.id)).run();

		expect(db.select().from(feedbackRunQuestions).all()).toEqual([]);
		expect(db.select().from(feedbackReplyChoices).all()).toEqual([]);
		close();
	});
});
