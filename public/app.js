import { catalog } from './i18n.js';
import { maxAttachments, maxAttachmentBytes, maxAttachmentMiB } from './attachment-limits.js';
import { apiRoot, demoMode, request } from './transport.js';

const $ = id => document.getElementById(id);
let locale = 'en';
let folder = 'inbox';
let session = {};
const allMailboxes = '*';
let mailboxId = 'default';
let imapStatus;
let statusGeneration = 0;
let items = [];
let cursor;
let opened;
let conversation = [];
let readerMode = 'text';
let remoteImages = false;
let activeDraft;
let draftTimer;
let requestNumber = 0;
let detailNumber = 0;
let listStatus = 'loading';
let registration;
let diagnostics;
let webhookDeliveries;
let subscription;
let replyTo;
let submission;
let composeFiles = [];
let attachmentRevision = 0;
let sending = false;

try {
  const choice = localStorage.getItem('justmail-language') || navigator.language?.split('-')[0];
  if (Object.hasOwn(catalog, choice)) locale = choice;
} catch { /* Storage can be disabled. */ }

const t = key => catalog[locale][key] ?? catalog[locale].request_failed;

function node(tag, className, label) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (label !== undefined) element.textContent = label;
  return element;
}

function button(key, action, className = 'quiet') {
  const element = node('button', className, t(key));
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

function showStatus(id, key) {
  const element = $(id);
  element.dataset.status = key ?? '';
  element.textContent = key ? t(key) : '';
  element.hidden = !key;
}

function applyLocale() {
  document.documentElement.lang = locale;
  $('language').value = locale;
  document.querySelectorAll('[data-t]').forEach(element => { element.textContent = t(element.dataset.t); });
  document.querySelectorAll('[data-t-label]').forEach(element => element.setAttribute('aria-label', t(element.dataset.tLabel)));
  document.querySelectorAll('[data-t-placeholder]').forEach(element => { element.placeholder = t(element.dataset.tPlaceholder); });
  for (const id of ['notice', 'send-status', 'draft-status', 'settings-status']) showStatus(id, $(id).dataset.status);
  renderMailboxPicker();
  renderList();
  renderDetail();
  renderPush();
  renderComposeAttachments();
  renderDiagnostics();
  renderWebhookLog();
  renderImapStatus();
}

async function api(path, options = {}) {
  const response = await request(path, options);
  if (response.type === 'opaqueredirect' || response.status === 401) throw new Error('authentication_required');
  if (response.status === 204) return null;
  const result = await response.json().catch(() => { throw new Error('request_failed'); });
  if (!response.ok) throw new Error(result.error ?? 'request_failed');
  return result;
}

function json(method, body, headers) {
  return { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers } };
}

function showError(id, error) {
  showStatus(id, Object.hasOwn(catalog.en, error.message) ? error.message : 'request_failed');
}

function dateLabel(timestamp, detailed = false) {
  return new Intl.DateTimeFormat(locale, detailed
    ? { dateStyle: 'long', timeStyle: 'short' } : { month: 'short', day: 'numeric' }).format(timestamp);
}

function mailboxList() {
  return session.mailboxes ?? [{ id: 'default', address: session.address, mode: 'cloudflare', aliases: [] }];
}

function activeMailbox(id = mailboxId) {
  return mailboxList().find(box => box.id === id) ?? mailboxList()[0];
}

function option(value) {
  const element = node('option', '', value);
  element.value = value;
  return element;
}

function renderMailboxPicker() {
  const picker = $('mailbox-picker');
  const boxes = mailboxList();
  const entries = boxes.map(box => {
    const entry = option(box.address ?? '');
    entry.value = box.id;
    return entry;
  });
  if (boxes.length > 1) {
    const unified = option(t('allMailboxes'));
    unified.value = allMailboxes;
    entries.unshift(unified);
  }
  picker.replaceChildren(...entries);
  picker.value = mailboxId;
  picker.hidden = boxes.length < 2;
  $('mailbox').hidden = boxes.length > 1;
  $('mailbox').textContent = activeMailbox().address ?? '';
  renderImportMailbox();
}

function renderImportMailbox() {
  const picker = $('import-mailbox');
  const previous = picker.value;
  const boxes = mailboxList();
  picker.replaceChildren(...boxes.map(box => {
    const entry = option(box.address ?? '');
    entry.value = box.id;
    return entry;
  }));
  picker.value = boxes.some(box => box.id === previous) ? previous : activeMailbox().id;
  $('import-mailbox-label').hidden = mailboxId !== allMailboxes;
}

function renderImapStatus() {
  const status = $('sync-status');
  status.hidden = mailboxId === allMailboxes || activeMailbox().mode !== 'imap-smtp';
  if (status.hidden) return;
  if (!imapStatus) status.textContent = t('syncNotRun');
  else {
    status.textContent = t(imapStatus.state === 'failed' ? 'syncFailed' : 'syncCompleted')
      .replace('{date}', dateLabel(imapStatus.checked_at, true))
      .replace('{count}', imapStatus.remaining);
  }
}

async function loadImapStatus() {
  const current = ++statusGeneration;
  imapStatus = null;
  renderImapStatus();
  if (mailboxId === allMailboxes || activeMailbox().mode !== 'imap-smtp') return;
  const summary = await api('/connectors/imap?mailbox=' + encodeURIComponent(mailboxId)).catch(() => null);
  if (current !== statusGeneration) return;
  imapStatus = summary?.status;
  renderImapStatus();
}

$('mailbox-picker').addEventListener('change', event => {
  mailboxId = event.currentTarget.value;
  renderImportMailbox();
  changeFolder(folder);
  void loadImapStatus();
});

function renderList() {
  $('folder-title').textContent = t(folder);
  for (const control of $('folders').querySelectorAll('button')) {
    if (control.dataset.folder === folder) control.setAttribute('aria-current', 'page');
    else control.removeAttribute('aria-current');
  }
  const focusedId = document.activeElement?.closest('.mail-row')?.dataset.id;
  const rows = items.map(item => {
    const row = node('button', 'mail-row');
    row.dataset.id = item.id;
    if (item.id === opened?.id) row.setAttribute('aria-current', 'true');
    const dot = node('span', item.is_read ? '' : 'dot');
    if (!item.is_read) dot.setAttribute('aria-label', t('unread'));
    row.append(dot, node('strong', '', item.direction === 'received' ? item.sender : item.recipient),
      node('time', '', dateLabel(item.received_at)),
      node('span', 'line subject', item.subject || t('noSubject')),
      node('span', 'line snippet', item.preview));
    if (mailboxId === allMailboxes) row.append(node('span', 'line snippet mailbox-source', activeMailbox(item.mailbox_id).address));
    row.addEventListener('click', () => item.direction === 'draft' ? openSavedDraft(item.id) : openMessage(item.id, true));
    return row;
  });
  $('messages').replaceChildren(...(rows.length ? rows
    : [node('p', 'list-empty', t(listStatus || ($('search').value.trim() ? 'noResults' : 'empty')))]));
  $('more').hidden = !cursor;
  if (focusedId) rows.find(row => row.dataset.id === focusedId)?.focus();
}

async function loadList(append = false) {
  const current = ++requestNumber;
  const query = new URLSearchParams({ folder, mailbox: mailboxId, q: $('search').value.trim() });
  if (append && cursor) query.set('cursor', cursor);
  $('more').disabled = true;
  try {
    const drafts = folder === 'drafts';
    const result = await api((drafts ? '/drafts?' : '/messages?') + query);
    if (current !== requestNumber) return;
    const loaded = drafts
      ? result.items.map(item => ({ ...item, direction: 'draft', received_at: item.updated_at, is_read: 1 }))
      : result.items;
    items = append ? [...items, ...loaded] : loaded;
    cursor = result.cursor;
    listStatus = '';
    if (!drafts) $('unread').textContent = result.unread || '';
    renderList();
  } catch (error) {
    if (current !== requestNumber) return;
    if (!items.length) listStatus = '';
    renderList();
    showError('notice', error);
  } finally {
    if (current === requestNumber) $('more').disabled = false;
  }
}

function link(label, url) {
  const control = node('a', 'quiet', label);
  control.href = url;
  return control;
}

function closeMessage() {
  const previousId = opened?.id;
  detailNumber++;
  opened = null;
  conversation = [];
  readerMode = 'text';
  remoteImages = false;
  document.body.classList.remove('reading');
  const url = new URL(location.href);
  if (url.searchParams.has('message')) {
    url.searchParams.delete('message');
    history.replaceState(null, '', url);
  }
  renderDetail();
  renderList();
  $('messages').querySelector(`[data-id="${previousId}"]`)?.focus();
}

function renderDetail() {
  if (!opened) {
    const empty = node('div', 'empty');
    const icon = node('img');
    icon.src = './icon-192.png';
    icon.alt = '';
    empty.append(icon, node('h2', '', t('pick')));
    $('reader').replaceChildren(empty);
    return;
  }
  const message = opened;
  const path = apiRoot + '/messages/' + message.id;
  const detail = node('div', 'message-detail');
  const actions = node('div', 'actions');
  actions.append(button('back', closeMessage, 'quiet back'));
  if (message.direction === 'received' && message.reply_to) actions.append(button('reply', () => openCompose(message)));
  actions.append(button(message.is_read ? 'markUnread' : 'markRead', () => updateMessage({ read: !message.is_read })));
  const home = message.direction === 'received' ? 'inbox' : 'sent';
  if (message.folder !== 'archive') actions.append(button('moveArchive', () => updateMessage({ folder: 'archive' })));
  if (message.folder !== 'trash') actions.append(button('moveTrash', () => updateMessage({ folder: 'trash' })));
  if (message.folder !== home) actions.append(button('restore', () => updateMessage({ folder: home })));
  if (!demoMode) actions.append(link(t('download'), path + '/raw'));
  const metadata = node('div', 'message-meta');
  metadata.append(node('span', '', t('from') + ' · ' + message.sender),
    node('span', '', t('to') + ' · ' + message.recipient), node('time', '', dateLabel(message.received_at, true)));
  const title = node('h2', '', message.subject || t('noSubject'));
  title.tabIndex = -1;
  detail.append(actions, title);
  if (conversation.length > 1) {
    const thread = node('section', 'conversation');
    thread.append(node('h3', '', t('conversation')));
    const list = node('ul');
    for (const item of conversation) {
      if (item.id === message.id) continue;
      const entry = node('li');
      const jump = node('button', 'quiet', (item.subject || t('noSubject')) + ' · ' + item.sender);
      jump.type = 'button';
      jump.addEventListener('click', () => openMessage(item.id, true));
      entry.append(jump);
      list.append(entry);
    }
    thread.append(list);
    detail.append(thread);
  }
  detail.append(metadata);
  if (!demoMode && message.direction === 'received') {
    const readerActions = node('div', 'actions reader-actions');
    readerActions.append(button(readerMode === 'html' ? 'viewText' : 'viewHtml', () => {
      readerMode = readerMode === 'html' ? 'text' : 'html';
      remoteImages = false;
      renderDetail();
      $('reader').querySelector('.reader-actions button')?.focus();
    }));
    if (readerMode === 'html') {
      readerActions.append(button(remoteImages ? 'blockImages' : 'loadImages', () => {
        remoteImages = !remoteImages;
        renderDetail();
        $('reader').querySelectorAll('.reader-actions button')[1]?.focus();
      }));
    }
    detail.append(readerActions);
  }
  if (readerMode === 'html' && message.direction === 'received') {
    const frame = node('iframe', 'message-html');
    frame.title = t('viewHtml');
    frame.src = path + '/html' + (remoteImages ? '?images=1' : '');
    frame.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
    frame.referrerPolicy = 'no-referrer';
    detail.append(frame);
  } else detail.append(node('p', 'message-body', message.body));
  if (message.attachments.length) {
    const attachments = node('div', 'actions');
    attachments.setAttribute('aria-label', t('attachments'));
    for (const part of message.attachments) attachments.append(link(part.name, path + '/attachments/' + part.index));
    detail.append(attachments);
  }
  $('reader').replaceChildren(detail);
}

async function openMessage(id, focus = false) {
  const current = ++detailNumber;
  showStatus('notice');
  try {
    const [message, thread] = await Promise.all([
      api('/messages/' + id), api('/messages/' + id + '/thread').catch(() => null),
    ]);
    if (current !== detailNumber) return;
    if (mailboxId !== allMailboxes && message.mailbox_id && message.mailbox_id !== mailboxId && mailboxList().some(box => box.id === message.mailbox_id)) {
      mailboxId = message.mailbox_id;
      renderMailboxPicker();
      void loadList();
      void loadImapStatus();
    }
    if (opened?.id !== message.id) {
      readerMode = 'text';
      remoteImages = false;
    }
    opened = message;
    conversation = thread?.items ?? [];
    document.body.classList.add('reading');
    renderList();
    renderDetail();
    if (focus) $('reader').querySelector('h2')?.focus();
    if (!opened.is_read) await updateMessage({ read: true });
  } catch (error) {
    if (current === detailNumber) showError('notice', error);
  }
}

async function updateMessage(change) {
  const id = opened?.id;
  if (!id) return;
  try {
    await api('/messages/' + id, json('PATCH', change));
    if (opened?.id === id) {
      if (change.folder && change.folder !== folder) closeMessage();
      else {
        if (change.read !== undefined) opened.is_read = Number(change.read);
        const keepHeading = document.activeElement === $('reader').querySelector('h2');
        renderDetail();
        if (keepHeading) $('reader').querySelector('h2')?.focus();
      }
    }
    await loadList();
  } catch (error) {
    showError('notice', error);
  }
}

function changeFolder(next) {
  closeMessage();
  folder = next;
  items = [];
  cursor = null;
  $('search').value = '';
  listStatus = 'loading';
  showStatus('notice');
  renderList();
  void loadList();
}

function renderComposeAttachments() {
  $('attachment-limits').textContent = t('attachmentLimits')
    .replace('{count}', maxAttachments).replace('{size}', maxAttachmentMiB);
  const size = new Intl.NumberFormat(locale, { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 1 });
  const list = $('attachment-list');
  list.replaceChildren(...composeFiles.map((file, index) => {
    const item = node('li');
    const remove = button('removeFile', () => {
      if (sending) return;
      setComposeFiles(composeFiles.filter((_, position) => position !== index));
      (list.children[Math.min(index, composeFiles.length - 1)]?.querySelector('button') ?? $('compose-files')).focus();
    });
    remove.setAttribute('aria-label', t('removeAttachment').replace('{file}', () => file.name));
    remove.disabled = sending;
    item.append(node('span', '', file.name + ' · ' + size.format(file.size / 1000)), remove);
    return item;
  }));
  list.hidden = !composeFiles.length;
}

function setComposeFiles(files) {
  composeFiles = files;
  attachmentRevision++;
  renderComposeAttachments();
}

$('compose-files').addEventListener('change', event => {
  const input = event.currentTarget;
  const files = [...composeFiles, ...input.files];
  input.value = '';
  if (files.length > maxAttachments || files.reduce((total, file) => total + file.size, 0) > maxAttachmentBytes) {
    return showStatus('send-status', 'attachment_limit');
  }
  if (files.some(file => file.size === 0)) return showStatus('send-status', 'invalid_attachment');
  showStatus('send-status');
  setComposeFiles(files);
});

function draftFields() {
  const fields = $('compose-form').elements;
  return {
    recipient: fields.to.value, subject: fields.subject.value, body: fields.text.value,
    reply_to: replyTo ?? null, mailbox_id: activeDraft.mailboxId, sender: fields.from.value,
  };
}

function persistDraft() {
  clearTimeout(draftTimer);
  const draft = activeDraft;
  if (!draft) return Promise.resolve();
  if (draft.conflicted) return Promise.reject(new Error('draft_conflict'));
  const fields = draftFields();
  const snapshot = JSON.stringify(fields);
  if (!draft.revision && !fields.recipient && !fields.subject && !fields.body) return draft.pending;
  draft.pending = draft.pending.catch(() => {}).then(async () => {
    if (snapshot === draft.saved) return;
    try {
      const saved = await api('/drafts/' + draft.id, json('PUT', { ...fields, revision: draft.revision }));
      draft.revision = saved.revision;
      draft.saved = snapshot;
      if (activeDraft === draft) showStatus('draft-status', 'draftSaved');
    } catch (error) {
      if (error.message === 'draft_conflict') draft.conflicted = true;
      if (activeDraft === draft) showError('draft-status', error);
      throw error;
    }
  });
  return draft.pending;
}

function loadCompose(draft) {
  const form = $('compose-form');
  form.reset();
  setComposeFiles([]);
  submission = null;
  replyTo = draft.reply_to ?? null;
  activeDraft = {
    id: draft.id ?? crypto.randomUUID(),
    revision: draft.revision ?? 0,
    mailboxId: draft.mailbox_id ?? mailboxId,
    saved: null,
    pending: Promise.resolve(),
  };
  form.elements.to.value = draft.recipient ?? '';
  form.elements.subject.value = draft.subject ?? '';
  form.elements.text.value = draft.body ?? '';
  fillComposeMailbox(draft.sender);
  if (draft.revision && draft.sender === form.elements.from.value) activeDraft.saved = JSON.stringify(draftFields());
}

function fillComposeMailbox(sender) {
  const box = activeMailbox(activeDraft.mailboxId);
  const senders = [box.address, ...box.aliases.filter(alias => alias.send).map(alias => alias.address)];
  const fields = $('compose-form').elements;
  fields.from.replaceChildren(...senders.map(option));
  fields.from.value = senders.includes(sender) ? sender : box.address;
  $('compose-from-label').hidden = senders.length < 2 && mailboxList().length < 2;
  const accounts = $('compose-mailbox');
  accounts.replaceChildren(...mailboxList().map(mailbox => {
    const entry = option(mailbox.address);
    entry.value = mailbox.id;
    return entry;
  }));
  accounts.value = box.id;
  $('compose-mailbox-label').hidden = Boolean(replyTo) || mailboxId !== allMailboxes;
}

$('compose-mailbox').addEventListener('change', event => {
  if (!activeDraft || replyTo || sending) return;
  activeDraft.mailboxId = event.currentTarget.value;
  fillComposeMailbox();
  void persistDraft().catch(() => {});
});


function openCompose(message) {
  const context = message?.mailbox_id
    ?? (mailboxId === allMailboxes && activeDraft && !replyTo ? activeDraft.mailboxId : activeMailbox().id);
  if (!activeDraft || activeDraft.mailboxId !== context || replyTo !== (message?.id ?? null)) {
    void persistDraft().catch(() => {});
    loadCompose(message ? {
      reply_to: message.id,
      mailbox_id: context,
      sender: message.recipient,
      recipient: message.reply_to,
      subject: (/^re:/i.test(message.subject) ? message.subject : 'Re: ' + message.subject).slice(0, 240),
    } : { mailbox_id: context });
  }
  showStatus('send-status');
  showStatus('draft-status', activeDraft.conflicted ? 'draft_conflict' : activeDraft.revision ? 'draftSaved' : undefined);
  fillComposeMailbox($('compose-from').value);
  $('compose-dialog').showModal();
  $('compose-form').elements[message ? 'text' : 'to'].focus();
}

async function openSavedDraft(id) {
  try {
    if (activeDraft?.id !== id || activeDraft.conflicted) {
      if (!activeDraft?.conflicted) await persistDraft();
      loadCompose(await api('/drafts/' + id));
    }
    showStatus('send-status');
    showStatus('draft-status', 'draftSaved');
    fillComposeMailbox($('compose-from').value);
    $('compose-dialog').showModal();
    $('compose-form').elements.text.focus();
  } catch (error) {
    showError('notice', error);
  }
}

$('compose-form').addEventListener('input', event => {
  if (!['from', 'to', 'subject', 'text'].includes(event.target.name)) return;
  clearTimeout(draftTimer);
  showStatus('draft-status', 'draftSaving');
  draftTimer = setTimeout(() => void persistDraft().catch(() => {}), 350);
});

$('compose-dialog').addEventListener('close', () => {
  const save = activeDraft?.conflicted ? Promise.resolve() : persistDraft();
  void save.then(() => {
    if (folder === 'drafts') return loadList();
  }).catch(error => showError('notice', error));
});

$('discard-draft').addEventListener('click', async event => {
  const draft = activeDraft;
  if (!draft || sending) return;
  clearTimeout(draftTimer);
  const control = event.currentTarget;
  control.disabled = true;
  try {
    await draft.pending.catch(() => {});
    if (draft.revision) await api('/drafts/' + draft.id + '?revision=' + draft.revision, { method: 'DELETE' });
    activeDraft = null;
    $('compose-dialog').close();
  } catch (error) {
    showError('draft-status', error);
  } finally {
    control.disabled = false;
  }
});

$('compose-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (sending) return;
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  if (replyTo) data.replyTo = replyTo;
  data.mailbox = activeDraft?.mailboxId ?? mailboxId;
  if (!data.text.trim()) return showStatus('send-status', 'invalid_message');
  const submit = form.querySelector('button[type=submit], footer button');
  sending = true;
  for (const field of [form.elements.to, form.elements.subject, form.elements.text]) field.readOnly = true;
  submit.disabled = true;
  $('discard-draft').disabled = true;
  $('compose-files').disabled = true;
  $('compose-from').disabled = true;
  $('compose-mailbox').disabled = true;
  renderComposeAttachments();
  showStatus('send-status', 'loading');
  try {
    await persistDraft();
    if (activeDraft?.revision) {
      data.draftId = activeDraft.id;
      data.draftRevision = activeDraft.revision;
    }
    const fingerprint = JSON.stringify([data, attachmentRevision]);
    if (submission?.fingerprint !== fingerprint) {
      submission = { fingerprint, key: activeDraft?.id ?? crypto.randomUUID() };
    }
    const headers = { 'Idempotency-Key': submission.key };
    let options = json('POST', data, headers);
    if (composeFiles.length) {
      const body = new FormData();
      for (const [key, value] of Object.entries(data)) body.set(key, value);
      for (const file of composeFiles) body.append('attachments', file);
      options = { method: 'POST', body, headers };
    }
    await api('/send', options);
    form.reset();
    setComposeFiles([]);
    submission = null;
    replyTo = undefined;
    activeDraft = null;
    $('compose-dialog').close();
    if (folder === 'sent') await loadList();
    if (data.replyTo && opened?.id === data.replyTo) {
      const id = opened.id;
      const thread = await api('/messages/' + id + '/thread').catch(() => null);
      if (thread && opened?.id === id) {
        conversation = thread.items;
        renderDetail();
      }
    }
    showStatus('notice', demoMode ? 'demoSent' : 'sentAccepted');
  } catch (error) {
    showError('send-status', error);
  } finally {
    sending = false;
    for (const field of [form.elements.to, form.elements.subject, form.elements.text]) field.readOnly = false;
    submit.disabled = false;
    $('discard-draft').disabled = false;
    $('compose-files').disabled = false;
    $('compose-from').disabled = false;
    $('compose-mailbox').disabled = false;
    renderComposeAttachments();
  }
});

const pushAvailable = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
function renderPush() {
  const available = pushAvailable();
  $('push-help').textContent = t(!available ? 'pushUnsupported' : !session.pushKey ? 'pushUnconfigured' : 'pushHelp');
  $('push-toggle').textContent = t(subscription ? 'disablePush' : 'enablePush');
  $('push-toggle').hidden = !available || !session.pushKey || !registration;
  $('push-test').hidden = $('push-toggle').hidden || !subscription;
}

function keyBytes(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0));
}

$('push-toggle').addEventListener('click', async event => {
  const toggle = event.currentTarget;
  toggle.disabled = true;
  showStatus('settings-status');
  try {
    if (subscription) {
      await api('/push/unsubscribe', json('POST', subscription));
      await subscription.unsubscribe();
      subscription = null;
    } else {
      if (await Notification.requestPermission() !== 'granted') return showStatus('settings-status', 'pushDenied');
      const candidate = await registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: keyBytes(session.pushKey),
      });
      try { await api('/push/subscribe', json('POST', candidate)); }
      catch (error) { await candidate.unsubscribe(); throw error; }
      subscription = candidate;
    }
  } catch (error) {
    showError('settings-status', error);
  } finally {
    toggle.disabled = false;
    renderPush();
  }
});

$('push-test').addEventListener('click', async event => {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    await api('/push/test', json('POST', subscription));
    showStatus('settings-status', 'testAccepted');
  } catch (error) { showError('settings-status', error); }
  finally { control.disabled = false; }
});

function renderDiagnostics() {
  const list = $('diagnostic-results');
  list.hidden = !diagnostics;
  if (!diagnostics) return;
  list.replaceChildren(...Object.entries(diagnostics).map(([key, ready]) =>
    node('li', '', t('check_' + key) + ' · ' + t(ready ? 'checkReady' : 'checkNeedsAttention'))));
}

$('check-deployment').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  showStatus('settings-status', 'loading');
  try {
    diagnostics = await api('/diagnostics');
    showStatus('settings-status');
  } catch (error) {
    diagnostics = null;
    showError('settings-status', error);
  } finally {
    renderDiagnostics();
    button.disabled = false;
  }
});

function renderWebhookLog() {
  const list = $('webhook-results');
  list.hidden = !webhookDeliveries;
  if (!webhookDeliveries) return;
  if (!webhookDeliveries.length) {
    list.replaceChildren(node('li', '', t('noWebhooks')));
    return;
  }
  list.replaceChildren(...webhookDeliveries.map(item => {
    const row = node('li');
    const details = node('details');
    const title = node('summary', '', item.endpoint_id + ' · ' + t('delivery_' + item.status) +
      ' · ' + dateLabel(item.updated_at, true));
    details.append(title);
    details.addEventListener('toggle', async () => {
      if (!details.open || details.children.length > 1) return;
      try {
        const { attempts } = await api('/webhooks/deliveries/' + encodeURIComponent(item.id));
        if (details.children.length > 1) return;
        if (!attempts.length) details.append(node('p', '', t('noAttempts')));
        else {
          const entries = node('ol');
          entries.append(...attempts.map(attempt => node('li', '',
            t('attempt_' + attempt.outcome) + (attempt.http_status ? ' · HTTP ' + attempt.http_status : '') +
            ' · ' + dateLabel(attempt.attempted_at, true))));
          details.append(entries);
        }
      } catch {
        showStatus('settings-status', 'request_failed');
      }
    });
    row.append(details);
    return row;
  }));
}

$('load-webhooks').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const { items } = await api('/webhooks/deliveries');
    webhookDeliveries = items;
    renderWebhookLog();
    showStatus('settings-status');
  } catch (error) {
    showError('settings-status', error);
  } finally {
    button.disabled = false;
  }
});

$('import-button').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async event => {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  const from = prompt(t('envelope'), '');
  if (!from?.trim()) return;
  $('import-button').disabled = true;
  showStatus('settings-status', 'loading');
  try {
    const result = await api('/import', { method: 'POST', body: file,
      headers: { 'Content-Type': 'message/rfc822', 'X-Envelope-From': from.trim(), 'X-Mailbox': mailboxId === allMailboxes ? $('import-mailbox').value : activeMailbox().id } });
    showStatus('settings-status', result.created ? 'imported' : 'alreadyImported');
    if (folder === 'inbox') await loadList();
  } catch (error) { showError('settings-status', error); }
  finally { $('import-button').disabled = false; }
});

$('folders').addEventListener('click', event => {
  const control = event.target.closest('[data-folder]');
  if (control) changeFolder(control.dataset.folder);
});
$('compose').addEventListener('click', () => openCompose());
$('refresh').addEventListener('click', () => { showStatus('notice'); void loadList(); void loadImapStatus(); });
$('more').addEventListener('click', () => loadList(true));
$('preferences').addEventListener('click', () => $('settings-dialog').showModal());

let searchTimer;
$('search').addEventListener('input', () => {
  requestNumber++;
  cursor = null;
  $('more').hidden = true;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadList(), 180);
});

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('[data-close]').addEventListener('click', () => {
    if (dialog.id !== 'compose-dialog' || !sending) dialog.close();
  });
  dialog.addEventListener('cancel', event => {
    if (dialog.id === 'compose-dialog' && sending) event.preventDefault();
  });
}
$('language').addEventListener('change', event => {
  locale = event.currentTarget.value;
  try { localStorage.setItem('justmail-language', locale); } catch { /* Optional preference. */ }
  applyLocale();
});

async function start() {
  $('demo-banner').hidden = !demoMode;
  if (demoMode) document.querySelectorAll('[data-live-only]').forEach(element => { element.hidden = true; });
  applyLocale();
  try {
    session = await api('/session');
    if (mailboxList().length > 1) mailboxId = allMailboxes;
    renderMailboxPicker();
    $('compose').disabled = false;
    void loadImapStatus();
    await loadList();
    const target = new URL(location.href).searchParams.get('message');
    if (/^[a-f0-9]{64}$/.test(target ?? '')) void openMessage(target);
    else if (demoMode && items.length && matchMedia('(min-width: 721px)').matches) void openMessage(items[0].id);
  } catch (error) {
    listStatus = '';
    renderList();
    showError('notice', error);
  }

  if (!demoMode && 'serviceWorker' in navigator && session.address) {
    try {
      await navigator.serviceWorker.register('/sw.js');
      registration = await navigator.serviceWorker.ready;
      if (pushAvailable()) subscription = await registration.pushManager.getSubscription();
    } catch { /* The web inbox remains usable independently of the service worker. */ }
    renderPush();
  }
}

void start();
