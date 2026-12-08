import type { IAuthenticateGeneric, ICredentialTestRequest, Icon, ICredentialType, INodeProperties } from 'n8n-workflow';

export class TeneoApi implements ICredentialType {
	name = 'teneoApi';

	displayName = 'Teneo API';

	icon: Icon = { light: 'file:../nodes/Teneo/teneo.svg', dark: 'file:../nodes/Teneo/teneo.dark.svg' };

	documentationUrl = 'https://www.teneo.be/integrations/';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'An API key from the Teneo console, starting with tk_live_. It needs the "webhooks" permission to create and delete webhook endpoints.',
		},
		{
			displayName: 'Console URL',
			name: 'consoleUrl',
			type: 'string',
			default: 'https://console.teneo.be',
			description: 'Address of the Teneo console. Change it only if Teneo told you to.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{($credentials.consoleUrl || "https://console.teneo.be").replace(/[/]+$/, "")}}/api/v4',
			url: '/webhooks',
			method: 'GET',
		},
	};
}
