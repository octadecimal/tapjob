// What a process started by a rehearsal inherits. Everything else, credentials
// in variables included, stays behind.
import { mkdirSync } from 'node:fs';
import { join, parse } from 'node:path';

const KEEP = ['path', 'pathext', 'systemroot', 'systemdrive', 'windir', 'comspec', 'userprofile', 'homedrive', 'homepath', 'home', 'appdata', 'localappdata', 'programdata', 'programfiles', 'temp', 'tmp', 'username', 'user', 'lang', 'shell'];
export const plainEnv = (env) => Object.fromEntries(Object.entries(env).filter(([key]) => KEEP.includes(key.toLowerCase())));

// The same list with every personal folder moved into `home`, and no user name.
export function practiceEnv(env, home) {
  const local = join(home, 'AppData', 'Local');
  const moved = { USERPROFILE: home, HOME: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: local, TEMP: join(local, 'Temp'), TMP: join(local, 'Temp') };
  for (const folder of [moved.APPDATA, moved.TEMP]) mkdirSync(folder, { recursive: true });
  const root = parse(home).root.replace(/[\\/]$/, '');
  if (process.platform === 'win32') Object.assign(moved, { HOMEDRIVE: root, HOMEPATH: home.slice(root.length) });
  else moved.TMPDIR = moved.TEMP;
  const kept = Object.entries(plainEnv(env)).filter(([key]) => !['USERNAME', 'USER', ...Object.keys(moved)].includes(key.toUpperCase()));
  return { ...Object.fromEntries(kept), ...moved };
}
