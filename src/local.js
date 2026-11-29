import worker, { createApp } from './index.js';

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const localApp = createApp(request => localHosts.has(new URL(request.url).hostname) ? { email: 'me@example.com' } : null);

export default { ...worker, fetch: localApp.fetch };
