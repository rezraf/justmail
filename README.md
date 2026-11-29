# JustMail

A self-hosted web inbox and email API for Cloudflare Workers. Receive mail on your domain, forward mail from existing inboxes, or import RFC 5322 messages from another application. Use the included web client or build your own against the same API.

[Deploy your own JustMail](#deploy-your-own) · [Try the interactive demo locally](#try-the-demo)

## Deploy your own

Use Node.js 22.13+ (22.x) or 24+. The setup wizard deploys the web app and API to Cloudflare, provisions D1 and R2, and applies the database migrations.

1. Choose how to connect your mail.

   | If you want to… | Choose | Before deploying |
   | --- | --- | --- |
   | Receive mail on a Cloudflare-managed domain | `cloudflare` | Enable [Email Routing](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/) and [onboard the sending domain](https://developers.cloudflare.com/email-service/get-started/send-emails/). Use a receiving domain whose MX records you want Cloudflare to handle. |
   | Keep your existing mailbox and MX records | `imap-smtp` | Get your provider’s IMAP and SMTP settings and an app password if required. You still need a Cloudflare-managed hostname for the web app. |

2. Enable R2 in your Cloudflare account. In Zero Trust, create a [self-hosted Access application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) for the whole web hostname, for example `mail.example.com`. Add an Allow policy for your sign-in email, using an identity provider or One-time PIN. Copy the app audience tag and Access team hostname.
3. Run the wizard and type `yes` when asked to deploy.

   ```sh
   git clone https://github.com/rezraf/justmail.git
   cd justmail
   npm ci
   npx wrangler login
   npm run setup -- --wizard
   ```

4. Connect your first mailbox.

   - **Cloudflare Email Workers**. Add an Email Routing rule for your address and select **Send to a Worker → justmail**. Workers Free can send to verified recipients. Arbitrary recipients require Workers Paid. See [Cloudflare Email Service](https://developers.cloudflare.com/email-service/).
   - **IMAP + SMTP**. Set the [SMTP credentials](docs/mailboxes.md#configure-an-installation) under mailbox ID `default` and run the [IMAP connector](docs/imap.md) with `JUSTMAIL_MAILBOX=default` on a machine you control. Configure the connector’s Access service token before its first sync.

Open your web hostname and visit **Settings → Deployment checks**. Send yourself an email to confirm delivery, then follow the [live smoke test](docs/deployment.md#live-smoke-test). For multiple installations, scripted deployments or upgrades, see the [deployment guide](docs/deployment.md).

### Web Push

Generate a key pair once and upload it to your Worker:

```sh
npm run push:keys
npx wrangler secret bulk .dev.vars.push.json --config wrangler.production.json
```

Store the key pair privately. The generated file is ignored by Git. To send a test notification, open **Settings → Notifications** and enable notifications on that device. On iOS and iPadOS 16.4+, add JustMail to the Home Screen and open it from there before enabling notifications. See [WebKit’s Web Push documentation](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

### Integrations

To use an existing mailbox, run the [IMAP import connector](docs/imap.md), set up forwarding, or submit original messages to `POST /api/v1/import`. To build custom clients, use the [API guide](docs/api.md) and [OpenAPI document](docs/openapi.yaml). The unified inbox shows mail from all configured addresses and can be filtered to one mailbox. One deployment can use multiple [mailboxes and aliases](docs/mailboxes.md). Choose Cloudflare Email Routing and Sending or keep the existing provider with IMAP and authenticated SMTP for each mailbox.

## Features

- Read and archive mail, browse conversations, search full message text, and resume saved drafts. Attach files to outgoing mail, switch between plain and formatted reading, and [export or restore EML archives](docs/archive.md).
- Install the optional PWA and receive Web Push without putting message contents on the lock screen.
- Use the interface in English, Russian, Spanish or German.
- Sign in with Cloudflare Access. Authenticate integrations with mailbox-scoped Access service tokens and subscribe to signed new-mail webhooks.

```mermaid
flowchart LR
    R[Email Routing] --> W[JustMail Worker]
    B[Web inbox / PWA] --> A[Cloudflare Access]
    I[Your integration] --> A
    A --> W
    W --> D[(D1 index)]
    W --> O[(R2 originals)]
    W --> S[Email Sending]
    W --> P[Browser Web Push]
```

## Try the demo

With Node.js and Python 3, run `npm run demo` from the repository root and open [localhost:8789/justmail/](http://localhost:8789/justmail/). The demo includes fictional inboxes and lets you try search, aliases, drafts and replies. Changes reset when you reload the tab.

## Run locally

With Node.js 22.13+ on the 22.x line, or Node.js 24+:

```sh
npm ci
npm run dev
```

Open [localhost:8787](http://localhost:8787). The local Worker uses simulated Cloudflare bindings and a local identity. To inject a sample email:

```sh
curl -X POST 'http://localhost:8787/cdn-cgi/local/email?from=sender%40example.com&to=me%40example.com' \
  --data-binary @test/fixtures/welcome.eml
```

See [Contributing](CONTRIBUTING.md) for issue reports, translations and pull requests. JustMail is available under the [MIT License](LICENSE).
