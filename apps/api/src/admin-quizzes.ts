import { eq, inArray } from 'drizzle-orm';
import type {
	AdminQuizDetail,
	AdminQuizListResponse,
	AdminQuizQuestionSummary,
	AdminQuizSummary
} from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { quizQuestions, quizSlots, quizzes } from './db/schema';

/** Every installed Quiz for the admin home directory, in Quiz Code order. */
export function loadAdminQuizList(db: SusaninDatabase): AdminQuizListResponse {
	const rows = db
		.select({ code: quizzes.code, name: quizzes.name, adminTouched: quizzes.adminTouched })
		.from(quizzes)
		.orderBy(quizzes.code)
		.all();

	return { quizzes: rows };
}

/**
 * One Quiz with its Questions in number order. The list is read-only: each
 * Question carries its text and Slot positions, with an empty list meaning a
 * Slot-less Question.
 */
export function loadAdminQuizDetail(
	db: SusaninDatabase,
	code: string
): AdminQuizDetail | null {
	const quiz = db
		.select({
			id: quizzes.id,
			code: quizzes.code,
			name: quizzes.name,
			adminTouched: quizzes.adminTouched
		})
		.from(quizzes)
		.where(eq(quizzes.code, code))
		.get();
	if (!quiz) return null;

	const questionRows = db
		.select({ id: quizQuestions.id, number: quizQuestions.number, text: quizQuestions.text })
		.from(quizQuestions)
		.where(eq(quizQuestions.quizId, quiz.id))
		.orderBy(quizQuestions.number)
		.all();

	const slotsByQuestion = new Map<number, number[]>();
	if (questionRows.length > 0) {
		const slotRows = db
			.select({ questionId: quizSlots.questionId, position: quizSlots.position })
			.from(quizSlots)
			.where(
				inArray(
					quizSlots.questionId,
					questionRows.map((question) => question.id)
				)
			)
			.orderBy(quizSlots.questionId, quizSlots.position)
			.all();

		for (const row of slotRows) {
			const positions = slotsByQuestion.get(row.questionId);
			if (positions) positions.push(row.position);
			else slotsByQuestion.set(row.questionId, [row.position]);
		}
	}

	const questions: AdminQuizQuestionSummary[] = questionRows.map((question) => ({
		number: question.number,
		text: question.text,
		slots: slotsByQuestion.get(question.id) ?? []
	}));

	return {
		quiz: { code: quiz.code, name: quiz.name, adminTouched: quiz.adminTouched },
		questions
	};
}

export type SaveAdminQuizNameResult =
	| { status: 'ok'; quiz: AdminQuizSummary }
	| { status: 'not-found' };

/**
 * Saves a Quiz display name and sets `admin_touched` in the same transaction.
 * The flag is set even for a no-op save; no Blind or Feedback reply is touched.
 */
export function saveAdminQuizName(
	db: SusaninDatabase,
	input: { code: string; name: string }
): SaveAdminQuizNameResult {
	return db.transaction((tx) => {
		const existing = tx
			.select({ id: quizzes.id })
			.from(quizzes)
			.where(eq(quizzes.code, input.code))
			.get();
		if (!existing) return { status: 'not-found' as const };

		tx.update(quizzes)
			.set({ name: input.name, adminTouched: true })
			.where(eq(quizzes.id, existing.id))
			.run();

		return {
			status: 'ok' as const,
			quiz: { code: input.code, name: input.name, adminTouched: true }
		};
	});
}
