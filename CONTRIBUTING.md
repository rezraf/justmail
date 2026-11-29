# Contributing to JustMail

Use GitHub Issues for bugs, feature proposals and translation work. Search existing issues before opening one. For a larger change, link a proposal so maintainers can agree on scope before reviewing an implementation. Follow [SECURITY.md](SECURITY.md) for security reports.

1. Fork the repository and branch from `main`.
2. Run `npm ci` and `npm run dev`. Use example addresses and synthetic messages for reproduction.
3. Run the checks below and open a PR against `main`. Describe any API, migration or configuration changes and how you verified the behavioral result.

```sh
npm run lint
npm test
npm run check
npm run check:api
npx playwright install chromium
npm run test:e2e
```

Checks run automatically on fork PRs with read-only permissions. Maintainers review changes before merging. For UI changes, include a screenshot or screen recording when it clarifies the behavior, and check narrow-screen and keyboard navigation. For API changes, update [OpenAPI](docs/openapi.yaml) and add a test at the HTTP boundary when possible. Add a new D1 migration for changes to an already released schema.

## Translations

The UI strings live in [public/i18n.js](public/i18n.js). English is the source catalog. Add or update matching keys in every locale when changing copy. To contribute a language, add its catalog, add the language to the selector in [public/index.html](public/index.html), and verify that longer labels fit on mobile.
