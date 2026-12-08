import { describe, expect, it } from 'vitest';
import { decodeSecret, sign, verifySignature } from '../nodes/Teneo/lib/signature';

const keyBytes = Buffer.from('0123456789abcdef0123456789abcdef');
const secret = `whsec_${keyBytes.toString('base64')}`;
const otherSecret = `whsec_${Buffer.from('ffffffffffffffffffffffffffffffff').toString('base64')}`;
const body = '{"id":"bat_1","version":"2026-11-01","account":"ACME","sent_at":"2026-12-02T16:20:00Z","events":[]}';
const id = 'bat_01JDK8Z7Q4M9A1B2C3D4E5F6G7';
const now = 1_800_000_000_000;
const ts = String(now / 1000);

const good = (key = keyBytes, t = ts, b = body) => sign(key, id, t, b);

describe('verifySignature', () => {
	it('accepts a valid signature', () => {
		expect(verifySignature({ id, timestamp: ts, signature: good(), rawBody: body, secrets: [secret], now })).toEqual({ ok: true });
	});

	it('accepts a Buffer body identical to the string', () => {
		expect(verifySignature({ id, timestamp: ts, signature: good(), rawBody: Buffer.from(body), secrets: [secret], now }).ok).toBe(true);
	});

	it('rejects a wrong signature', () => {
		const bad = sign(Buffer.from('ffffffffffffffffffffffffffffffff'), id, ts, body);
		const r = verifySignature({ id, timestamp: ts, signature: bad, rawBody: body, secrets: [secret], now });
		expect(r).toEqual({ ok: false, reason: 'Invalid webhook signature' });
	});

	it('rejects a body that was changed by one byte', () => {
		const r = verifySignature({ id, timestamp: ts, signature: good(), rawBody: `${body} `, secrets: [secret], now });
		expect(r.ok).toBe(false);
	});

	it('rejects a re-serialised body (signature is over the raw bytes)', () => {
		const pretty = JSON.stringify(JSON.parse(body), null, 2);
		expect(verifySignature({ id, timestamp: ts, signature: good(), rawBody: pretty, secrets: [secret], now }).ok).toBe(false);
	});

	it('rejects a different webhook-id', () => {
		expect(verifySignature({ id: 'bat_other', timestamp: ts, signature: good(), rawBody: body, secrets: [secret], now }).ok).toBe(false);
	});

	it('rejects a stale timestamp (more than 5 minutes old)', () => {
		const old = String(now / 1000 - 301);
		const r = verifySignature({ id, timestamp: old, signature: good(keyBytes, old), rawBody: body, secrets: [secret], now });
		expect(r.ok).toBe(false);
		expect((r as { reason: string }).reason).toContain('5 minutes');
	});

	it('rejects a timestamp too far in the future', () => {
		const future = String(now / 1000 + 301);
		expect(verifySignature({ id, timestamp: future, signature: good(keyBytes, future), rawBody: body, secrets: [secret], now }).ok).toBe(false);
	});

	it('accepts a timestamp just inside the window', () => {
		const edge = String(now / 1000 - 299);
		expect(verifySignature({ id, timestamp: edge, signature: good(keyBytes, edge), rawBody: body, secrets: [secret], now }).ok).toBe(true);
	});

	it('accepts when one of two signatures matches (secret rotation)', () => {
		const oldKey = Buffer.from('ffffffffffffffffffffffffffffffff');
		const header = `${sign(oldKey, id, ts, body)} ${good()}`;
		expect(verifySignature({ id, timestamp: ts, signature: header, rawBody: body, secrets: [secret], now }).ok).toBe(true);
		const reversed = `${good()} ${sign(oldKey, id, ts, body)}`;
		expect(verifySignature({ id, timestamp: ts, signature: reversed, rawBody: body, secrets: [secret], now }).ok).toBe(true);
	});

	it('accepts when either of two stored secrets matches', () => {
		expect(verifySignature({ id, timestamp: ts, signature: good(), rawBody: body, secrets: [otherSecret, secret], now }).ok).toBe(true);
	});

	it('rejects when no stored secret matches any signature', () => {
		const header = `${sign(Buffer.from('ffffffffffffffffffffffffffffffff'), id, ts, body)} v1,AAAA`;
		expect(verifySignature({ id, timestamp: ts, signature: header, rawBody: body, secrets: [secret], now }).ok).toBe(false);
	});

	it('ignores unknown versions and garbage', () => {
		expect(verifySignature({ id, timestamp: ts, signature: 'v2,abc', rawBody: body, secrets: [secret], now }).ok).toBe(false);
		expect(verifySignature({ id, timestamp: ts, signature: 'garbage', rawBody: body, secrets: [secret], now }).ok).toBe(false);
		expect(verifySignature({ id, timestamp: ts, signature: `v2,abc ${good()}`, rawBody: body, secrets: [secret], now }).ok).toBe(true);
	});

	it('rejects missing headers, missing body and unusable secrets', () => {
		expect(verifySignature({ id: undefined, timestamp: ts, signature: good(), rawBody: body, secrets: [secret], now }).ok).toBe(false);
		expect(verifySignature({ id, timestamp: undefined, signature: good(), rawBody: body, secrets: [secret], now }).ok).toBe(false);
		expect(verifySignature({ id, timestamp: ts, signature: undefined, rawBody: body, secrets: [secret], now }).ok).toBe(false);
		expect(verifySignature({ id, timestamp: ts, signature: good(), rawBody: undefined, secrets: [secret], now }).ok).toBe(false);
		expect(verifySignature({ id, timestamp: ts, signature: good(), rawBody: body, secrets: [], now }).ok).toBe(false);
		expect(verifySignature({ id, timestamp: ts, signature: good(), rawBody: body, secrets: ['whsec_!!!'], now }).ok).toBe(false);
	});

	it('rejects a non-numeric timestamp', () => {
		expect(verifySignature({ id, timestamp: 'abc', signature: good(), rawBody: body, secrets: [secret], now }).ok).toBe(false);
	});

	it('matches the Standard Webhooks reference vector', () => {
		// Reference values computed independently with openssl: key = base64 decode of the part after whsec_.
		const key = Buffer.from('MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 'base64');
		const msg = '{"test": 2432232314}';
		const sig = sign(key, 'msg_p5jXN8AQM9LWM0D4loKWxJek', '1614265330', msg);
		expect(sig).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
		expect(
			verifySignature({
				id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
				timestamp: '1614265330',
				signature: sig,
				rawBody: msg,
				secrets: ['whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'],
				now: 1614265330_000,
			}).ok,
		).toBe(true);
	});
});

describe('decodeSecret', () => {
	it('decodes the part after whsec_', () => {
		expect(decodeSecret(secret)?.equals(keyBytes)).toBe(true);
		expect(decodeSecret(`  ${secret}\n`)?.equals(keyBytes)).toBe(true);
	});
	it('refuses empty and invalid secrets', () => {
		expect(decodeSecret('whsec_')).toBeNull();
		expect(decodeSecret('')).toBeNull();
		expect(decodeSecret('whsec_not base64!')).toBeNull();
	});
});
