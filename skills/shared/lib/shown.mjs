// A list that does not say to a script what is chosen in it. After a choice the reading
// has in `near` the lines that are new in that field's own part of the page, and in
// `chose` how often it was chosen from. Whoever looks at the page says in `shown` what
// the list shows now, or '' for nothing. It counts when it is one of those lines and
// speaks of one option alone.
import { isObject } from './values.mjs';

const plain = (said) => String(said ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}+]+/gu, ' ').trim();
const has = (line, said) => ` ${line} `.includes(` ${said} `);

export const isMute = (f) => isObject(f) && f.visible !== false && f.secret !== true && !f.value && Array.isArray(f.near) && f.near.length > 0;
export const lacksShown = (fields) => fields.filter((f) => isMute(f) && typeof f.shown !== 'string');

// The option it shows, or null.
export function optionShown(f) {
  const said = plain(f.shown);
  const options = [...new Set(f.options ?? f.offers ?? [])];
  const lines = f.near.map(plain).filter((line) => said && has(line, said));
  const same = options.filter((one) => plain(one) === said);
  const fits = same.length ? same : options.filter((one) => has(plain(one), said));
  if (!lines.length || fits.length !== 1) return null;
  // Not when the line has the name of another option, such as "Not a veteran" for "A veteran".
  const other = (line) => options.some((one) => one !== fits[0] && plain(one) && has(line, plain(one)) && !has(plain(fits[0]), plain(one)));
  return lines.some((line) => !other(line)) ? fits[0] : null;
}
export const withShown = (fields) => fields.map((f) => {
  const option = isMute(f) ? optionShown(f) : null;
  return option === null ? f : { ...f, value: option };
});
export const askShown = (fields) => `Look at the page and say in \`shown\` what these lists show now, in the words of the page, or "" for nothing: ${fields.map((f) => `"${String(f.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || f.key}"`).join(', ').slice(0, 400)}`;
