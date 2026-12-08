import type {
	ICredentialDataDecryptedObject,
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import {
	buildMessage,
	hintFor,
	mailclassFromLogin,
	parseRecipients,
	parseSendResponse,
	relayUrl,
	snippet,
	type Attachment,
} from './lib/send';

type RelayCredentials = ICredentialDataDecryptedObject & {
	login?: string;
	password?: string;
	mailclass?: string;
	host?: string;
};

export class Teneo implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Teneo',
		name: 'teneo',
		icon: { light: 'file:teneo.svg', dark: 'file:teneo.dark.svg' },
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Send email through the Teneo SMTP relay',
		defaults: { name: 'Teneo' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'teneoRelayApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [{ name: 'Email', value: 'email' }],
				default: 'email',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['email'] } },
				options: [
					{
						name: 'Send',
						value: 'send',
						action: 'Send an email',
						description: 'Send an email through the Teneo relay',
					},
				],
				default: 'send',
			},
			{
				displayName: 'From Email',
				name: 'fromEmail',
				type: 'string',
				placeholder: 'e.g. orders@yourdomain.be',
				default: '',
				required: true,
				description:
					'The sender address. Its domain must be one of your authenticated domains in the Teneo console, or the message is not signed.',
				displayOptions: { show: { resource: ['email'], operation: ['send'] } },
			},
			{
				displayName: 'To',
				name: 'to',
				type: 'string',
				placeholder: 'e.g. jan@example.be, Anna Smith <anna@example.be>',
				default: '',
				required: true,
				description: 'One or more recipients, separated by commas. The form "Name &lt;address&gt;" is allowed.',
				displayOptions: { show: { resource: ['email'], operation: ['send'] } },
			},
			{
				displayName: 'Subject',
				name: 'subject',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { resource: ['email'], operation: ['send'] } },
			},
			{
				displayName: 'HTML',
				name: 'html',
				type: 'string',
				typeOptions: { rows: 6 },
				default: '',
				description: 'The HTML body. Fill in HTML, Text or both.',
				displayOptions: { show: { resource: ['email'], operation: ['send'] } },
			},
			{
				displayName: 'Text',
				name: 'text',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				description: 'The plain text body. Fill in HTML, Text or both.',
				displayOptions: { show: { resource: ['email'], operation: ['send'] } },
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show: { resource: ['email'], operation: ['send'] } },
				options: [
					{
						displayName: 'Attachment Binary Properties',
						name: 'attachments',
						type: 'string',
						default: '',
						placeholder: 'e.g. data, invoice',
						description:
							'Names of the binary properties of the input item to attach, separated by commas. The file name and type are taken from the binary data.',
					},
					{
						displayName: 'BCC',
						name: 'bcc',
						type: 'string',
						default: '',
						description: 'Addresses that receive the message without being shown in the headers, separated by commas',
					},
					{
						displayName: 'CC',
						name: 'cc',
						type: 'string',
						default: '',
						description: 'Addresses that receive a visible copy, separated by commas',
					},
					{
						displayName: 'Custom Headers',
						name: 'headers',
						type: 'fixedCollection',
						typeOptions: { multipleValues: true },
						placeholder: 'Add Header',
						default: {},
						options: [
							{
								displayName: 'Header',
								name: 'header',
								values: [
									{ displayName: 'Name', name: 'name', type: 'string', default: '', placeholder: 'e.g. List-Unsubscribe' },
									{ displayName: 'Value', name: 'value', type: 'string', default: '' },
								],
							},
						],
					},
					{
						displayName: 'From Name',
						name: 'fromName',
						type: 'string',
						default: '',
						placeholder: 'e.g. Your Company',
					},
					{
						displayName: 'Idempotence Key',
						name: 'idempotenceKey',
						type: 'string',
						default: '',
						description:
							'Any text that is unique to this message. A second request with the same key within 4 hours is not sent again. Set it when you use "Retry On Fail".',
					},
					{
						displayName: 'Metadata (JSON)',
						name: 'metadata',
						type: 'json',
						default: '',
						placeholder: 'e.g. {"orderId":"4821"}',
						description: 'A JSON object of at most 1000 bytes. It comes back in every webhook event for this message (header X-Metadata).',
					},
					{
						displayName: 'Reply-To',
						name: 'replyTo',
						type: 'string',
						default: '',
						placeholder: 'e.g. support@yourdomain.be',
					},
					{
						displayName: 'Tag',
						name: 'tag',
						type: 'string',
						default: '',
						placeholder: 'e.g. invoice',
						description: 'A label for this message. It comes back in every webhook event (header X-Tag).',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = (await this.getCredentials('teneoRelayApi')) as RelayCredentials;
		const login = (credentials.login ?? '').trim();
		const mailclass = (credentials.mailclass ?? '').trim() || mailclassFromLogin(login);

		for (let i = 0; i < items.length; i++) {
			try {
				const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject;

				const attachments: Attachment[] = [];
				const names = String(extra.attachments ?? '')
					.split(',')
					.map((n) => n.trim())
					.filter((n) => n !== '');
				for (const name of names) {
					const meta = this.helpers.assertBinaryData(i, name);
					const buffer = await this.helpers.getBinaryDataBuffer(i, name);
					attachments.push({
						filename: meta.fileName ?? name,
						content_type: meta.mimeType || 'application/octet-stream',
						content_base64: buffer.toString('base64'),
						content_disposition: 'attachment',
					});
				}

				const headerRows = ((extra.headers as IDataObject | undefined)?.header ?? []) as Array<{ name: string; value: string }>;
				const headers: Record<string, string> = {};
				for (const row of headerRows) {
					if (row.name && row.name.trim() !== '') headers[row.name.trim()] = String(row.value ?? '');
				}

				let message: Record<string, unknown>;
				let url: string;
				try {
					url = relayUrl(credentials.host);
					message = buildMessage({
						mailclass,
						fromEmail: this.getNodeParameter('fromEmail', i) as string,
						fromName: extra.fromName as string | undefined,
						to: parseRecipients(this.getNodeParameter('to', i) as string),
						cc: parseRecipients(extra.cc as string | undefined),
						bcc: parseRecipients(extra.bcc as string | undefined).map((r) => r.email),
						subject: this.getNodeParameter('subject', i) as string,
						html: this.getNodeParameter('html', i, '') as string,
						text: this.getNodeParameter('text', i, '') as string,
						replyTo: extra.replyTo as string | undefined,
						tag: extra.tag as string | undefined,
						metadata: extra.metadata,
						headers,
						attachments,
						idempotenceKey: extra.idempotenceKey as string | undefined,
					});
				} catch (inputError) {
					throw new NodeOperationError(this.getNode(), (inputError as Error).message, {
						itemIndex: i,
						description: 'Correct this value and run the node again. Nothing was sent.',
					});
				}

				// The API answers HTTP 200 for almost everything and may label a JSON body as text/html:
				// ask for the full response, never throw on the status, and decode the body ourselves.
				let status = 0;
				let rawBody: unknown;
				try {
					// The credential adds username and password to the body (see TeneoRelayApi.authenticate).
					const response = (await this.helpers.httpRequestWithAuthentication.call(this, 'teneoRelayApi', {
						method: 'POST',
						url,
						body: { message },
						json: true,
						headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'n8n-nodes-teneo' },
						returnFullResponse: true,
						ignoreHttpStatusErrors: true,
						timeout: 60000,
					})) as { statusCode?: number; body?: unknown };
					status = response.statusCode ?? 0;
					rawBody = response.body;
				} catch (networkError) {
					// Deliberately not passing the caught object on: it can carry the request body, and with it the password.
					const code = (networkError as { code?: string }).code;
					throw new NodeOperationError(this.getNode(), `Could not reach Teneo${code ? ` (${code})` : ''}`, {
						itemIndex: i,
						description:
							'Check the internet connection and the Relay Host of the credential. The message may not have reached Teneo: set an Idempotence Key before you retry, so a repeat is never sent twice.',
					});
				}

				const outcome = parseSendResponse(rawBody);
				if (!outcome.success) {
					const httpNote = status >= 400 ? ` (HTTP ${status})` : '';
					const fallback = typeof rawBody === 'string' ? snippet(rawBody) : 'no readable answer';
					throw new NodeOperationError(this.getNode(), `Teneo did not accept the message${httpNote}: ${outcome.error ?? fallback}`, {
						itemIndex: i,
						description: hintFor(outcome.resultReason),
					});
				}

				returnData.push({
					json: {
						success: true,
						messageId: outcome.messageId ?? null,
						duplicate: outcome.duplicate,
						resultReason: outcome.resultReason ?? null,
					},
					pairedItem: { item: i },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, {
					itemIndex: i,
					description: (error as { description?: string }).description,
				});
			}
		}

		return [returnData];
	}
}
