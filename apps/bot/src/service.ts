import { isOnboardingStage, type OnboardingStage } from '@susanin/shared';

export type BotStartResult = {
	stage: OnboardingStage;
};

export type InviteResult = 'joined' | 'already-member' | 'invalid' | 'rate-limited';

export class SusaninServiceError extends Error {
	readonly status: number;

	constructor(message: string, status: number) {
		super(message);
		this.name = 'SusaninServiceError';
		this.status = status;
	}
}

/** The bot's client for the Susanin API. All account state lives there. */
export class SusaninService {
	readonly #baseUrl: string;
	readonly #secret: string;

	constructor(baseUrl: string, secret: string) {
		this.#baseUrl = baseUrl.replace(/\/+$/, '');
		this.#secret = secret;
	}

	async start(input: { telegramId: number; firstName: string }): Promise<BotStartResult> {
		const body = await this.#post<{ stage: unknown }>('/api/bot/start', input);
		if (!isOnboardingStage(body.stage)) {
			throw new SusaninServiceError(`Unknown onboarding stage: ${body.stage}`, 500);
		}

		return { stage: body.stage };
	}

	async invite(input: {
		telegramId: number;
		firstName: string;
		code: string;
	}): Promise<InviteResult> {
		const response = await this.#request('/api/bot/invite', input);
		const body = (await response.json().catch(() => null)) as { status?: string } | null;

		switch (body?.status) {
			case 'joined':
			case 'already-member':
			case 'invalid':
			case 'rate-limited':
				return body.status;
			default:
				throw new SusaninServiceError(
					`Invite exchange failed with HTTP ${response.status}.`,
					response.status
				);
		}
	}

	async #post<T>(path: string, body: unknown): Promise<T> {
		const response = await this.#request(path, body);
		if (!response.ok) {
			throw new SusaninServiceError(
				`Susanin API ${path} failed with HTTP ${response.status}.`,
				response.status
			);
		}
		return (await response.json()) as T;
	}

	async #request(path: string, body: unknown): Promise<Response> {
		return fetch(`${this.#baseUrl}${path}`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-bot-secret': this.#secret
			},
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(10_000)
		});
	}
}
