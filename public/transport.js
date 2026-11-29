export const demoMode = false;
export const apiRoot = '/api/v1';

export function request(path, options) {
  return fetch(apiRoot + path, { ...options, cache: 'no-store', redirect: 'manual' });
}
