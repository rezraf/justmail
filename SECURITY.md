# Security

Use [private vulnerability reporting](https://github.com/rezraf/justmail/security/advisories/new) for security reports. Include the affected revision, setup, impact and steps to reproduce with synthetic mail. Keep real mailbox contents, Access credentials and push endpoints out of reports.

JustMail expects a Cloudflare Access application over the entire production hostname. The Worker independently validates Access tokens and limits browser writes to the same origin. The optional Access service token grants the API access to the single configured mailbox. Keep R2 private and store secrets in Wrangler or Cloudflare. For local development, use the dedicated local entry point and simulated bindings.
