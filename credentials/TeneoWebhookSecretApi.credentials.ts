import type { Icon, ICredentialType, INodeProperties } from 'n8n-workflow';

export class TeneoWebhookSecretApi implements ICredentialType {
	name = 'teneoWebhookSecretApi';

	displayName = 'Teneo Webhook Signing Secret API';

	icon: Icon = { light: 'file:../nodes/Teneo/teneo.svg', dark: 'file:../nodes/Teneo/teneo.dark.svg' };

	documentationUrl = 'https://console.teneo.be/docs/webhooks';

	properties: INodeProperties[] = [
		{
			displayName: 'Signing Secret',
			name: 'signingSecret',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'e.g. whsec_...',
			description:
				'The secret of the webhook endpoint you created in the Teneo console, starting with whsec_. Used to check that every request really comes from Teneo.',
		},
	];

	// Nothing to call: a signing secret cannot be tested against the API.
	// The Teneo Trigger node checks its format (testedBy: teneoWebhookSecretTest).
}
