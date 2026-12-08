# n8n-nodes-teneo

n8n community nodes for [Teneo](https://www.teneo.be), a Belgian SMTP relay with an HTTPS submission API and signed delivery webhooks.

- **Teneo** node: send an email through your Teneo relay account.
- **Teneo Trigger** node: start a workflow when Teneo reports that a message was delivered, bounced, expired, dropped, complained about, opened or clicked.

## Installation

In n8n, open **Settings > Community Nodes > Install** and enter `n8n-nodes-teneo`. See the [n8n guide to community nodes](https://docs.n8n.io/integrations/community-nodes/installation/) for details.

## Credentials

### Teneo Relay API (to send)

| Field | What to enter |
| --- | --- |
| Login | The relay login from the Relay accounts page of the Teneo console, for example `mailclass-orders@tlsrelay.teneo.be` |
| Password | The password of that login |
| Mail Class | The name of the relay account (the part between `mailclass-` and `@`). Leave it empty to take it from the login. |
| Relay Host | `tlsrelay.teneo.be`. Change it only if Teneo told you to. |

The Submission API has no token. n8n adds the login and password to the JSON body of each request.
The credential test posts a message without recipients. The relay checks the login and then refuses the message, so nothing is ever sent.

### Teneo API (to register webhooks automatically)

| Field | What to enter |
| --- | --- |
| API Key | A key starting with `tk_live_`, created in the Teneo console. It needs the **webhooks** permission. |
| Console URL | `https://console.teneo.be` |

The credential test calls `GET /api/v4/webhooks`, which any key with the `read` or `webhooks` permission may do.

### Teneo Webhook Signing Secret API (manual webhook setup)

Only needed when you create the webhook endpoint yourself in the console. Paste its signing secret (it starts with `whsec_`).

## Teneo node

Resource **Email**, operation **Send**.

| Field | Notes |
| --- | --- |
| From Email | Its domain must be one of your authenticated domains in the console, otherwise the message is not signed |
| To | One or more addresses separated by commas. `Name <address>` is allowed. |
| Subject | Required |
| HTML, Text | Fill in at least one |

Additional fields: CC, BCC, From Name, Reply-To, Tag, Metadata (JSON), Custom Headers, Attachment Binary Properties, Idempotence Key.

- **Tag** is sent as the `X-Tag` header and **Metadata** as the `X-Metadata` header (a JSON object, at most 1000 bytes). Both come back in every webhook event for the message, so you can match an event to the order or workflow run that sent it.
- **Attachments**: give the names of the binary properties of the input item, for example `data` or `invoice`. File name and type are taken from the binary data.
- **Idempotence Key**: any text unique to the message. A second request with the same key within 4 hours is not sent again. Set it whenever you turn on **Retry On Fail**, so a retry can never send a message twice.

Output, one item per input item:

```json
{ "success": true, "messageId": "<3f9c0a@yourdomain.be>", "duplicate": false, "resultReason": "success_immediate" }
```

The Teneo API answers HTTP 200 even when it refuses a message, and may label its JSON as `text/html`. The node reads the answer itself and stops with a clear message when `success` is not 1. With **Continue On Fail** the message ends up in an `error` field instead.

### Example workflow

Webhook (new order), then Teneo (Send): From `orders@yourdomain.be`, To `{{ $json.email }}`, Subject `Your order {{ $json.number }}`, Idempotence Key `order-{{ $json.number }}`, Tag `order-confirmation`.

## Teneo Trigger node

Starts a workflow for the events you select. One workflow item is emitted per event, so a batch of 100 events becomes 100 items.

Events: delivered, bounced, expired, complained, dropped, opened, clicked. Opened and clicked need tracking switched on for the relay account. Test events sent from the console (`webhook.test`) always pass, so you can try your workflow.

### Webhook setup: Automatic

1. Create the **Teneo API** credential.
2. Choose **Webhook Setup: Automatic** and select the events. Optionally limit them to certain relay accounts under Options.
3. Activate the workflow. n8n creates the endpoint in Teneo with your webhook URL and keeps its signing secret. When you deactivate the workflow the endpoint is deleted again.

An account can hold five endpoints. If you reach the limit, delete one you no longer use in the console.

### Webhook setup: Manual

1. Choose **Webhook Setup: Manual** and copy the webhook URL from the node (use the production URL once the workflow is active).
2. In the Teneo console go to **Configure > Webhooks**, add an endpoint with that URL and the events you want, and copy its signing secret.
3. Create a **Teneo Webhook Signing Secret API** credential with the secret and select it in the node.

### Security

Every request is checked against the Standard Webhooks signature: HMAC-SHA256 over `webhook-id.webhook-timestamp.body`, keyed with the secret and computed on the raw body exactly as received. A request with a missing, wrong or stale (more than 5 minutes) signature gets HTTP 401 and starts nothing. During the 24 hours after a secret is replaced Teneo sends two signatures; either one is accepted.

### Output of one item

```json
{
  "id": "evt_01JDK8Z7Q4M9A1B2C3D4E5F6G9",
  "type": "message.bounced",
  "timestamp": "2026-12-02T16:19:41Z",
  "data": {
    "message": { "message_id": "<...>", "to": "anna@example.net", "mail_class": "orders", "headers": { "X-Tag": "invoice" } },
    "delivery": { "smtp_code": 550, "enhanced_code": "5.1.1" },
    "bounce": { "category": "bad-mailbox", "permanent": true, "suppress": true }
  },
  "batch": { "id": "bat_...", "version": "2026-11-01", "account": "ACME", "sent_at": "2026-12-02T16:20:00Z" }
}
```

Delivery is at least once and in no fixed order. Event ids are stable, so keep the ones you have handled if a repeat could cause harm.

## Good to know

- The automatic setup keeps the signing secret in the workflow's static data, which n8n stores in its own database.
- Messages are sent one request per input item.
- You need a Teneo account. You can create one at [teneo.be](https://www.teneo.be).

## Development

```bash
npm install
npm run lint     # n8n-node lint
npm run build    # n8n-node build
npm test         # unit tests: signature, payloads, error parsing, node behaviour
npm run dev      # local n8n with the node loaded (needs Docker or Podman)
```

The package has no runtime dependencies. Signature checking uses `node:crypto` only.

## Licence

[MIT](LICENSE.md)
