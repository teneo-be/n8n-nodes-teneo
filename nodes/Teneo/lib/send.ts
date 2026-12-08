import { UserError } from 'n8n-workflow';

export const DEFAULT_RELAY_HOST = 'tlsrelay.teneo.be';
export const MAX_HEADER_BYTES = 1000;


export interface Recipient {
	email: string;
	name?: string;
}

export interface Attachment {
	filename: string;
	content_type: string;
	content_base64: string;
	content_disposition: 'attachment';
}

export interface MessageInput {
	mailclass: string;
	fromEmail: string;
	fromName?: string;
	to: Recipient[];
	cc?: Recipient[];
	bcc?: string[];
	subject: string;
	html?: string;
	text?: string;
	replyTo?: string;
	tag?: string;
	metadata?: unknown;
	headers?: Record<string, string>;
	attachments?: Attachment[];
	idempotenceKey?: string;
}

const EMAIL = /^[^\s@<>,;"()[\]\\:]+@[^\s@<>,;"()[\]\\:]+\.[^\s@<>,;"()[\]\\:]+$/;

export function isEmail(value: string): boolean {
	return EMAIL.test(value);
}

/** Split on commas, semicolons and new lines, but not inside quotes or angle brackets. */
function splitList(input: string): string[] {
	const parts: string[] = [];
	let current = '';
	let inQuote = false;
	let inAngle = false;
	for (const ch of input) {
		if (ch === '"') inQuote = !inQuote;
		else if (!inQuote && ch === '<') inAngle = true;
		else if (!inQuote && ch === '>') inAngle = false;
		if (!inQuote && !inAngle && (ch === ',' || ch === ';' || ch === '\n' || ch === '\r')) {
			parts.push(current);
			current = '';
		} else {
			current += ch;
		}
	}
	parts.push(current);
	return parts.map((p) => p.trim()).filter((p) => p !== '');
}

/** Parses "a@b.be", "Jan Peeters <jan@b.be>" and lists of them. Throws an Error naming the bad entry. */
export function parseRecipients(input: string | undefined): Recipient[] {
	if (!input || input.trim() === '') return [];
	return splitList(input).map((entry) => {
		const match = /^(.*?)\s*<([^<>]*)>$/.exec(entry);
		const email = (match ? match[2] : entry).trim();
		if (!isEmail(email)) {
			throw new UserError(`'${entry}' is not a valid email address`);
		}
		const name = match ? match[1].trim().replace(/^"(.*)"$/, '$1').trim() : '';
		return name ? { email, name } : { email };
	});
}

function assertHeaderValue(name: string, value: string): void {
	if (/[\r\n]/.test(value)) {
		throw new UserError(`The value of header '${name}' must not contain line breaks`);
	}
}

function assertHeaderName(name: string): void {
	if (!/^[A-Za-z0-9-]+$/.test(name)) {
		throw new UserError(`'${name}' is not a valid header name. Use letters, digits and hyphens only`);
	}
}

const RESERVED_HEADERS = new Set(['from', 'to', 'cc', 'bcc', 'subject', 'content-type', 'mime-version', 'content-transfer-encoding']);

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** The metadata for X-Metadata: a JSON object (or JSON text of one). Returns the JSON string, or undefined when empty. */
export function metadataToHeader(metadata: unknown): string | undefined {
	if (metadata === undefined || metadata === null || metadata === '') return undefined;
	let value: unknown = metadata;
	if (typeof value === 'string') value = parseJson(value);
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new UserError("'Metadata' must be a JSON object, for example {\"orderId\":\"4821\"}");
	}
	if (Object.keys(value).length === 0) return undefined;
	const json = JSON.stringify(value);
	if (Buffer.byteLength(json, 'utf8') > MAX_HEADER_BYTES) {
		throw new UserError(`'Metadata' is longer than ${MAX_HEADER_BYTES} bytes once written as JSON. Shorten it`);
	}
	return json;
}

/** Builds the `message` object of the Submission API. Throws an Error with a plain message when input is invalid. */
export function buildMessage(input: MessageInput): Record<string, unknown> {
	if (!input.mailclass.trim()) throw new UserError("The relay credential has no 'Mail Class'");
	if (!isEmail(input.fromEmail.trim())) throw new UserError(`'${input.fromEmail}' is not a valid From email address`);
	if (input.to.length === 0) throw new UserError("Add at least one address under 'To'");
	if (input.subject.trim() === '') throw new UserError("'Subject' is empty");
	const hasHtml = !!input.html && input.html.trim() !== '';
	const hasText = !!input.text && input.text.trim() !== '';
	if (!hasHtml && !hasText) throw new UserError("Fill in 'HTML' or 'Text'. A message needs at least one body");

	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(input.headers ?? {})) {
		assertHeaderName(name);
		assertHeaderValue(name, value);
		if (RESERVED_HEADERS.has(name.toLowerCase())) {
			throw new UserError(`Header '${name}' is set by the node and cannot be overridden`);
		}
		headers[name] = value;
	}
	if (input.replyTo && input.replyTo.trim() !== '') {
		const replyTo = parseRecipients(input.replyTo);
		if (replyTo.length === 0) throw new UserError("'Reply-To' is not a valid email address");
		headers['Reply-To'] = replyTo
			.map((r) => (r.name ? `"${r.name.replace(/(["\\])/g, '\\$1')}" <${r.email}>` : r.email))
			.join(', ');
	}
	if (input.tag && input.tag.trim() !== '') {
		const tag = input.tag.trim();
		assertHeaderValue('X-Tag', tag);
		if (Buffer.byteLength(tag, 'utf8') > MAX_HEADER_BYTES) {
			throw new UserError(`'Tag' is longer than ${MAX_HEADER_BYTES} bytes`);
		}
		headers['X-Tag'] = tag;
	}
	const metadata = metadataToHeader(input.metadata);
	if (metadata !== undefined) headers['X-Metadata'] = metadata;

	const message: Record<string, unknown> = {
		mailclass: input.mailclass.trim(),
		from_email: input.fromEmail.trim(),
		to: input.to,
		subject: input.subject,
	};
	if (input.fromName && input.fromName.trim() !== '') message.from_name = input.fromName.trim();
	if (input.cc && input.cc.length > 0) message.cc = input.cc;
	if (input.bcc && input.bcc.length > 0) message.bcc = input.bcc;
	if (hasHtml) message.html = input.html;
	if (hasText) message.text = input.text;
	if (Object.keys(headers).length > 0) message.headers = headers;
	if (input.attachments && input.attachments.length > 0) message.attachments = input.attachments;
	if (input.idempotenceKey && input.idempotenceKey.trim() !== '') {
		message.idempotence_key = input.idempotenceKey.trim();
	}
	return message;
}

/** The mail class is the part between "mailclass-" and "@" in the login. */
export function mailclassFromLogin(login: string): string {
	const match = /^mailclass-([^@]+)@/i.exec(login.trim());
	return match ? match[1] : '';
}

/** Accepts a bare host name only, so the password cannot be sent anywhere unexpected by a typo with a path or scheme. */
export function relayUrl(host: string | undefined): string {
	const h = (host ?? '').trim() || DEFAULT_RELAY_HOST;
	if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(h)) {
		throw new UserError(`'${h}' is not a valid relay host. Use only the host name, for example ${DEFAULT_RELAY_HOST}`);
	}
	return `https://${h}/api/v1/send.json`;
}

export interface SendOutcome {
	success: boolean;
	messageId?: string;
	duplicate: boolean;
	resultReason?: string;
	error?: string;
}

function toText(raw: unknown): string | undefined {
	if (typeof raw === 'string') return raw;
	if (Buffer.isBuffer(raw)) return raw.toString('utf8');
	if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8');
	return undefined;
}

/** Strips tags and whitespace so an HTML error page becomes a short readable snippet. */
export function snippet(text: string, max = 200): string {
	const plain = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
	return plain.length > max ? `${plain.slice(0, max)}...` : plain;
}

/**
 * The API answers HTTP 200 with a JSON body that may be labelled text/html. The body can arrive as a string, a Buffer
 * or an already parsed object. Never throws: an unreadable answer becomes a failed outcome with an explanation.
 */
export function parseSendResponse(raw: unknown): SendOutcome {
	let body: unknown = raw;
	const text = toText(raw);
	if (text !== undefined) {
		const cleaned = text.replace(/^\uFEFF/, '').trim();
		if (cleaned === '') return { success: false, duplicate: false, error: 'Teneo answered with an empty body' };
		try {
			body = JSON.parse(cleaned);
		} catch {
			return {
				success: false,
				duplicate: false,
				error: `Teneo answered with something that is not JSON: ${snippet(cleaned)}`,
			};
		}
	}
	if (typeof body !== 'object' || body === null || Array.isArray(body)) {
		return { success: false, duplicate: false, error: 'Teneo answered with an unexpected response' };
	}
	const b = body as Record<string, unknown>;
	const ok = b.success === 1 || b.success === true || b.success === '1';
	const duplicate = b.duplicate === 1 || b.duplicate === true || b.result_reason === 'duplicate';
	const outcome: SendOutcome = {
		success: ok,
		duplicate,
		messageId: typeof b.message_id === 'string' ? b.message_id : undefined,
		resultReason: typeof b.result_reason === 'string' ? b.result_reason : undefined,
		error: typeof b.error === 'string' && b.error !== '' ? b.error : undefined,
	};
	if (!ok && !outcome.error) outcome.error = 'Teneo did not accept the message and gave no reason';
	return outcome;
}

/** A short hint on how to fix a failed result, based on result_reason. */
export function hintFor(reason: string | undefined): string {
	switch (reason) {
		case 'request_error':
			return 'Check the relay login, password and mail class in the Teneo Relay credential.';
		case 'message_validation_error':
			return 'Check the addresses, subject and body of this message.';
		case 'aborted_after_throttled':
		case 'internal_error':
			return "Run it again with the same 'Idempotence Key'. A repeat will not send the message twice. If it keeps happening, open a ticket with Teneo.";
		default:
			return 'Check the message and the relay credential, then run it again.';
	}
}
