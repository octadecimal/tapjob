// Typed cell values. Everything read from the Sheet is checked here.
import { TapjobError, BLOCKERS } from './schema.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const isUuid = (v) => typeof v === 'string' && UUID.test(v);
export const isTime = (v) => typeof v === 'string' && TIME.test(v) && !Number.isNaN(Date.parse(v));
export const isDate = (v) => typeof v === 'string' && DATE.test(v) && isTime(`${v}T00:00Z`) && new Date(`${v}T00:00Z`).toISOString().startsWith(v);
export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function malformed(where) {
  // The offending value is left out: it may hold private text.
  throw new TapjobError('MALFORMED', `Malformed value in ${where}.`);
}

export function parseJson(cell, where) {
  try {
    return JSON.parse(cell);
  } catch {
    return malformed(where);
  }
}

const array = (cell, where, ok) => {
  if (cell === '') return [];
  const value = parseJson(cell, where);
  return Array.isArray(value) && value.every(ok) ? value : malformed(where);
};

export function parseCell(type, raw, where) {
  if (type === 'readable') {
    if (raw === undefined || raw === null) return '';
    return typeof raw === 'string' ? raw : String(raw);
  }
  const cell = raw ?? '';
  if (type === 'bool') {
    if (cell === true || cell === 'TRUE') return true;
    if (cell === false || cell === 'FALSE') return false;
    return malformed(where);
  }
  if (type === 'int') {
    if (cell === '') return malformed(where);
    const n = typeof cell === 'number' ? cell : /^\d+$/.test(cell) ? Number(cell) : NaN;
    return Number.isSafeInteger(n) && n >= 0 ? n : malformed(where);
  }
  if (type === 'int?' || type === 'number?') {
    if (cell === '') return null;
    const n = typeof cell === 'number' ? cell : /^-?\d+(\.\d+)?$/.test(cell) ? Number(cell) : NaN;
    return Number.isFinite(n) && (type === 'number?' || Number.isInteger(n)) ? n : malformed(where);
  }
  if (typeof cell !== 'string') return malformed(where);
  if (Array.isArray(type)) return type.includes(cell) ? cell : malformed(where);
  switch (type) {
    case 'text': return cell;
    case 'name': return cell.trim() ? cell : malformed(where);
    case 'uuid': return isUuid(cell) ? cell : malformed(where);
    case 'uuid?': return cell === '' ? null : isUuid(cell) ? cell : malformed(where);
    case 'time': return isTime(cell) ? cell : malformed(where);
    case 'time?': return cell === '' ? null : isTime(cell) ? cell : malformed(where);
    case 'date?': return cell === '' ? null : isDate(cell) ? cell : malformed(where);
    case 'url?': return cell === '' || /^https?:\/\/[^\s]+$/i.test(cell) ? cell : malformed(where);
    case 'proofPath': return cell === '' || (cell.startsWith('proof/') && !/(^|\/)\.\.(\/|$)|\\/.test(cell)) ? cell : malformed(where);
    case 'list': return array(cell, where, (v) => typeof v === 'string');
    case 'uuids': return array(cell, where, isUuid);
    case 'blockers': return array(cell, where, (v) => BLOCKERS.includes(v));
    case 'objects': return array(cell, where, isObject);
    case 'object': {
      const value = parseJson(cell, where);
      return isObject(value) ? value : malformed(where);
    }
    default: throw new Error(`Unknown cell type ${type}`);
  }
}
