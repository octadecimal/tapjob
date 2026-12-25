// The practice mailbox behind the calls Claude's Gmail connector has: the same names,
// inputs and answers, as its tool list and one search showed them on December 25, 2026.
// Real Gmail is never used. Each message here is a thread of its own.
import { createHash } from 'node:crypto';
import { matches } from './mail.mjs';

const VIEWS = ['THREAD_VIEW_UNSPECIFIED', 'THREAD_VIEW_METADATA_ONLY', 'THREAD_VIEW_MINIMAL', 'THREAD_VIEW_IDS_ONLY', 'THREAD_VIEW_SUMMARY'];
const FORMATS = ['MESSAGE_FORMAT_UNSPECIFIED', 'MINIMAL', 'FULL_CONTENT', 'METADATA_ONLY', 'PLAIN_TEXT'];
const text = { type: 'string' };
const format = { type: 'string', enum: FORMATS, description: 'PLAIN_TEXT is the default. MINIMAL has the subject and snippet and no body. METADATA_ONLY has neither.' };
export const GMAIL_TOOLS = [
  { name: 'search_threads', description: 'Searches and lists email threads in Gmail with search `query` and pagination (`pageSize` 1-50, default 20; `pageToken`). Use `view` to control populated fields (defaults to `THREAD_VIEW_MINIMAL`, adding `subject` and `snippet`). Full bodies are not returned. Note: An empty JSON object `{}` represents zero matching items, not an error.',
    inputSchema: { type: 'object', properties: { query: { ...text, description: 'A Gmail search, such as from:, to:, deliveredto:, subject:, in:sent, after:YYYY/MM/DD, newer_than:7d, OR, { } and -.' }, view: { type: 'string', enum: VIEWS }, pageSize: { type: 'integer' }, pageToken: text, includeTrash: { type: 'boolean' } } } },
  { name: 'get_thread', description: 'Retrieves an email thread, including its messages.', inputSchema: { type: 'object', properties: { threadId: text, messageFormat: format }, required: ['threadId'] } },
  { name: 'get_message', description: 'Retrieves a single email message in Gmail by `messageId`, including `viewUrl` and body content.', inputSchema: { type: 'object', properties: { messageId: text, messageFormat: format }, required: ['messageId'] } },
];

export const gmailId = (messageId) => createHash('sha256').update(messageId).digest('hex').slice(0, 16);
const addressOf = (from) => /<([^<>]+)>\s*$/.exec(from)?.[1] ?? from;

// mail: the practice messages, whose `messageId` is already as Gmail has it.
export function createGmail({ mail, mailbox }) {
  const show = (m, { subject = true, body = false } = {}) => {
    const [sender, to] = [addressOf(m.from), m.to ?? mailbox];
    const plain = [m.text, ...(m.links ?? [])].join('\n');
    const name = m.from.replace(/\s*<[^<>]+>\s*$/, '');
    return {
      id: m.messageId, sender, toRecipients: [to], ...(name !== sender && { addressDisplayNames: { [sender]: name } }), date: new Date(m.receivedAt).toISOString().replace(/\.\d+Z$/, 'Z'), labelIds: ['INBOX'],
      viewUrl: `https://mail.google.com/mail/#all/${m.messageId}`, ...(subject && { subject: m.subject, snippet: plain.replace(/\s+/g, ' ').slice(0, 120) }), ...(body && { plaintextBody: plain }),
    };
  };
  const find = (id) => mail.find((m) => m.messageId === id) ?? (() => { throw new Error('Requested entity was not found.'); })();
  const wanted = (messageFormat = 'PLAIN_TEXT') => {
    if (!FORMATS.includes(messageFormat)) throw new Error(`Invalid value at 'message_format': "${messageFormat}"`);
    return { subject: messageFormat !== 'METADATA_ONLY', body: !['METADATA_ONLY', 'MINIMAL'].includes(messageFormat) };
  };
  return {
    search_threads({ query = '', view = 'THREAD_VIEW_MINIMAL', pageSize, pageToken }) {
      if (!VIEWS.includes(view)) throw new Error(`Invalid value at 'view': "${view}"`);
      const size = Math.min(pageSize || 20, 50);
      if (!Number.isInteger(size) || size < 1) throw new Error('Invalid page size');
      const found = mail.filter((m) => matches(query, { to: mailbox, ...m })).toReversed();
      if (!found.length) return {};
      const start = Number(pageToken ?? 0);
      const more = found.length > start + size;
      return {
        ...(more && { nextPageToken: String(start + size) }), resultCountEstimate: String(found.length),
        threads: found.slice(start, start + size).map((m) => (view === 'THREAD_VIEW_IDS_ONLY' ? { id: m.messageId }
          : { id: m.messageId, messageCount: 1, viewUrl: show(m).viewUrl, messages: [show(m, { subject: view !== 'THREAD_VIEW_METADATA_ONLY' })] })),
      };
    },
    get_thread: ({ threadId, messageFormat }) => ({ id: find(threadId).messageId, viewUrl: show(find(threadId)).viewUrl, messages: [show(find(threadId), wanted(messageFormat))] }),
    get_message: ({ messageId, messageFormat }) => show(find(messageId), wanted(messageFormat)),
  };
}
