// The one line multi-mail may write in Claude Code's own settings, and what it reads there.
// MCP events are in beta: Claude Code serves them only with this variable set. It is not
// accepted from a project's settings, so it goes into the user's.

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const EVENTS_VARIABLE = 'CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS';

const claudeDir = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
export const settingsPath = () => join(claudeDir(), 'settings.json');

type Json = Record<string, any>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function read(): { text: string; data: Json } | undefined {
  if (!existsSync(settingsPath())) return { text: '', data: {} };
  try {
    const text = readFileSync(settingsPath(), 'utf8');
    const data = JSON.parse(text);
    return isObject(data) && (data.env === undefined || isObject(data.env)) ? { text, data } : undefined;
  } catch {
    return undefined;
  }
}

/** In the settings file; a session that is already open may still lack it. */
export const eventsInSettings = () => read()?.data.env?.[EVENTS_VARIABLE] === '1';
/** In the session this process belongs to. */
export const eventsInSession = () => process.env[EVENTS_VARIABLE] === '1';

/** The first candidate that parses to exactly what was meant; any other change to the file is refused. */
function write(candidates: string[], wanted: Json): boolean {
  const text = candidates.find((c) => {
    try {
      return isDeepStrictEqual(JSON.parse(c), wanted);
    } catch {
      return false;
    }
  });
  if (text === undefined) return false;
  try {
    let path = settingsPath();
    let mode = 0o600;
    if (existsSync(path)) {
      path = realpathSync(path); // it may be a link into a dotfiles folder
      mode = statSync(path).mode & 0o777;
      copyFileSync(path, `${path}.before-multi-mail`);
    } else {
      mkdirSync(dirname(path), { recursive: true });
    }
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, text, { mode });
    renameSync(tmp, path);
    return true;
  } catch {
    return false;
  }
}

/** Adds the one line and leaves every other character as it was. False: the owner has to add it by hand. */
export function turnEventsOn(): boolean {
  const now = read();
  if (!now) return false;
  if (now.data.env?.[EVENTS_VARIABLE] === '1') return true;
  if (now.data.env && EVENTS_VARIABLE in now.data.env) return false; // the owner set it to something else
  const wanted = { ...now.data, env: { ...now.data.env, [EVENTS_VARIABLE]: '1' } };
  const line = `"${EVENTS_VARIABLE}": "1"`;
  const insert = (at: number, what: string) => now.text.slice(0, at) + what + now.text.slice(at);
  const candidates: string[] = [];
  if (isObject(now.data.env)) {
    const comma = Object.keys(now.data.env).length ? ',' : '\n  ';
    for (const m of now.text.matchAll(/"env"\s*:\s*\{/g)) candidates.push(insert(m.index + m[0].length, `\n    ${line}${comma}`));
  } else if (now.text) {
    const comma = Object.keys(now.data).length ? ',' : '\n';
    candidates.push(insert(now.text.indexOf('{') + 1, `\n  "env": {\n    ${line}\n  }${comma}`));
  } else {
    candidates.push(JSON.stringify(wanted, null, 2) + '\n');
  }
  return write(candidates, wanted);
}

export function turnEventsOff(): boolean {
  const now = read();
  if (!now) return false;
  if (!now.data.env || !(EVENTS_VARIABLE in now.data.env)) return true;
  const { [EVENTS_VARIABLE]: _gone, ...env } = now.data.env;
  const line = `"${EVENTS_VARIABLE}"\\s*:\\s*"[^"]*"`;
  const candidates = [new RegExp(`\\s*${line}\\s*,`), new RegExp(`,\\s*${line}`), new RegExp(`\\s*${line}\\s*`)].map((r) =>
    now.text.replace(r, '')
  );
  return write(candidates, { ...now.data, env });
}

/** Names of other mail servers a session in this project may have. claude.ai connectors are not listed in any file. */
export function otherMailServers(project: string): string[] {
  const names = new Set<string>();
  const add = (servers: unknown) => {
    if (!isObject(servers)) return;
    for (const [name, config] of Object.entries(servers)) {
      const all = `${name} ${JSON.stringify(config)}`;
      if (/mail|outlook|imap|smtp/i.test(all) && !/multi-mail/i.test(all)) names.add(name);
    }
  };
  const load = (path: string): Json => {
    try {
      const d = JSON.parse(readFileSync(path, 'utf8'));
      return isObject(d) ? d : {};
    } catch {
      return {};
    }
  };
  const user = load(process.env.CLAUDE_CONFIG_DIR ? join(claudeDir(), '.claude.json') : join(homedir(), '.claude.json'));
  add(user.mcpServers);
  add(user.projects?.[project]?.mcpServers);
  add(load(join(project, '.mcp.json')).mcpServers);
  return [...names].sort();
}
