import { mailboxIdPattern } from './mailboxes.js';

const scopes = new Set(['read', 'manage', 'import', 'send', 'sync', 'backup', 'restore']);

export function serviceGrants(value) {
  const entries = typeof value === 'string' ? JSON.parse(value) : value;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries) || Object.keys(entries).length > 100) {
    throw new Error('Invalid service grants');
  }
  for (const [clientId, grant] of Object.entries(entries)) {
    if (!/^[a-f0-9]{32}\.access$/.test(clientId) || !Array.isArray(grant?.scopes) ||
        !grant.scopes.length || grant.scopes.some(scope => !scopes.has(scope)) ||
        !Array.isArray(grant.mailboxes) || !grant.mailboxes.length ||
        grant.mailboxes.some(box => typeof box !== 'string' || !mailboxIdPattern.test(box))) {
      throw new Error('Invalid Access service grant');
    }
  }
  return entries;
}

export function permits(identity, scope, mailbox) {
  if (identity.email || (identity.service && !identity.grant)) return true;
  return identity.grant?.scopes.includes(scope) && identity.grant.mailboxes.includes(mailbox);
}

export function canSeeMailbox(identity, mailbox) {
  return identity.email || (identity.service && !identity.grant) || identity.grant?.mailboxes.includes(mailbox);
}
