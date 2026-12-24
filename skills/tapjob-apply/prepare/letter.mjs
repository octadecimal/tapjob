// Renders a letter to PDF with headless Edge and reads the text back. The page
// is escaped, self-contained and offline, in a throwaway browser profile, never
// the person's own.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { rm } from 'node:fs/promises';
import { sha256 } from '../../shared/lib/digest.mjs';

export function findEdge() {
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const found = [process.env.TAPJOB_EDGE, ...roots.map((r) => join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))];
  return found.find((p) => p && existsSync(p)) ?? null;
}

const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
  .replace(/&#38;/g, '&amp;').replace(/&#60;/g, '&lt;').replace(/&#62;/g, '&gt;').replace(/&#34;/g, '&quot;');

export function letterHtml(text) {
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((p) => `<p>${escape(p).replace(/\n/g, '<br>')}</p>`);
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    '<title>Cover letter</title>',
    '<style>@page{size:letter;margin:2.5cm}body{font:11pt/1.45 Arial,sans-serif;margin:0;',
    'font-variant-ligatures:none;hyphens:none;overflow-wrap:anywhere}p{margin:0 0 1em}</style>',
    '</head><body>', ...paragraphs, '</body></html>',
  ].join('');
}

const squash = (s) => s.normalize('NFKC').replace(/\s+/g, '');
export const sameText = (a, b) => squash(a) === squash(b);

const unreadable = (why) => new Error(`The PDF could not be read back: ${why}.`);
const fromHex = (hex) => String.fromCharCode(...(hex.match(/.{4}/g) ?? []).map((u) => parseInt(u, 16)));

function objects(buffer) {
  const source = buffer.toString('latin1');
  const found = new Map();
  const head = /(\d+) 0 obj\b/g;
  for (let m = head.exec(source); m; m = head.exec(source)) {
    const start = head.lastIndex;
    const end = source.indexOf('endobj', start);
    const stream = /stream\r?\n/g;
    stream.lastIndex = start;
    const at = stream.exec(source);
    if (!at || at.index > end) {
      found.set(m[1], { dict: source.slice(start, end) });
      head.lastIndex = end;
      continue;
    }
    const dict = source.slice(start, at.index);
    const length = Number(/\/Length (\d+)\b(?! 0 R)/.exec(dict)?.[1]);
    if (!Number.isInteger(length)) throw unreadable('a stream has no length');
    const raw = buffer.subarray(stream.lastIndex, stream.lastIndex + length);
    found.set(m[1], { dict, data: () => (dict.includes('/FlateDecode') ? inflateSync(raw) : raw).toString('latin1') });
    head.lastIndex = stream.lastIndex + length;
  }
  return found;
}

function cmap(source) {
  const map = new Map();
  for (const [, block] of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, from, to] of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) map.set(parseInt(from, 16), fromHex(to));
  }
  for (const [, block] of source.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, low, high, one, list] of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const items = list?.match(/[0-9A-Fa-f]+/g);
      for (let code = parseInt(low, 16), i = 0; code <= parseInt(high, 16); code += 1, i += 1) {
        const first = one && fromHex(one);
        map.set(code, items ? fromHex(items[i] ?? '') : first.slice(0, -1) + String.fromCharCode(first.charCodeAt(first.length - 1) + i));
      }
    }
  }
  return map;
}

// Reads the text of a PDF this browser wrote. Anything it does not understand
// throws, so an unreadable letter is never accepted.
export function pdfText(buffer) {
  if (buffer.subarray(0, 5).toString() !== '%PDF-' || !buffer.subarray(-1024).includes('%%EOF')) throw unreadable('it is not a complete PDF');
  const all = objects(buffer);
  const get = (id) => all.get(id) ?? (() => { throw unreadable('an object is missing'); })();
  const refs = (s) => [...s.matchAll(/(\d+) 0 R/g)].map((m) => m[1]);
  const catalog = [...all.values()].find((o) => /\/Type\s*\/Catalog\b/.test(o.dict));
  const root = /\/Pages (\d+) 0 R/.exec(catalog?.dict ?? '')?.[1];
  if (!root) throw unreadable('it has no page list');
  const pages = (id) => {
    const { dict } = get(id);
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(dict);
    return kids ? refs(kids[1]).flatMap(pages) : [dict];
  };
  let text = '';
  for (const page of pages(root)) {
    const fonts = new Map();
    for (const [, name, id] of (/\/Font\s*<<([^>]*)>>/.exec(page)?.[1] ?? '').matchAll(/\/(\w+) (\d+) 0 R/g)) {
      const unicode = /\/ToUnicode (\d+) 0 R/.exec(get(id).dict)?.[1];
      if (unicode) fonts.set(name, cmap(get(unicode).data()));
    }
    const contents = /\/Contents\s*(\[[^\]]*\]|\d+ 0 R)/.exec(page)?.[1];
    if (!contents) continue;
    const stream = refs(contents).map((id) => get(id).data()).join('\n');
    let font;
    const token = /\/(\w+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]*)>\s*Tj|\[([^\]]*)\]\s*TJ|\/\w+\s+Do\b|\)\s*(?:Tj|'|")/g;
    for (const [whole, name, single, array] of stream.matchAll(token)) {
      if (name) {
        font = fonts.get(name);
        continue;
      }
      if (single === undefined && array === undefined) throw unreadable(`it holds ${whole.endsWith('Do') ? 'a drawing' : 'untranslated text'}`);
      for (const hex of single !== undefined ? [single] : [...array.matchAll(/<([0-9A-Fa-f]*)>/g)].map((m) => m[1])) {
        for (const code of hex.match(/.{4}/g) ?? []) {
          const char = font?.get(parseInt(code, 16));
          if (char === undefined) throw unreadable('a character has no text');
          text += char;
        }
      }
    }
  }
  return text;
}

function print(edge, html, out, profile) {
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--proxy-server=127.0.0.1:9', '--host-resolver-rules=MAP * ~NOTFOUND',
    `--user-data-dir=${profile}`, '--no-pdf-header-footer', `--print-to-pdf=${out}`, pathToFileURL(html).href,
  ];
  return new Promise((resolve, reject) => {
    const child = execFile(edge, args, { windowsHide: true }, (error) => {
      clearTimeout(timer);
      if (error) reject(new Error('Edge could not print the letter.'));
      else resolve();
    });
    const timer = setTimeout(() => {
      try {
        // Only the browser this call started, and its children.
        if (process.platform === 'win32') execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
        else child.kill('SIGKILL');
      } catch {
        child.kill();
      }
    }, 60000);
  });
}

const write = (path, data) => {
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
};

// Whether writes under proof/<applicationId>/ stay there: no folder or file on
// the way may be a link or junction.
export function contained(project, applicationId) {
  const root = realpathSync(project);
  const folders = ['proof', join('proof', applicationId)];
  const files = ['letter.txt', 'letter.pdf', 'manifest.json', 'email.json'].flatMap((n) => [n, `${n}.tmp`]);
  return [...folders, ...files.map((n) => join(folders[1], n))].every((part) => {
    const stat = lstatSync(join(project, part), { throwIfNoEntry: false });
    if (!stat) return true;
    return !stat.isSymbolicLink() && (!folders.includes(part) || (stat.isDirectory() && realpathSync(join(project, part)) === join(root, part)));
  });
}

// Writes letter.txt and letter.pdf into <project>/<folder> and returns what
// preparation needs. The same text keeps the same file.
export async function renderLetter({ text, project, folder, edge = findEdge(), tempRoot = tmpdir() }) {
  if (!/^proof\/[A-Za-z0-9-]+\/$/.test(folder)) throw new Error('A letter belongs in proof/<applicationId>/.');
  const path = `${folder}letter.pdf`;
  const textPath = `${folder}letter.txt`;
  const done = (bytes) => ({ text, path, textPath, digest: sha256(bytes) });
  const stayInside = () => {
    if (!contained(project, folder.split('/')[1])) throw new Error('The proof folder is a link to somewhere else.');
  };
  stayInside();
  mkdirSync(join(project, folder), { recursive: true });
  try {
    const bytes = readFileSync(join(project, path));
    if (readFileSync(join(project, textPath), 'utf8') === text && sameText(pdfText(bytes), text)) return done(bytes);
  } catch {
    // Not rendered yet, or not the same letter.
  }
  rmSync(join(project, path), { force: true });
  if (!edge) throw new Error('Microsoft Edge was not found, so no PDF letter can be made.');
  const temp = mkdtempSync(join(tempRoot, 'tapjob-letter-'));
  try {
    const html = join(temp, 'letter.html');
    const out = join(temp, 'letter.pdf');
    writeFileSync(html, letterHtml(text));
    await print(edge, html, out, join(temp, 'profile'));
    const bytes = readFileSync(out);
    if (!sameText(pdfText(bytes), text)) throw new Error('The PDF does not read back as the letter.');
    // Printing takes a while, so look again before writing.
    stayInside();
    write(join(project, textPath), text);
    write(join(project, path), bytes);
    return done(bytes);
  } finally {
    // Edge can hold its profile for a moment after exiting.
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
