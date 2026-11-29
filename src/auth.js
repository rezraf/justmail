import { createRemoteJWKSet, jwtVerify } from 'jose';
import { serviceGrants } from './integration-access.js';

const keysets = new Map();

export async function authorize(request, env) {
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token || !env.ACCESS_AUD || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM ?? '')) return null;

  const issuer = `https://${env.ACCESS_TEAM}`;
  if (!keysets.has(issuer)) {
    keysets.set(issuer, createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer)));
  }
  try {
    const { payload } = await jwtVerify(token, keysets.get(issuer), {
      issuer,
      audience: env.ACCESS_AUD,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat'],
    });
    if (payload.type !== 'app') return null;
    if (typeof payload.email === 'string' && payload.email.toLowerCase() === env.ACCESS_OWNER?.toLowerCase()) {
      return { email: payload.email };
    }
    if (payload.sub === '' && typeof payload.common_name === 'string') {
      if (env.ACCESS_SERVICE_SCOPES !== undefined) {
        const grants = serviceGrants(env.ACCESS_SERVICE_SCOPES);
        if (Object.hasOwn(grants, payload.common_name)) return { service: true, grant: grants[payload.common_name] };
      } else if (env.ACCESS_SERVICE_ID && payload.common_name === env.ACCESS_SERVICE_ID) {
        return { service: true };
      }
    }
  } catch {
    // Invalid and unverifiable credentials both fail closed.
  }
  return null;
}
