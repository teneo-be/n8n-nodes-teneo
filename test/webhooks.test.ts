import { describe, expect, it } from 'vitest';
import { apiBase, apiErrorMessage, buildCreateBody, eventsToItems, parseAccounts, parseEnvelope } from '../nodes/Teneo/lib/webhooks';

const envelope = {
	id: 'bat_1',
	version: '2026-11-01',
	account: 'ACME',
	sent_at: '2026-12-02T16:20:00Z',
	events: [
		{ id: 'evt_1', type: 'message.delivered', timestamp: '2026-12-02T16:19:41Z', data: { message: { to: 'a@b.be' } } },
		{ id: 'evt_2', type: 'message.bounced', timestamp: '2026-12-02T16:19:42Z', data: {} },
		{ id: 'evt_3', type: 'webhook.test', timestamp: '2026-12-02T16:19:43Z', data: { endpoint_id: 'we_1' } },
	],
};

describe('events', () => {
	it('emits one item per wanted event, plus test events, with batch info', () => {
		const items = eventsToItems(envelope, ['message.delivered']);
		expect(items.map((i) => i.id)).toEqual(['evt_1', 'evt_3']);
		expect(items[0]).toEqual({
			id: 'evt_1',
			type: 'message.delivered',
			timestamp: '2026-12-02T16:19:41Z',
			data: { message: { to: 'a@b.be' } },
			batch: { id: 'bat_1', version: '2026-11-01', account: 'ACME', sent_at: '2026-12-02T16:20:00Z' },
		});
	});
	it('emits nothing for unwanted types except test events', () => {
		expect(eventsToItems(envelope, ['message.opened']).map((i) => i.type)).toEqual(['webhook.test']);
	});
	it('parses an envelope and refuses garbage', () => {
		expect(parseEnvelope(JSON.stringify(envelope))?.events.length).toBe(3);
		expect(parseEnvelope(Buffer.from(JSON.stringify(envelope)))?.id).toBe('bat_1');
		expect(parseEnvelope('not json')).toBeNull();
		expect(parseEnvelope('{"id":"x"}')).toBeNull();
		expect(parseEnvelope('[]')).toBeNull();
		expect(parseEnvelope('null')).toBeNull();
	});
});

describe('API helpers', () => {
	it('builds the create body, leaving accounts out when empty', () => {
		expect(buildCreateBody('https://n8n.x/webhook/1', ['message.bounced'], [], 'n8n: flow')).toEqual({
			url: 'https://n8n.x/webhook/1',
			events: ['message.bounced'],
			description: 'n8n: flow',
		});
		expect(buildCreateBody('https://n8n.x/w', ['message.bounced'], ['shop'], 'd')).toMatchObject({ accounts: ['shop'] });
	});
	it('parses account lists', () => {
		expect(parseAccounts(' shop, orders  news ')).toEqual(['shop', 'orders', 'news']);
		expect(parseAccounts(undefined)).toEqual([]);
	});
	it('builds the API base from the console address, https only', () => {
		expect(apiBase(undefined)).toBe('https://console.teneo.be/api/v4');
		expect(apiBase('https://staging.teneo.be/')).toBe('https://staging.teneo.be/api/v4');
		expect(() => apiBase('http://console.teneo.be')).toThrow('not a valid console address');
		expect(() => apiBase('https://x.be/path')).toThrow();
	});
	it('reads API error bodies', () => {
		expect(apiErrorMessage({ error: { code: 'limit_reached', message: 'You can have up to 5 endpoints per account.' } }, 'x')).toBe(
			'You can have up to 5 endpoints per account.',
		);
		expect(apiErrorMessage('{"error":{"message":"Bad","fields":{"url":"Use an https address with a host name"}}}', 'x')).toBe(
			'Bad url: Use an https address with a host name',
		);
		expect(apiErrorMessage('<html>', 'fallback')).toBe('fallback');
		expect(apiErrorMessage({}, 'fallback')).toBe('fallback');
		expect(apiErrorMessage(null, 'fallback')).toBe('fallback');
	});
});
