/** The message of an unknown thrown value, for logging without losing the cause. */
export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
