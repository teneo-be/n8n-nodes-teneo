import type { IAuthenticateGeneric, ICredentialTestRequest, Icon, ICredentialType, INodeProperties } from 'n8n-workflow';

export class TeneoRelayApi implements ICredentialType {
	name = 'teneoRelayApi';

	displayName = 'Teneo Relay API';

	icon: Icon = { light: 'file:../nodes/Teneo/teneo.svg', dark: 'file:../nodes/Teneo/teneo.dark.svg' };

	documentationUrl = 'https://console.teneo.be/docs/send-api';

	properties: INodeProperties[] = [
		{
			displayName: 'Login',
			name: 'login',
			type: 'string',
			default: '',
			placeholder: 'e.g. mailclass-orders@tlsrelay.teneo.be',
			required: true,
			description: 'The relay login from the Relay accounts page of the Teneo console',
		},
		{
			displayName: 'Password',
			name: 'password',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: 'The password of that relay login',
		},
		{
			displayName: 'Mail Class',
			name: 'mailclass',
			type: 'string',
			default: '',
			placeholder: 'e.g. orders',
			description:
				'The name of the relay account: the part between "mailclass-" and "@" in the login. Leave empty to take it from the login. Teneo discards a message without a mail class.',
		},
		{
			displayName: 'Relay Host',
			name: 'host',
			type: 'string',
			default: 'tlsrelay.teneo.be',
			description: 'Host name of the Teneo relay. Change it only if Teneo told you to.',
		},
	];

	// The Submission API has no Authorization header: the login and password go in the JSON body of every request.
	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			body: {
				username: '={{$credentials.login}}',
				password: '={{$credentials.password}}',
			},
		},
	};

	// The test posts a message with no recipient: the relay checks the login first and then refuses the message
	// itself, so nothing is ever sent. Wrong credentials come back as result_reason "request_error".
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{"https://" + ($credentials.host || "tlsrelay.teneo.be")}}',
			url: '/api/v1/send.json',
			method: 'POST',
			body: {
				message: {
					mailclass:
						'={{$credentials.mailclass || String($credentials.login).replace(/^mailclass-([^@]+)@.*$/i, "$1")}}',
				},
			},
		},
		rules: [
			{
				type: 'responseSuccessBody',
				properties: {
					key: 'result_reason',
					value: 'request_error',
					message: 'Teneo refused the login or the password. Copy them again from the Relay accounts page of the Teneo console.',
				},
			},
		],
	};
}
