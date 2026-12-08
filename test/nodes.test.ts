import { describe, expect, it, vi } from 'vitest';
import { TeneoRelayApi } from '../credentials/TeneoRelayApi.credentials';
import { sign } from '../nodes/Teneo/lib/signature';
import { Teneo } from '../nodes/Teneo/Teneo.node';
import { TeneoTrigger } from '../nodes/Teneo/TeneoTrigger.node';

const keyBytes = Buffer.from('0123456789abcdef0123456789abcdef');
const secret = `whsec_${keyBytes.toString('base64')}`;
const body = JSON.stringify({
	id: 'bat_1',
	version: '2026-11-01',
	account: 'ACME',
	sent_at: 'x',
	events: [
		{ id: 'evt_1', type: 'message.bounced', timestamp: 't', data: {} },
		{ id: 'evt_2', type: 'message.delivered', timestamp: 't', data: {} },
	],
});

function triggerContext(opts: { headers: Record<string, string>; rawBody?: Buffer | string; setup?: 'automatic' | 'manual'; stored?: Record<string, unknown> }) {
	const res = { statusCode: 0, payload: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(p: unknown) { this.payload = p; return this; } };
	const ctx = {
		getResponseObject: () => res,
		getHeaderData: () => opts.headers,
		getRequestObject: () => ({ rawBody: opts.rawBody }),
		getNodeParameter: (name: string, fallback?: unknown) =>
			name === 'webhookSetup' ? (opts.setup ?? 'manual') : name === 'events' ? ['message.bounced'] : fallback,
		getWorkflowStaticData: () => ({ endpoints: opts.stored ?? {} }),
		getCredentials: async () => ({ signingSecret: secret }),
		helpers: { returnJsonArray: (a: unknown[]) => a.map((json) => ({ json })) },
	};
	return { ctx, res };
}

function signedHeaders(raw: string, ts = String(Math.floor(Date.now() / 1000))) {
	return { 'webhook-id': 'bat_1', 'webhook-timestamp': ts, 'webhook-signature': sign(keyBytes, 'bat_1', ts, raw) };
}

describe('TeneoTrigger.webhook', () => {
	const run = (ctx: unknown) => new TeneoTrigger().webhook.call(ctx as never);

	it('emits one item per wanted event for a valid signature', async () => {
		const { ctx } = triggerContext({ headers: signedHeaders(body), rawBody: Buffer.from(body) });
		const result = await run(ctx);
		const items = (result.workflowData?.[0] ?? []) as Array<{ json: { id: string } }>;
		expect(items.map((i) => i.json.id)).toEqual(['evt_1']);
	});

	it('answers 401 for a wrong signature, a stale timestamp and missing headers', async () => {
		const wrong = triggerContext({ headers: { ...signedHeaders(body), 'webhook-signature': 'v1,' + Buffer.alloc(32).toString('base64') }, rawBody: Buffer.from(body) });
		expect((await run(wrong.ctx)).noWebhookResponse).toBe(true);
		expect(wrong.res.statusCode).toBe(401);

		const stale = triggerContext({ headers: signedHeaders(body, String(Math.floor(Date.now() / 1000) - 400)), rawBody: Buffer.from(body) });
		await run(stale.ctx);
		expect(stale.res.statusCode).toBe(401);

		const none = triggerContext({ headers: {}, rawBody: Buffer.from(body) });
		await run(none.ctx);
		expect(none.res.statusCode).toBe(401);
	});

	it('answers 401 when the raw body is not available, never falling back to parsed JSON', async () => {
		const { ctx, res } = triggerContext({ headers: signedHeaders(body), rawBody: undefined });
		const result = await run(ctx);
		expect(result.workflowData).toBeUndefined();
		expect(res.statusCode).toBe(401);
	});

	it('uses the secrets stored by the automatic setup, one per URL', async () => {
		const { ctx } = triggerContext({
			headers: signedHeaders(body),
			rawBody: Buffer.from(body),
			setup: 'automatic',
			stored: { 'https://n8n/webhook-test/x': { id: 'we_1', secret: 'whsec_AAAA' }, 'https://n8n/webhook/x': { id: 'we_2', secret } },
		});
		expect((await run(ctx)).workflowData).toBeDefined();
	});

	it('answers 401 in automatic mode when nothing is stored', async () => {
		const { ctx, res } = triggerContext({ headers: signedHeaders(body), rawBody: Buffer.from(body), setup: 'automatic' });
		await run(ctx);
		expect(res.statusCode).toBe(401);
	});

	it('answers 400 for a signed body that is not an event batch', async () => {
		const raw = '{"hello":1}';
		const { ctx, res } = triggerContext({ headers: signedHeaders(raw), rawBody: Buffer.from(raw) });
		await run(ctx);
		expect(res.statusCode).toBe(400);
	});
});

function executeContext(answer: unknown, params: Record<string, unknown>, extra: Record<string, unknown> = {}, continueOnFail = false) {
	const request = vi.fn(async () => answer);
	const ctx = {
		getInputData: () => [{ json: {} }],
		getCredentials: async () => ({ login: 'mailclass-orders@tlsrelay.teneo.be', password: 'secret-pw', mailclass: '', host: '' }),
		getNodeParameter: (name: string, _i: number, fallback?: unknown) => (name === 'additionalFields' ? extra : (params[name] ?? fallback)),
		getNode: () => ({ name: 'Teneo' }),
		continueOnFail: () => continueOnFail,
		helpers: { httpRequestWithAuthentication: request, assertBinaryData: () => ({ fileName: 'a.txt', mimeType: 'text/plain' }), getBinaryDataBuffer: async () => Buffer.from('hi') },
	};
	return { ctx, request };
}

describe('Teneo.execute', () => {
	const params = { fromEmail: 'orders@yourdomain.be', to: 'jan@example.be', subject: 'Hi', html: '', text: 'Hello' };
	const run = (ctx: unknown) => new Teneo().execute.call(ctx as never);

	it('sends login, password and mailclass in the body and parses a text/html answer', async () => {
		const { ctx, request } = executeContext({ statusCode: 200, body: '{"success":1,"message_id":"<a@b>","result_reason":"success_immediate"}' }, params, { attachments: 'data' });
		const out = await run(ctx);
		expect(out[0][0].json).toEqual({ success: true, messageId: '<a@b>', duplicate: false, resultReason: 'success_immediate' });
		const [credentialName, options] = request.mock.calls[0] as unknown as [string, { body: { message: Record<string, unknown> }; url: string }];
		expect(credentialName).toBe('teneoRelayApi');
		const sent = options.body;
		expect(sent.message.mailclass).toBe('orders');
		expect((sent.message.attachments as unknown[])[0]).toMatchObject({ filename: 'a.txt', content_base64: Buffer.from('hi').toString('base64'), content_disposition: 'attachment' });
		expect(options.url).toBe('https://tlsrelay.teneo.be/api/v1/send.json');
	});

	it('turns an API refusal inside HTTP 200 into a readable node error without the password', async () => {
		const { ctx } = executeContext({ statusCode: 200, body: '{"success":0,"error":"incorrect username/password","result_reason":"request_error"}' }, params);
		const err = await run(ctx).catch((e: Error) => e);
		expect(err).toBeInstanceOf(Error);
		expect(JSON.stringify(err)).not.toContain('secret-pw');
		expect((err as Error).message).toContain('incorrect username/password');
	});

	it('survives an HTML error page', async () => {
		const { ctx } = executeContext({ statusCode: 502, body: '<html><body>Bad Gateway</body></html>' }, params);
		const err = (await run(ctx).catch((e: Error) => e)) as Error;
		expect(err.message).toContain('HTTP 502');
		expect(err.message).toContain('Bad Gateway');
	});

	it('never leaks the password when the network call fails', async () => {
		const { ctx, request } = executeContext(null, params);
		request.mockRejectedValueOnce(Object.assign(new Error('boom {"password":"secret-pw"}'), { code: 'ETIMEDOUT' }));
		const err = (await run(ctx).catch((e: Error) => e)) as Error;
		expect(err.message).toMatch(/timed out|Could not reach Teneo/);
		expect(JSON.stringify(err)).not.toContain('secret-pw');
	});

	it('does not call the API when the message is invalid', async () => {
		const { ctx, request } = executeContext({ statusCode: 200, body: '{}' }, { ...params, to: 'broken' });
		await expect(run(ctx)).rejects.toThrow('not a valid email address');
		expect(request).not.toHaveBeenCalled();
	});

	it('continues on fail with the message in the output', async () => {
		const { ctx } = executeContext({ statusCode: 200, body: '{"success":0,"error":"nope"}' }, params, {}, true);
		const out = await run(ctx);
		expect((out[0][0].json as { error: string }).error).toContain('nope');
	});
});

describe('TeneoRelayApi credential', () => {
	it('adds the login and password to the body of every request, not to a header', () => {
		const cred = new TeneoRelayApi();
		expect(cred.authenticate).toEqual({
			type: 'generic',
			properties: { body: { username: '={{$credentials.login}}', password: '={{$credentials.password}}' } },
		});
		expect(JSON.stringify(cred.test.request.body)).not.toContain('password');
		expect(cred.test.rules?.[0]).toMatchObject({ properties: { key: 'result_reason', value: 'request_error' } });
	});
});

describe('TeneoTrigger automatic setup', () => {
	const URL_PROD = 'https://n8n.example.com/webhook/abc/webhook';
	const URL_TEST = 'https://n8n.example.com/webhook-test/abc/webhook';

	function hookContext(staticData: Record<string, unknown>, answers: Array<{ statusCode: number; body: unknown }>, url = URL_PROD) {
		const calls: Array<{ name: string; options: Record<string, unknown> }> = [];
		const ctx = {
			getNodeParameter: (name: string, fallback?: unknown) => {
				if (name === 'webhookSetup') return 'automatic';
				if (name === 'events') return ['message.bounced', 'message.complained'];
				if (name === 'options') return { accounts: 'shop, orders' };
				return fallback;
			},
			getNodeWebhookUrl: () => url,
			getWorkflowStaticData: () => staticData,
			getCredentials: async () => ({ apiKey: 'tk_live_x', consoleUrl: 'https://console.teneo.be/' }),
			getNode: () => ({ name: 'Teneo Trigger' }),
			getWorkflow: () => ({ name: 'Bounce alerts' }),
			helpers: {
				httpRequestWithAuthentication: async (name: string, options: Record<string, unknown>) => {
					calls.push({ name, options });
					const answer = answers.shift();
					if (!answer) throw new Error('unexpected request');
					return answer;
				},
			},
		};
		return { ctx, calls };
	}
	const hooks = new TeneoTrigger().webhookMethods.default;

	it('creates the endpoint and keeps id and secret per URL', async () => {
		const data: Record<string, unknown> = {};
		const { ctx, calls } = hookContext(data, [{ statusCode: 201, body: { id: 'we_1', secret: 'whsec_AAAA' } }]);
		expect(await hooks.checkExists.call(ctx as never)).toBe(false);
		expect(await hooks.create.call(ctx as never)).toBe(true);
		expect(calls[0].name).toBe('teneoApi');
		expect(calls[0].options).toMatchObject({
			method: 'POST',
			url: 'https://console.teneo.be/api/v4/webhooks',
			body: { url: URL_PROD, events: ['message.bounced', 'message.complained'], accounts: ['shop', 'orders'], description: 'n8n: Bounce alerts' },
		});
		expect((calls[0].options.headers as Record<string, string>)['Idempotency-Key']).toBeTruthy();
		expect(data.endpoints).toEqual({ [URL_PROD]: { id: 'we_1', secret: 'whsec_AAAA' } });
	});

	it('keeps the test URL and the production URL apart', async () => {
		const data: Record<string, unknown> = { endpoints: { [URL_PROD]: { id: 'we_1', secret: 's1' } } };
		const { ctx } = hookContext(data, [{ statusCode: 201, body: { id: 'we_2', secret: 's2' } }, { statusCode: 204, body: '' }], URL_TEST);
		expect(await hooks.checkExists.call(ctx as never)).toBe(false);
		await hooks.create.call(ctx as never);
		await hooks.delete.call(ctx as never);
		expect(data.endpoints).toEqual({ [URL_PROD]: { id: 'we_1', secret: 's1' } });
	});

	it('checkExists forgets an endpoint that was deleted in the console (404)', async () => {
		const data: Record<string, unknown> = { endpoints: { [URL_PROD]: { id: 'we_1', secret: 's1' } } };
		const { ctx } = hookContext(data, [{ statusCode: 404, body: {} }]);
		expect(await hooks.checkExists.call(ctx as never)).toBe(false);
		expect(data.endpoints).toEqual({});
	});

	it('checkExists is true while the endpoint exists', async () => {
		const data = { endpoints: { [URL_PROD]: { id: 'we_1', secret: 's1' } } };
		const { ctx, calls } = hookContext(data, [{ statusCode: 200, body: { id: 'we_1' } }]);
		expect(await hooks.checkExists.call(ctx as never)).toBe(true);
		expect(calls[0].options).toMatchObject({ method: 'GET', url: 'https://console.teneo.be/api/v4/webhooks/we_1' });
	});

	it('delete removes the endpoint and tolerates a 404', async () => {
		const data: Record<string, unknown> = { endpoints: { [URL_PROD]: { id: 'we_1', secret: 's1' } } };
		const { ctx, calls } = hookContext(data, [{ statusCode: 404, body: {} }]);
		expect(await hooks.delete.call(ctx as never)).toBe(true);
		expect(calls[0].options).toMatchObject({ method: 'DELETE' });
		expect(data.endpoints).toEqual({});
	});

	it('explains a refused key, a missing permission and the limit of 5', async () => {
		for (const [status, text] of [[401, 'not accepted'], [403, "'webhooks' permission"], [409, 'at most 5']] as const) {
			const { ctx } = hookContext({}, [{ statusCode: status, body: { error: { code: 'x', message: 'Teneo says no.' } } }]);
			const err = (await hooks.create.call(ctx as never).catch((e: Error) => e)) as Error & { description?: string };
			expect(err.message).toContain('Teneo says no.');
			expect(err.description).toContain(text);
		}
	});

	it('does not store anything when the answer has no secret', async () => {
		const data: Record<string, unknown> = {};
		const { ctx } = hookContext(data, [{ statusCode: 201, body: { id: 'we_1' } }]);
		await expect(hooks.create.call(ctx as never)).rejects.toThrow();
		expect(data.endpoints ?? {}).toEqual({});
	});
});
