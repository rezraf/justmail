export const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
export const mailboxIdPattern = /^[a-z][a-z0-9-]{0,39}$/;

export function mailboxList(address, config) {
  const list = config ?? [{ id: 'default', address, mode: 'cloudflare' }];
  if (!Array.isArray(list) || !list.length || list.length > 50 || list[0]?.id !== 'default') throw new Error('Invalid mailbox list');
  const ids = new Set();
  const addresses = new Set();
  function register(value) {
    if (typeof value !== 'string' || value.length > 254 || !emailPattern.test(value)) throw new Error('Invalid mailbox address');
    const normalized = value.toLowerCase();
    if (addresses.has(normalized)) throw new Error('Duplicate mailbox address or alias');
    addresses.add(normalized);
    return normalized;
  }
  return list.map(entry => {
    const { id, mode, aliases = [] } = entry ?? {};
    if (typeof id !== 'string' || !mailboxIdPattern.test(id) || ids.has(id) ||
        !['cloudflare', 'imap-smtp'].includes(mode) || !Array.isArray(aliases) || aliases.length > 50) {
      throw new Error('Invalid mailbox definition');
    }
    ids.add(id);
    return { id, mode, address: register(entry.address), aliases: aliases.map(alias => {
      if (!alias || (alias.send !== undefined && typeof alias.send !== 'boolean')) throw new Error('Invalid alias');
      return { address: register(alias.address), send: alias.send === true };
    }) };
  });
}

export function configuredMailboxes(env) {
  return mailboxList(env.MAILBOX_ADDRESS, typeof env.MAILBOXES === 'string' ? JSON.parse(env.MAILBOXES) : env.MAILBOXES);
}

export function mailboxById(env, id = 'default') {
  return configuredMailboxes(env).find(box => box.id === id);
}

export function mailboxForAddress(env, address) {
  const normalized = address.toLowerCase();
  return configuredMailboxes(env).find(box => box.address === normalized || box.aliases.some(alias => alias.address === normalized));
}

export function senderAllowed(mailbox, address) {
  return mailbox.address === address || mailbox.aliases.some(alias => alias.address === address && alias.send);
}
