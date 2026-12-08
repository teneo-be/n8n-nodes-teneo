import { UserError } from 'n8n-workflow';

export const DEFAULT_CONSOLE_URL = 'https://console.teneo.be';

export const EVENT_TYPES = [
	'message.delivered',
	'message.bounced',
	'message.expired',
	'message.complained',
	'message.dropped',
	'message.opened',
	'message.clicked',
] as const;

export const TEST_EVENT = 'webhook.test';

export interface TeneoEvent {
	id: string;
	type: string;
	timestamp: string;
	data: unknown;
}

export interface Envelope {
	id: string;
	version?: string;
	account?: string;
	sent_at?: string;
	events: TeneoEvent[];
}

/** Base URL of the v4 API from the console address in the credential. https only, host name only. */
export function apiBase(consoleUrl: string | undefined): string {
	const raw = (consoleUrl ?? '').trim().replace(/\/+$/, '') || DEFAULT_CONSOLE_URL;
	if (!/^https:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:\d{1,5})?$/.test(raw)) {
		throw new UserError(`'${raw}' is not a valid console address. Use https and the host name only, for example ${DEFAULT_CONSOLE_URL}`);
	}
	return `${raw}/api/v4`;
}

export function parseAccounts(input: string | undefined): string[] {
	return (input ?? '')
		.split(/[,\s]+/)
		.map((a) => a.trim())
		.filter((a) => a !== '');
}

export function buildCreateBody(url: string, events: string[], accounts: string[], description: string) {
	const body: Record<string, unknown> = { url, events, description };
	if (accounts.length > 0) body.accounts = accounts;
	return body;
}

/** Reads {"error":{"code","message","fields"}} from an API answer and returns one readable sentence. */
export function apiErrorMessage(body: unknown, fallback: string): string {
	if (typeof body === 'string') {
		try {
			body = JSON.parse(body);
		} catch {
			return fallback;
		}
	}
	const error = (body as { error?: { message?: unknown; fields?: unknown } } | null)?.error;
	if (!error || typeof error !== 'object') return fallback;
	const parts: string[] = [];
	if (typeof error.message === 'string') parts.push(error.message);
	if (error.fields && typeof error.fields === 'object') {
		for (const [field, message] of Object.entries(error.fields as Record<string, unknown>)) {
			parts.push(`${field}: ${Array.isArray(message) ? message.join(' ') : String(message)}`);
		}
	}
	return parts.length > 0 ? parts.join(' ') : fallback;
}

export function parseEnvelope(rawBody: Buffer | string): Envelope | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8'));
	} catch {
		return null;
	}
	if (typeof parsed !== 'object' || parsed === null) return null;
	const env = parsed as Record<string, unknown>;
	if (typeof env.id !== 'string' || !Array.isArray(env.events)) return null;
	return env as unknown as Envelope;
}

/** One item per wanted event. `webhook.test` always passes so "Send test event" in the console shows up. */
export function eventsToItems(envelope: Envelope, wanted: string[]): Array<Record<string, unknown>> {
	return envelope.events
		.filter((e) => e && typeof e === 'object' && (e.type === TEST_EVENT || wanted.includes(e.type)))
		.map((e) => ({
			id: e.id,
			type: e.type,
			timestamp: e.timestamp,
			data: e.data,
			batch: { id: envelope.id, version: envelope.version, account: envelope.account, sent_at: envelope.sent_at },
		}));
}
