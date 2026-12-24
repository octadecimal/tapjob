import { sha256 } from '../../shared/lib/digest.mjs';

// The same text always gives the same record ID, so repeating a plan after a
// lost answer never makes a second record.
export function uuidFrom(text) {
  const h = sha256(text);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
