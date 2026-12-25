// Rules for application email: the recorded mail check, the exact message and
// the daily limit.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDate, isTime, isObject } from '../../../shared/lib/values.mjs';
import { sha256 } from '../../../shared/lib/digest.mjs';
import { DISPATCHED } from '../../../shared/lib/states.mjs';

export const DAILY_MAIL_LIMIT = 25;
export const MAIL_CHECK = '.tapjob/mail-check.json';

// The person's own calendar day.
export function localDay(time, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(time));
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// Emails that count against `day`: every reservation, however it ended, and any
// dispatched email without one, even if it failed. Only an abort before sending clears mailDay.
// proofs adds what this machine recorded, in case the Sheet lost it.
export function mailUsed({ store, proofs, day, except }) {
  const { timeZone } = store.profile;
  const used = new Set();
  for (const row of store.applications) {
    const sentThen = row.channel === 'email' && row.attemptedAt && [...DISPATCHED, 'failed'].includes(row.state) && localDay(row.attemptedAt, timeZone) === day;
    if (row.mailDay === day || sentThen) used.add(row.applicationId);
  }
  for (const { applicationId, pending, mayHaveActed } of proofs) {
    if (mayHaveActed && pending?.mailDay && (pending.mailDay === day || localDay(pending.at, timeZone) === day)) used.add(applicationId);
  }
  used.delete(except);
  return used.size;
}

// Employer mail stays off until the separately approved mail check (plan slice
// 8b) has passed for this account, machine and mail path. That check is the
// only thing that may write this record. Nothing here creates it.
export function checkMailReady(root, { account, deviceId, path, session }) {
  if (session) return { ok: false, reason: 'Email applications are off in Claude Code, which does not show the account it would send from.' };
  const off = { ok: false, reason: 'Email applications are off. The mail check for this account has not been recorded.' };
  let record;
  try {
    record = JSON.parse(readFileSync(join(root, MAIL_CHECK), 'utf8'));
  } catch {
    return off;
  }
  const passed = isObject(record) && record.checkVersion === 1 && record.check === 'tapjob-skills/8b' && record.result === 'passed'
    && isTime(record.checkedAt) && record.account === account && record.deviceId === deviceId && Boolean(path) && record.path === path;
  return passed ? { ok: true } : off;
}

export const isAddress = (v) => typeof v === 'string' && /^[^\s@,;:<>()[\]"\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v);

const KEYS = ['from', 'to', 'cc', 'bcc', 'subject', 'body', 'attachments'];
const same = (a, b) => a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

// The message about to be sent must be the one that was prepared: one sender,
// one recipient, the prepared subject and body, and the prepared files.
export function checkMessage(message, manifest) {
  const no = (reason) => ({ ok: false, reason });
  if (!isObject(message)) return no('The message to send was not shown.');
  if (Object.keys(message).some((k) => !KEYS.includes(k))) return no('The message has a part that was not prepared.');
  if (message.from !== manifest.account) return no('The sender is not the application address.');
  if (!isAddress(manifest.destination) || !Array.isArray(message.to) || !same(message.to, [manifest.destination])) return no('The recipient is not the one in the posting.');
  if (message.cc?.length || message.bcc?.length) return no('The message has another recipient.');
  // Preparation lists exactly these three fields for an email.
  const parts = { Recipient: message.to[0], Subject: message.subject, Body: message.body };
  if (!same(manifest.fields.map((f) => f.name), Object.keys(parts))) return no('The manifest does not describe one email.');
  for (const { name, digest } of manifest.fields) {
    if (typeof parts[name] !== 'string' || !parts[name] || sha256(parts[name]) !== digest) return no(`The ${name.toLowerCase()} is not the prepared one.`);
  }
  if (!Array.isArray(message.attachments) || !same(message.attachments, manifest.attachments.map((a) => a.path))) return no('The attachments are not the prepared ones.');
  return { ok: true };
}

// What the Sent mailbox shows for this message, read back after sending.
export function checkSent(sent, pending) {
  return isObject(sent) && typeof sent.messageId === 'string' && sent.messageId.trim() !== '' && sent.from === pending.account
    && Array.isArray(sent.to) && same(sent.to, [pending.destination]) && !sent.cc?.length && !sent.bcc?.length
    && isTime(sent.sentAt) && Date.parse(sent.sentAt) >= Math.floor(Date.parse(pending.at) / 1000) * 1000;
}

export const nextDay = (day) => {
  if (!isDate(day)) throw new Error('Not a day.');
  return new Date(Date.parse(`${day}T00:00Z`) + 24 * 3600000).toISOString().slice(0, 10);
};
