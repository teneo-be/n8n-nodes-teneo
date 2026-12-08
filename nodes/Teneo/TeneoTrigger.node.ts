import { randomUUID } from 'node:crypto';
import type {
	ICredentialsDecrypted,
	ICredentialTestFunctions,
	IDataObject,
	IHookFunctions,
	IHttpRequestMethods,
	INodeCredentialTestResult,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { decodeSecret, verifySignature } from './lib/signature';
import {
	apiBase,
	apiErrorMessage,
	buildCreateBody,
	EVENT_TYPES,
	eventsToItems,
	parseAccounts,
	parseEnvelope,
} from './lib/webhooks';

interface StoredEndpoint {
	id: string;
	secret: string;
}

type Registry = Record<string, StoredEndpoint>;

function registry(context: IHookFunctions | IWebhookFunctions): Registry {
	const data = context.getWorkflowStaticData('node');
	if (typeof data.endpoints !== 'object' || data.endpoints === null) data.endpoints = {};
	return data.endpoints as Registry;
}

function isAutomatic(context: IHookFunctions | IWebhookFunctions): boolean {
	return context.getNodeParameter('webhookSetup', 'automatic') === 'automatic';
}

async function api(
	this: IHookFunctions,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
): Promise<{ status: number; body: unknown }> {
	const credentials = await this.getCredentials('teneoApi');
	const base = apiBase(credentials.consoleUrl as string | undefined);
	const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'n8n-nodes-teneo' };
	if (method === 'POST') headers['Idempotency-Key'] = randomUUID();
	const response = (await this.helpers.httpRequestWithAuthentication.call(this, 'teneoApi', {
		method,
		url: `${base}${path}`,
		headers,
		...(body ? { body } : {}),
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	})) as { statusCode: number; body: unknown };
	return { status: response.statusCode, body: response.body };
}

function apiProblem(context: IHookFunctions, what: string, status: number, body: unknown): NodeOperationError {
	const detail = apiErrorMessage(body, `Teneo answered HTTP ${status}`);
	let hint = 'Check the Teneo API credential and try again.';
	if (status === 401) hint = "The API key is not accepted. Check the key in the 'Teneo API' credential.";
	else if (status === 403) hint = "The API key needs the 'webhooks' permission. Change it in the Teneo console.";
	else if (status === 409) hint = 'An account holds at most 5 webhook endpoints. Delete one you no longer use in the Teneo console.';
	else if (status === 422) hint = 'Teneo refused the address or the event types. Read the message above.';
	return new NodeOperationError(context.getNode(), `${what}: ${detail}`, { description: hint });
}

export class TeneoTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Teneo Trigger',
		name: 'teneoTrigger',
		icon: { light: 'file:teneo.svg', dark: 'file:teneo.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{($parameter["events"] || []).join(", ")}}',
		description: 'Starts the workflow when Teneo reports a delivery event, such as delivered, bounced or complained',
		defaults: { name: 'Teneo Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'teneoApi',
				required: true,
				displayOptions: { show: { webhookSetup: ['automatic'] } },
			},
			{
				name: 'teneoWebhookSecretApi',
				required: true,
				testedBy: 'teneoWebhookSecretTest',
				displayOptions: { show: { webhookSetup: ['manual'] } },
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Webhook Setup',
				name: 'webhookSetup',
				type: 'options',
				noDataExpression: true,
				default: 'automatic',
				options: [
					{
						name: 'Automatic',
						value: 'automatic',
						description:
							'Use a Teneo API key. The endpoint is created in Teneo when the workflow is activated and deleted when it is deactivated.',
					},
					{
						name: 'Manual',
						value: 'manual',
						description:
							'Create the endpoint yourself under Configure > Webhooks in the Teneo console and paste its signing secret into a credential',
					},
				],
				description: 'How the endpoint is registered in Teneo',
			},
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				default: ['message.delivered', 'message.bounced', 'message.complained'],
				options: [
					{ name: 'Message Bounced', value: 'message.bounced', description: 'The receiving server refused the message for good' },
					{ name: 'Message Clicked', value: 'message.clicked', description: 'A link was clicked. Needs tracking on for the relay account.' },
					{ name: 'Message Complained', value: 'message.complained', description: 'A recipient marked the message as spam' },
					{ name: 'Message Delivered', value: 'message.delivered', description: 'The receiving server accepted the message' },
					{ name: 'Message Dropped', value: 'message.dropped', description: 'Stopped by a Flow Protector rule before sending' },
					{ name: 'Message Expired', value: 'message.expired', description: 'Teneo kept trying for the whole retry period and gave up' },
					{ name: 'Message Opened', value: 'message.opened', description: 'The message was opened. Needs tracking on for the relay account.' },
				],
				description:
					'Which events start the workflow. Test events sent from the Teneo console always pass, so you can try the workflow.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { webhookSetup: ['automatic'] } },
				options: [
					{
						displayName: 'Relay Accounts',
						name: 'accounts',
						type: 'string',
						default: '',
						placeholder: 'e.g. orders, newsletter',
						description:
							'Only send events of these relay accounts (their mail class names), separated by commas. Leave empty for all relay accounts.',
					},
				],
			},
		],
	};

	methods = {
		credentialTest: {
			async teneoWebhookSecretTest(
				this: ICredentialTestFunctions,
				credential: ICredentialsDecrypted,
			): Promise<INodeCredentialTestResult> {
				const secret = String(credential.data?.signingSecret ?? '').trim();
				if (!secret.startsWith('whsec_')) {
					return { status: 'Error', message: "The signing secret must start with 'whsec_'. Copy it from the endpoint in the Teneo console." };
				}
				if (decodeSecret(secret) === null) {
					return { status: 'Error', message: 'The signing secret is not valid. Copy it again from the Teneo console.' };
				}
				return { status: 'OK', message: 'The format of the signing secret is valid' };
			},
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				if (!isAutomatic(this)) return true;
				const url = this.getNodeWebhookUrl('default') as string;
				const reg = registry(this);
				const stored = reg[url];
				if (!stored) return false;
				const res = await api.call(this, 'GET', `/webhooks/${encodeURIComponent(stored.id)}`);
				if (res.status === 404) {
					delete reg[url];
					return false;
				}
				if (res.status !== 200) throw apiProblem(this, 'Could not check the Teneo webhook endpoint', res.status, res.body);
				return true;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				if (!isAutomatic(this)) return true;
				const url = this.getNodeWebhookUrl('default') as string;
				const events = this.getNodeParameter('events', []) as string[];
				if (events.length === 0) {
					throw new NodeOperationError(this.getNode(), "Select at least one event under 'Events'");
				}
				const options = this.getNodeParameter('options', {}) as IDataObject;
				const accounts = parseAccounts(options.accounts as string | undefined);
				const description = `n8n: ${this.getWorkflow().name ?? 'workflow'}`.slice(0, 100);
				const res = await api.call(this, 'POST', '/webhooks', buildCreateBody(url, events, accounts, description) as IDataObject);
				const body = res.body as { id?: unknown; secret?: unknown } | undefined;
				if (res.status !== 201 || typeof body?.id !== 'string' || typeof body.secret !== 'string') {
					throw apiProblem(this, 'Teneo did not create the webhook endpoint', res.status, res.body);
				}
				registry(this)[url] = { id: body.id, secret: body.secret };
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				if (!isAutomatic(this)) return true;
				const url = this.getNodeWebhookUrl('default') as string;
				const reg = registry(this);
				const stored = reg[url];
				if (!stored) return true;
				const res = await api.call(this, 'DELETE', `/webhooks/${encodeURIComponent(stored.id)}`);
				if (res.status !== 204 && res.status !== 404 && res.status !== 200) {
					throw apiProblem(this, 'Teneo did not delete the webhook endpoint', res.status, res.body);
				}
				delete reg[url];
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const res = this.getResponseObject();
		const reject = (status: number, message: string): IWebhookResponseData => {
			res.status(status).json({ error: message });
			return { noWebhookResponse: true };
		};

		const secrets: string[] = [];
		if (isAutomatic(this)) {
			for (const entry of Object.values(registry(this))) secrets.push(entry.secret);
		} else {
			const credentials = await this.getCredentials('teneoWebhookSecretApi');
			if (typeof credentials.signingSecret === 'string') secrets.push(credentials.signingSecret);
		}

		const headers = this.getHeaderData();
		const header = (name: string): string | undefined => {
			const value = headers[name];
			return Array.isArray(value) ? value[0] : (value as string | undefined);
		};
		const rawBody = (this.getRequestObject() as unknown as { rawBody?: Buffer | string }).rawBody;

		const verdict = verifySignature({
			id: header('webhook-id'),
			timestamp: header('webhook-timestamp'),
			signature: header('webhook-signature'),
			rawBody,
			secrets,
		});
		if (!verdict.ok) return reject(401, verdict.reason);

		const envelope = parseEnvelope(rawBody as Buffer | string);
		if (!envelope) return reject(400, 'The body is not a Teneo event batch');

		const wanted = this.getNodeParameter('events', []) as string[];
		const known = new Set<string>(EVENT_TYPES);
		const items = eventsToItems(envelope, wanted.filter((e) => known.has(e)));
		if (items.length === 0) return { webhookResponse: 'OK' };

		return { workflowData: [this.helpers.returnJsonArray(items as IDataObject[])] };
	}
}
