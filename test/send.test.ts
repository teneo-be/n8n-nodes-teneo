import { describe, expect, it } from 'vitest';
import {
	buildMessage,
	mailclassFromLogin,
	metadataToHeader,
	parseRecipients,
	parseSendResponse,
	relayUrl,
} from '../nodes/Teneo/lib/send';

const base = {
	mailclass: 'orders',
	fromEmail: 'orders@yourdomain.be',
	to: [{ email: 'jan@example.be' }],
	subject: 'Your order has shipped',
	text: 'Hello',
};

describe('parseRecipients', () => {
	it('parses plain addresses, names and mixed lists', () => {
		expect(parseRecipients('jan@example.be')).toEqual([{ email: 'jan@example.be' }]);
		expect(parseRecipients('Jan Peeters <jan@example.be>, an@example.be;\nbo@example.be')).toEqual([
			{ email: 'jan@example.be', name: 'Jan Peeters' },
			{ email: 'an@example.be' },
			{ email: 'bo@example.be' },
		]);
	});
	it('keeps a comma inside a quoted name', () => {
		expect(parseRecipients('"Peeters, Jan" <jan@example.be>')).toEqual([{ email: 'jan@example.be', name: 'Peeters, Jan' }]);
	});
	it('returns nothing for empty input and throws on a bad address', () => {
		expect(parseRecipients('')).toEqual([]);
		expect(parseRecipients(undefined)).toEqual([]);
		expect(() => parseRecipients('jan@example.be, not-an-address')).toThrow("'not-an-address' is not a valid email address");
		expect(() => parseRecipients('a@b')).toThrow();
	});
});

describe('buildMessage', () => {
	it('builds the minimal message with mailclass', () => {
		expect(buildMessage(base)).toEqual({
			mailclass: 'orders',
			from_email: 'orders@yourdomain.be',
			to: [{ email: 'jan@example.be' }],
			subject: 'Your order has shipped',
			text: 'Hello',
		});
	});

	it('maps every option to the Submission API field', () => {
		const m = buildMessage({
			...base,
			html: '<p>Hello</p>',
			fromName: 'Your Company',
			cc: [{ email: 'cc@example.be' }],
			bcc: ['bcc@example.be'],
			replyTo: 'Support <support@yourdomain.be>',
			tag: 'invoice',
			metadata: { orderId: '4821' },
			headers: { 'List-Unsubscribe': '<mailto:u@yourdomain.be>' },
			attachments: [{ filename: 'a.pdf', content_type: 'application/pdf', content_base64: 'QQ==', content_disposition: 'attachment' }],
			idempotenceKey: ' order-4821 ',
		});
		expect(m).toMatchObject({
			from_name: 'Your Company',
			cc: [{ email: 'cc@example.be' }],
			bcc: ['bcc@example.be'],
			html: '<p>Hello</p>',
			idempotence_key: 'order-4821',
			headers: {
				'Reply-To': '"Support" <support@yourdomain.be>',
				'X-Tag': 'invoice',
				'X-Metadata': '{"orderId":"4821"}',
				'List-Unsubscribe': '<mailto:u@yourdomain.be>',
			},
		});
		expect((m.attachments as unknown[]).length).toBe(1);
	});

	it('always carries a mailclass, otherwise refuses', () => {
		expect(() => buildMessage({ ...base, mailclass: ' ' })).toThrow('Mail Class');
	});

	it('refuses missing recipients, subject and body', () => {
		expect(() => buildMessage({ ...base, to: [] })).toThrow("'To'");
		expect(() => buildMessage({ ...base, subject: ' ' })).toThrow('Subject');
		expect(() => buildMessage({ ...base, text: '', html: '' })).toThrow('HTML');
		expect(() => buildMessage({ ...base, fromEmail: 'nope' })).toThrow('From email');
	});

	it('refuses header injection and reserved headers', () => {
		expect(() => buildMessage({ ...base, headers: { 'X-A': 'one\r\nBcc: x@y.be' } })).toThrow('line breaks');
		expect(() => buildMessage({ ...base, headers: { 'Bad Name': 'v' } })).toThrow('not a valid header name');
		expect(() => buildMessage({ ...base, headers: { Subject: 'v' } })).toThrow('cannot be overridden');
		expect(() => buildMessage({ ...base, tag: 'a\nb' })).toThrow('line breaks');
	});
});

describe('metadataToHeader', () => {
	it('accepts an object or JSON text and ignores empty', () => {
		expect(metadataToHeader({ a: 1 })).toBe('{"a":1}');
		expect(metadataToHeader('{"a":1}')).toBe('{"a":1}');
		expect(metadataToHeader('')).toBeUndefined();
		expect(metadataToHeader(undefined)).toBeUndefined();
		expect(metadataToHeader({})).toBeUndefined();
	});
	it('refuses non-objects and more than 1000 bytes', () => {
		expect(() => metadataToHeader('[1]')).toThrow('JSON object');
		expect(() => metadataToHeader('nope')).toThrow('JSON object');
		expect(() => metadataToHeader({ a: 'x'.repeat(1000) })).toThrow('1000 bytes');
		expect(() => metadataToHeader({ a: 'é'.repeat(500) })).toThrow('1000 bytes');
	});
});

describe('request building', () => {
	it('derives the mail class from the login', () => {
		expect(mailclassFromLogin('mailclass-orders@tlsrelay.teneo.be')).toBe('orders');
		expect(mailclassFromLogin('MailClass-Shop-1@tlsrelay.teneo.be')).toBe('Shop-1');
		expect(mailclassFromLogin('someone@example.com')).toBe('');
	});
	it('accepts only a bare host for the relay', () => {
		expect(relayUrl(undefined)).toBe('https://tlsrelay.teneo.be/api/v1/send.json');
		expect(relayUrl(' tlsrelay.teneo.be ')).toBe('https://tlsrelay.teneo.be/api/v1/send.json');
		expect(() => relayUrl('evil.example/x?')).toThrow('not a valid relay host');
		expect(() => relayUrl('http://tlsrelay.teneo.be')).toThrow();
	});
});

describe('parseSendResponse', () => {
	const ok = { success: 1, message_id: '<3f9c0a@yourdomain.be>', result_reason: 'success_immediate' };

	it('reads success from text, a Buffer or an object (text/html content type or not)', () => {
		for (const raw of [JSON.stringify(ok), Buffer.from(JSON.stringify(ok)), ok, `${String.fromCharCode(0xfeff)} ${JSON.stringify(ok)}\n`]) {
			expect(parseSendResponse(raw)).toMatchObject({ success: true, messageId: '<3f9c0a@yourdomain.be>', resultReason: 'success_immediate', duplicate: false });
		}
	});
	it('flags a duplicate as success', () => {
		expect(parseSendResponse({ success: 1, duplicate: 1, result_reason: 'duplicate' })).toMatchObject({ success: true, duplicate: true });
	});
	it('reports errors from a 200 answer', () => {
		expect(parseSendResponse('{"success":0,"error":"incorrect username/password","result_reason":"request_error"}')).toEqual({
			success: false,
			duplicate: false,
			error: 'incorrect username/password',
			resultReason: 'request_error',
			messageId: undefined,
		});
	});
	it('gives a reason when failure has no error text', () => {
		expect(parseSendResponse({ success: 0 }).error).toContain('gave no reason');
	});
	it('never throws on unreadable answers', () => {
		const html = parseSendResponse('<html><body><h1>502 Bad Gateway</h1></body></html>');
		expect(html.success).toBe(false);
		expect(html.error).toContain('not JSON');
		expect(html.error).toContain('502 Bad Gateway');
		expect(html.error).not.toContain('<h1>');
		expect(parseSendResponse('').error).toContain('empty');
		expect(parseSendResponse(undefined).success).toBe(false);
		expect(parseSendResponse([1]).success).toBe(false);
		expect(parseSendResponse(null).success).toBe(false);
		expect(parseSendResponse('"just a string"').success).toBe(false);
	});
});
