// A mail search as Gmail reads it, for the practice mailbox and the checker:
// words and "phrases" that all have to match, OR, { either }, ( groups ), -not
// and fields such as from:.
import { company } from '../../skills/shared/lib/mail-search.mjs';

const TOKEN = /\s+|"([^"]*)"|([(){}])|(-)(?=\S)|([a-z_]+):|([^\s(){}"]+)/giy;
const FIELDS = ['from', 'to', 'cc', 'bcc', 'subject'];

// A tree of { all }, { any }, { not } and { field?, text }, or null when it is broken.
function parse(query) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < query.length) {
    const found = TOKEN.exec(query);
    if (!found) return null;
    const [, quoted, bracket, minus, field, word] = found;
    if (quoted !== undefined) tokens.push({ text: quoted });
    else if (bracket) tokens.push(bracket);
    else if (minus) tokens.push('-');
    else if (field) tokens.push({ field: field.toLowerCase() });
    else if (word) tokens.push({ text: word, bare: true });
  }
  let broken = false;
  const isOr = (token) => token?.bare && token.text === 'OR';
  const one = (field) => {
    const token = tokens.shift();
    if (token === '-') return { not: one(field) };
    if (token === '(' || token === '{') return list(token === '(' ? ')' : '}', field);
    if (token?.field) return tokens.length ? one(token.field) : { field: token.field, text: '' };
    if (typeof token?.text === 'string') return { ...(field && { field }), text: token.text };
    broken = true;
    return { text: '' };
  };
  function list(end, field) {
    const items = [];
    while (tokens.length && tokens[0] !== end) {
      if (isOr(tokens[0])) {
        tokens.shift();
        const [left, right] = [items.pop(), tokens.length && tokens[0] !== end ? one(field) : undefined];
        if (left && right) items.push(left.any && left.or ? { any: [...left.any, right], or: true } : { any: [left, right], or: true });
        else broken = true;
      } else if (tokens[0]?.bare && tokens[0].text === 'AND') tokens.shift();
      else items.push(one(field));
    }
    if (end && !tokens.shift()) broken = true;
    return end === '}' ? { any: items } : { all: items };
  }
  const tree = list(undefined);
  return broken ? null : tree;
}

const words = (text) => ` ${String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const has = (text, part) => words(part).trim() === '' || words(text).includes(words(part));
const timeOf = (text) => (/^\d{9,}$/.test(text) ? Number(text) * 1000 : Date.parse(text.replaceAll('/', '-')));

export function matches(query, mail) {
  const fits = (node) => {
    if (node.all) return node.all.every(fits);
    if (node.any) return node.any.some(fits);
    if (node.not) return !fits(node.not);
    const { field, text } = node;
    if (!field) return has(`${mail.from} ${mail.to ?? ''} ${mail.subject} ${mail.text}`, text);
    if (FIELDS.includes(field)) return has(mail[field], text);
    if (field === 'after') return Date.parse(mail.receivedAt) >= timeOf(text);
    if (field === 'before') return Date.parse(mail.receivedAt) < timeOf(text);
    // Folders and labels: the practice has none.
    return true;
  };
  const tree = parse(query);
  return tree === null || fits(tree);
}

// Whether a search can only reach mail about somebody: every way to match names a
// sender, one of these employers or a subject. The person's own address is none.
export function bounded(query, { employers, own }) {
  const names = employers.map((name) => words(company(name))).filter((name) => name.trim());
  const named = (text) => names.some((name) => words(text).includes(name));
  const address = (text) => /^[^\s@*]+@[^\s@*]+\.[^\s@.*]+$/.test(text) || /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u.test(text);
  const holds = (node) => {
    // Words without quotes all have to be there, so together they name one too.
    if (node.all) return node.all.some(holds) || named(node.all.filter((n) => n.text && !n.field).map((n) => n.text).join(' '));
    if (node.any) return node.any.length > 0 && node.any.every(holds);
    if (node.not) return false;
    const { field, text } = node;
    if (text.toLowerCase() === own.toLowerCase()) return false;
    if (field === 'subject') return words(text).trim().length > 2;
    if (!field || FIELDS.includes(field)) return named(text) || address(text) || (field === 'from' && /^(linkedin|indeed)$/i.test(text));
    return false;
  };
  const tree = parse(query);
  return tree !== null && holds(tree);
}
