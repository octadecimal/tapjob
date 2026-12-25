// A list that does not say to a script what is chosen in it. After a choice the reading
// has in `near` the lines that are new in that field's own part of the page, and in
// `chose` how often it was chosen from. Whoever looks at the page says in `shown` what
// the list shows now, or '' for nothing. It counts when it is one of those lines and
// speaks of one option alone.
import { isObject } from './values.mjs';

const plain = (said) => String(said ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}+]+/gu, ' ').replace(/\+ (?=\d)/g, '+').trim();
const has = (line, said) => ` ${line} `.includes(` ${said} `);

export const isMute = (f) => isObject(f) && f.visible !== false && f.secret !== true && !f.value && Array.isArray(f.near) && f.near.length > 0;
export const lacksShown = (fields) => fields.filter((f) => isMute(f) && typeof f.shown !== 'string');

// The option it shows, or null.
export function optionShown(f) {
  const said = plain(f.shown);
  const options = [...new Set(f.options ?? f.offers ?? [])];
  // Closed it shows no more than "+1", which several countries have. The row that is marked
  // in the opened list says which.
  if (f.rows) {
    const rows = options.filter((one) => plain(one) === said);
    return rows.length === 1 && f.near.some((line) => has(said, plain(line))) ? rows[0] : null;
  }
  const lines = f.near.map(plain).filter((line) => said && has(line, said));
  const same = options.filter((one) => plain(one) === said);
  const fits = same.length ? same : options.filter((one) => has(plain(one), said));
  if (!lines.length || fits.length !== 1) return null;
  // Not when the line has the name of another option, such as "Not a veteran" for "A veteran".
  const other = (line) => options.some((one) => one !== fits[0] && plain(one) && has(line, plain(one)) && !has(plain(fits[0]), plain(one)));
  // Nor when it is cut short and may be a longer one.
  const cut = f.near.filter((line) => /(\u2026|\.{3})\s*$/.test(line)).map(plain);
  const longer = (line) => cut.includes(line) && options.some((one) => one !== fits[0] && plain(one).startsWith(line));
  return lines.some((line) => !other(line) && !longer(line)) ? fits[0] : null;
}
export const withShown = (fields) => fields.map((f) => {
  const option = isMute(f) ? optionShown(f) : null;
  return option === null ? f : { ...f, value: option };
});
const names = (fields) => fields.map((f) => `"${String(f.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || f.key}"`).join(', ').slice(0, 400);
export const askShown = (fields) => {
  const [rows, rest] = [fields.filter((f) => f.rows), fields.filter((f) => !f.rows)];
  return [
    rest.length && `Look at the page and say in \`shown\` what these lists show now, in the words of the page, or "" for nothing: ${names(rest)}`,
    rows.length && `Open these lists once and say in \`shown\` which row is marked as chosen, in its own words, or "" when none is: ${names(rows)}`,
  ].filter(Boolean).join('. ');
};
