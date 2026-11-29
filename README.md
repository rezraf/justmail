# JustMail

A self-hosted web inbox and email API for Cloudflare Workers. Receive mail on your domain, forward mail from existing inboxes, or import RFC 5322 messages from another application. Use the included web client or build your own against the same API.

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

## Deploy to Cloudflare

1. Use a Cloudflare-managed domain. Enable R2, configure [Email Routing](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/) for the receiving domain, and [onboard the sending domain](https://developers.cloudflare.com/email-service/get-started/send-emails/). Use a mail address whose inbound traffic you want Cloudflare to handle. If the domain already has mail hosting, keep its MX records and use mailbox forwarding or the import API with a separate JustMail receiving domain.
2. In Zero Trust, create a [self-hosted Access application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) for the entire web hostname, for example `mail.example.com`. Add an Allow policy for your sign-in email, using a configured identity provider or One-time PIN. Copy the app audience tag and your Access team hostname. The sign-in and mailbox addresses may differ.
3. Deploy and apply the database migration. Wrangler provisions D1 and R2 on the first deployment. If you have several Cloudflare accounts, select the intended account in Wrangler or set `CLOUDFLARE_ACCOUNT_ID`.

   ```sh
   npm ci
   npx wrangler login
   npm run setup -- \
     --host mail.example.com \
     --mailbox me@example.com \
     --owner login@example.com \
     --team example.cloudflareaccess.com \
     --aud YOUR_ACCESS_APPLICATION_AUDIENCE
   ```

   For prompted setup, run `npm run setup -- --wizard`. Enter saves the generated configuration locally. Type `yes` at the deploy prompt to publish it.

4. In Email Routing, create a rule for the mailbox address and choose **Send to a Worker → justmail**. Visit the web hostname and send a test email to your mailbox. Outbound delivery to arbitrary recipients requires Workers Paid. Workers Free supports sending to verified destination addresses. See [Cloudflare Email Service](https://developers.cloudflare.com/email-service/).

For each independent installation, use a distinct `--name` for the Worker and storage resources. For manual deployment and upgrades, keep the generated `wrangler.production.json` and run [the deployment commands](docs/deployment.md).

After deploying, open **Settings → Deployment checks**. Follow the [live smoke test](docs/deployment.md#live-smoke-test) to confirm that email and notifications actually arrive.

### Web Push

Generate a key pair once and upload it to your Worker:

```sh
npm run push:keys
npx wrangler secret bulk .dev.vars.push.json --config wrangler.production.json
```

Store the key pair privately. The generated file is ignored by Git. To send a test notification, open **Settings → Notifications** and enable notifications on that device. On iOS and iPadOS 16.4+, add JustMail to the Home Screen and open it from there before enabling notifications. See [WebKit’s Web Push documentation](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

### Integrations

To use an existing mailbox, run the [IMAP import connector](docs/imap.md), set up forwarding, or submit original messages to `POST /api/v1/import`. To build custom clients, use the [API guide](docs/api.md) and [OpenAPI document](docs/openapi.yaml). The unified inbox shows mail from all configured addresses and can be filtered to one mailbox. One deployment can use multiple [mailboxes and aliases](docs/mailboxes.md). Choose Cloudflare Email Routing and Sending or keep the existing provider with IMAP and authenticated SMTP for each mailbox.

See [Contributing](CONTRIBUTING.md) for issue reports, translations and pull requests. JustMail is available under the [MIT License](LICENSE).
