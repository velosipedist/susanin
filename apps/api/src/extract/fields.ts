/** The model's answer was not usable; nothing may be written for it. */
export class ExtractionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ExtractionError';
	}
}
