import { eq, inArray } from 'drizzle-orm';
import type {
	AdminQuizDetail,
	AdminQuizListResponse,
	AdminQuizQuestionSummary,
	AdminQuizSummary
} from '@susanin/shared';
import type { SusaninDatabase } from './db';
import { quizQuestions, quizSlots, quizzes } from './db/schema';

/** The columns shared by every Admin Quiz summary response. */
const quizSummaryColumns = {
	code: quizzes.code,
	name: quizzes.name,
	adminTouched: quizzes.adminTouched
};

/** Every installed Quiz for the admin home directory, in Quiz Code order. */
export function loadAdminQuizList(db: SusaninDatabase): AdminQuizListResponse {
	const rows = db
		.select(quizSummaryColumns)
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
		.select({ id: quizzes.id, ...quizSummaryColumns })
		.from(quizzes)
		.where(eq(quizzes.code, code))
		.get();
	if (!quiz) return null;
	const { id: quizId, ...summary } = quiz;

	const questionRows = db
		.select({ id: quizQuestions.id, number: quizQuestions.number, text: quizQuestions.text })
		.from(quizQuestions)
		.where(eq(quizQuestions.quizId, quizId))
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

	return { quiz: summary, questions };
}

export type SaveAdminQuizNameResult =
	| { status: 'ok'; quiz: AdminQuizSummary }
	| { status: 'not-found' };

/**
 * Saves a Quiz display name and sets `admin_touched` in one update. The flag is
 * set even for a no-op save; no Blind or Feedback reply is touched.
 */
export function saveAdminQuizName(
	db: SusaninDatabase,
	input: { code: string; name: string }
): SaveAdminQuizNameResult {
	const saved = db
		.update(quizzes)
		.set({ name: input.name, adminTouched: true })
		.where(eq(quizzes.code, input.code))
		.returning(quizSummaryColumns)
		.get();
	if (!saved) return { status: 'not-found' };

	return { status: 'ok', quiz: saved };
}
