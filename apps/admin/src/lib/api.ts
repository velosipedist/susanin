/** Fetches an API path over the session cookie; null means the request could not be made at all. */
export async function request(path: string, init: RequestInit = {}): Promise<Response | null> {
	try {
		return await fetch(path, { credentials: 'same-origin', ...init });
	} catch {
		return null;
	}
}

/** Sends JSON with the given HTTP method; null means the request could not be made at all. */
async function sendJson(
	path: string,
	method: 'POST' | 'PUT',
	body: unknown
): Promise<Response | null> {
	return request(path, {
		method,
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

/** PUTs JSON to an API path; null means the request could not be made at all. */
export function putApi(path: string, body: unknown): Promise<Response | null> {
	return sendJson(path, 'PUT', body);
}

/** POSTs JSON to an API path; null means the request could not be made at all. */
export function postApi(path: string, body: unknown): Promise<Response | null> {
	return sendJson(path, 'POST', body);
}

/** Parses a route id; anything that is not a positive whole number is invalid. */
export function parseRouteId(value: string): number | undefined {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}
