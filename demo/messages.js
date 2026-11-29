export const mailboxes = [
  { id: 'default', address: 'hello@example.com', mode: 'cloudflare', aliases: [] },
  { id: 'team', address: 'studio@example.com', mode: 'cloudflare', aliases: [
    { address: 'notes@example.com', send: true },
  ] },
];

const at = hours => Date.now() - hours * 3_600_000;
const sample = (number, { name, from, subject, body, hours, mailbox = 'default', to, folder = 'inbox', read = true, thread }) => {
  const id = number.toString(16).padStart(64, '0');
  return {
    id, sender: name, reply_to: from && from + '@example.com', subject, body, preview: body.split('\n')[0],
    mailbox_id: mailbox, recipient: to ?? mailboxes.find(box => box.id === mailbox).address,
    received_at: at(hours), is_read: Number(read), direction: folder === 'sent' ? 'sent' : 'received', folder,
    attachments: [], thread_id: thread?.toString(16).padStart(64, '0') ?? id,
  };
};

export const messages = [
  sample(1, {
    name: 'Sam Altman', from: 'sam', subject: 'A calmer inbox', hours: 1, read: false,
    body: 'What if the first ten minutes of the day belonged to you again?\n\nMy vote for the next version: find any old email in one search, and make the important new ones easy to spot.\n\nThe inbox I want to open tomorrow is the one I can close today.',
  }),
  sample(2, {
    name: 'Dario Amodei', from: 'dario', subject: 'Notes on the privacy defaults', hours: 5, read: false,
    mailbox: 'team', to: 'notes@example.com',
    body: 'A few things I would check before calling it ready.\n\n• Lock-screen notifications leave out message content.\n• Remote images wait until the reader chooses to load them.\n• Your mail leaves with you when you export it.\n\nThese are the details I notice after a week of using something.',
  }),
  sample(3, {
    name: 'Tibo', from: 'tibo', subject: 'Friday build notes', hours: 23, read: false, mailbox: 'team',
    body: 'Tried the new inbox with a personal address and a studio address.\n\nSeeing both in one list is handy. I especially liked that replying to studio mail keeps the studio address for the reply.\n\nNext up: try it on a phone over a spotty connection.',
  }),
  sample(4, {
    name: 'Theo', from: 'theo', subject: 'Re: What should the quickstart answer?', hours: 31, thread: 7,
    body: 'Can I get from the README to my first email without opening six tabs?\n\nGive me the shortest supported path first. If I already have a mailbox, show me how to keep it and connect with IMAP + SMTP. Put the advanced settings below that.',
  }),
  sample(5, {
    name: 'Studio calendar', from: 'calendar', subject: 'Demo review · Thursday', hours: 47, mailbox: 'team',
    body: 'Twenty minutes to try the mobile inbox together.\n\nBring one thing that worked and one thing that cost an extra tap.',
  }),
  sample(6, {
    name: 'Notebook', from: 'notebook', subject: 'The parts worth keeping', hours: 74, folder: 'archive',
    body: 'A single search. A drafts folder that remembers where you left off. A clean way to export your mail.',
  }),
  sample(7, {
    name: 'hello@example.com', to: 'theo@example.com', subject: 'What should the quickstart answer?', hours: 52, folder: 'sent',
    body: 'I am rewriting the setup guide. What would you want it to answer in the first minute?',
  }),
];
