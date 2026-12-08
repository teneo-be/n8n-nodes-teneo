import { createHmac, timingSafeEqual } from 'node:crypto';

/** Teneo webhooks follow the Standard Webhooks scheme. The timestamp may be at most 5 minutes from our clock. */
export const TOLERANCE_SECONDS = 300;

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export interface VerifyInput {
	/** webhook-id header */
	id: string | undefined;
	/** webhook-timestamp header, Unix seconds */
	timestamp: string | undefined;
	/** webhook-signature header: one or more space separated "v1,<base64>" values */
	signature: string | undefined;
	/** The body exactly as received */
	rawBody: Buffer | string | undefined;
	/** One or more whsec_ secrets. Any one matching is enough. */
	secrets: string[];
	/** Current time in milliseconds (injectable for tests) */
	now?: number;
	toleranceSeconds?: number;
}

/** The key is the base64 decoded part after "whsec_". Returns null when the secret is unusable. */
export function decodeSecret(secret: string): Buffer | null {
	const trimmed = secret.trim();
	const encoded = trimmed.startsWith('whsec_') ? trimmed.slice('whsec_'.length) : trimmed;
	if (encoded === '' || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded)) return null;
	const key = Buffer.from(encoded, 'base64');
	return key.length > 0 ? key : null;
}

export function sign(key: Buffer, id: string, timestamp: string, rawBody: Buffer | string): string {
	const hmac = createHmac('sha256', key);
	hmac.update(`${id}.${timestamp}.`);
	hmac.update(rawBody);
	return `v1,${hmac.digest('base64')}`;
}

export function verifySignature(input: VerifyInput): VerifyResult {
	const { id, timestamp, signature, rawBody, secrets } = input;
	if (!id || !timestamp || !signature) {
		return { ok: false, reason: 'Missing webhook-id, webhook-timestamp or webhook-signature header' };
	}
	if (rawBody === undefined) {
		return { ok: false, reason: 'The raw request body is not available' };
	}
	if (!/^\d{1,15}$/.test(timestamp)) {
		return { ok: false, reason: 'Invalid webhook-timestamp header' };
	}
	const nowSeconds = (input.now ?? Date.now()) / 1000;
	const tolerance = input.toleranceSeconds ?? TOLERANCE_SECONDS;
	if (Math.abs(nowSeconds - Number(timestamp)) > tolerance) {
		return { ok: false, reason: 'The webhook-timestamp is outside the allowed 5 minutes' };
	}

	const keys = secrets.map(decodeSecret).filter((k): k is Buffer => k !== null);
	if (keys.length === 0) {
		return { ok: false, reason: 'No usable signing secret is configured' };
	}

	const received = signature
		.split(/\s+/)
		.filter((part) => part.startsWith('v1,'))
		.map((part) => Buffer.from(part.slice(3), 'base64'))
		.filter((buf) => buf.length === 32);

	let matched = false;
	for (const key of keys) {
		const expected = Buffer.from(sign(key, id, timestamp, rawBody).slice(3), 'base64');
		for (const candidate of received) {
			// Compare every pair so the time taken does not depend on which one matched.
			if (timingSafeEqual(candidate, expected)) matched = true;
		}
	}
	return matched ? { ok: true } : { ok: false, reason: 'Invalid webhook signature' };
}
