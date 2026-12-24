// Mail that wakes a Claude session (beta): the owner's rules, and what decides that a mail
// may reach one. No protocol here (watch-server.ts) and no page (watch-ui.ts).
//
// Files, under ~/.multi-mail:
//   watch.json          the rules. Only the owner's page writes it.
//   watch/<mail>.json   one small file per mail a rule caught: when, which rule, what happened.
//                       Never a subject and never a body.

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse } from 'node:path';
import { HOME, bareAddress, ensureHome } from './config.js';

export const RULES_PATH = join(HOME, 'watch.json');
export const CAUGHT_DIR = join(HOME, 'watch');

export const POLL_MS = 15_000;
/** A mail nobody read for this long no longer holds up the next one. */
export const UNREAD_AFTER_MS = 10 * 60_000;
export const DEFAULT_PER_DAY = 5;
/** For one rule, and for all of them together. */
export const MAX_PER_DAY = 10;
export const MAX_INSTRUCTIONS = 4000;
const KEEP_DAYS = 30;

export interface Rule {
  id: string;
  /** The folder this rule works in, with symlinks resolved. */
  project: string;
  account: string;
  /** One full address, lower case. */
  sender: string;
  instructions: string;
  perDay: number;
  /** Whether a session may read the files of a mail too. Off unless the owner ticked it. */
  attachments?: boolean;
  enabled: boolean;
  created: string;
}

// ---------- text ----------

/** Without the characters nobody sees: the owner decides by what is on the screen. */
export function visible(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/gu, (c) => (c === '\n' || c === '\t' ? c : ''));
}

// ---------- rules ----------

/** The folder a session works in, or undefined when it is not one a rule can belong to. */
export function projectFolder(dir = process.env.CLAUDE_PROJECT_DIR): string | undefined {
  if (process.platform === 'win32' || !dir) return undefined;
  try {
    const real = realpathSync(dir);
    // A rule limits every session of its folder, so the home folder and the disk are not projects.
    return real === realpathSync(homedir()) || real === parse(real).root ? undefined : real;
  } catch {
    return undefined;
  }
}

/** Read on every call, like the accounts, so a rule approved or paused elsewhere counts at once. */
export function loadRules(): Rule[] {
  if (!existsSync(RULES_PATH)) return [];
  const raw = JSON.parse(readFileSync(RULES_PATH, 'utf8'));
  if (!Array.isArray(raw?.rules)) throw new Error(`${RULES_PATH} has no "rules" list`);
  return raw.rules as Rule[];
}

function saveRules(rules: Rule[]): void {
  ensureHome();
  const tmp = `${RULES_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, rules }, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, RULES_PATH);
}

export const activeRules = (project: string) => loadRules().filter((r) => r.enabled && r.project === project);

const ADDRESS = /^[^\s@<>"(),:;\\*[\]]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export type RuleProblem = 'project' | 'account' | 'sender' | 'instructions' | 'per_day' | 'exists';

export type RuleInput = Pick<Rule, 'project' | 'account' | 'sender' | 'instructions' | 'perDay' | 'attachments'>;

export function cleanRule(r: RuleInput): RuleInput {
  return { ...r, sender: visible(r.sender).trim().toLowerCase(), instructions: visible(r.instructions).trim() };
}

/** Why this rule cannot be added, or undefined. Expects cleanRule's result. */
export function ruleProblem(r: RuleInput, accounts: string[], existing: Rule[]): RuleProblem | undefined {
  if (!r.project) return 'project';
  if (!accounts.includes(r.account)) return 'account';
  if (!ADDRESS.test(r.sender)) return 'sender';
  if (!r.instructions || r.instructions.length > MAX_INSTRUCTIONS) return 'instructions';
  if (!Number.isInteger(r.perDay) || r.perDay < 1 || r.perDay > MAX_PER_DAY) return 'per_day';
  if (existing.some((e) => e.project === r.project && e.account === r.account && e.sender === r.sender)) return 'exists';
  return undefined;
}

export function addRule(r: RuleInput): Rule {
  const rule: Rule = {
    id: randomBytes(4).toString('hex'),
    project: r.project,
    account: r.account,
    sender: r.sender,
    instructions: r.instructions,
    perDay: r.perDay,
    attachments: r.attachments === true,
    enabled: true,
    created: new Date().toISOString(),
  };
  saveRules([...loadRules(), rule]);
  return rule;
}

export function changeRule(id: string, change: Partial<Pick<Rule, 'enabled' | 'attachments'>>): void {
  saveRules(loadRules().map((r) => (r.id === id ? { ...r, ...change } : r)));
}

export function deleteRule(id: string): void {
  saveRules(loadRules().filter((r) => r.id !== id));
}

// ---------- who really sent it ----------

/** What a rule looks at: labels and headers, no body. */
export interface MailMeta {
  labels: string[];
  from: string[];
  /** Every Authentication-Results header, top one first. */
  auth: string[];
}

/** The one From address, or "" when there is not exactly one (a known spoofing trick). */
export function senderAddress(meta: MailMeta): string {
  if (meta.from.length !== 1) return '';
  const address = bareAddress(meta.from[0]);
  return ADDRESS.test(address) ? address : '';
}

/**
 * Did Gmail confirm the From domain (DMARC)? Only the topmost Authentication-Results counts:
 * Gmail adds its own above whatever the message arrived with.
 */
export function senderVerified(meta: MailMeta): boolean {
  if (meta.labels.includes('SENT')) return true; // sent from this very mailbox: Gmail sets the label, a sender cannot
  // Quoted text and (comments) can repeat what the sender wrote, such as "x; dmarc=pass"@evil.example
  let results = (meta.auth[0] ?? '').replace(/"[^"]*"/g, '');
  for (let before = ''; before !== results; ) {
    before = results;
    results = results.replace(/\([^()]*\)/g, '');
  }
  const [server, ...verdicts] = results.toLowerCase().split(';');
  const dmarc = verdicts.map((v) => /^\s*dmarc=(\w+)/.exec(v)?.[1]).filter(Boolean);
  return server.trim() === 'mx.google.com' && dmarc.length === 1 && dmarc[0] === 'pass';
}

const SKIP_LABELS = ['SPAM', 'TRASH', 'DRAFT'];

/** The rule a mail falls under, before asking whether its sender is genuine. */
export function matchRule(meta: MailMeta, account: string, rules: Rule[]): Rule | undefined {
  if (meta.labels.some((l) => SKIP_LABELS.includes(l))) return undefined;
  // The owner's outgoing mail, unless it was addressed to themselves.
  if (meta.labels.includes('SENT') && !meta.labels.includes('INBOX')) return undefined;
  const sender = senderAddress(meta);
  return sender ? rules.find((r) => r.account === account && r.sender === sender) : undefined;
}

// ---------- what was caught ----------

/** pushed: a session was told. read: it read it. blocked: the sender was not verified. limit: over the day's limit. */
export type CaughtStatus = 'pushed' | 'read' | 'blocked' | 'limit';

export interface Caught {
  id: string;
  account: string;
  rule: string;
  sender: string;
  project: string;
  at: number;
  status: CaughtStatus;
}

const caughtFile = (account: string, id: string) => join(CAUGHT_DIR, `${account}-${id}`.replace(/[^\w@.+-]/g, '_') + '.json');

export function caught(): Caught[] {
  if (!existsSync(CAUGHT_DIR)) return [];
  const out: Caught[] = [];
  for (const f of readdirSync(CAUGHT_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const c = JSON.parse(readFileSync(join(CAUGHT_DIR, f), 'utf8')) as Caught;
      if (Date.now() - c.at > KEEP_DAYS * 86_400_000) rmSync(join(CAUGHT_DIR, f), { force: true });
      else out.push(c);
    } catch {
      /* another session is writing it right now */
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

export const isCaught = (account: string, id: string) => existsSync(caughtFile(account, id));

/** Take a mail for this process. False when it was already taken, by this session or by another. */
export function claim(c: Caught): boolean {
  mkdirSync(CAUGHT_DIR, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(caughtFile(c.account, c.id), JSON.stringify(c), { flag: 'wx', mode: 0o600 });
    return true;
  } catch (err: any) {
    if (err?.code === 'EEXIST') return false;
    throw err;
  }
}

export function setStatus(c: Caught, status: CaughtStatus): void {
  const path = caughtFile(c.account, c.id);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...c, status }), { mode: 0o600 });
  renameSync(tmp, path);
}

export const isWaiting = (c: Caught, now = Date.now()) => c.status === 'pushed' && now - c.at < UNREAD_AFTER_MS;

/** Whether today's count, this mail included, is within the rule's limit and the common one. */
export function withinLimit(rule: Rule, all: Caught[], now = Date.now()): boolean {
  const day = new Date(now).toDateString();
  const today = all.filter((c) => (c.status === 'pushed' || c.status === 'read') && new Date(c.at).toDateString() === day);
  return today.length <= MAX_PER_DAY && today.filter((c) => c.rule === rule.id).length <= rule.perDay;
}

// ---------- following Gmail ----------

export interface MailSource {
  /** Where the mailbox stands now. */
  position(account: string): Promise<string>;
  /** Ids added since a position, or undefined when Gmail no longer remembers it. */
  added(account: string, since: string): Promise<{ ids: string[]; position: string } | undefined>;
  /** Labels and headers of one mail; undefined when it is already gone. */
  meta(account: string, id: string): Promise<MailMeta | undefined>;
}

/** Looks at Gmail for one project, only while a session is subscribed. */
export class Watcher {
  private positions = new Map<string, string>();
  private queue: { rule: string; account: string; id: string }[] = [];
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private project: string,
    private mail: MailSource,
    private push: (c: Caught) => Promise<void>,
    private failed: (err: Error) => void,
    private every = POLL_MS
  ) {}

  /** From now on: mail that is already in the mailbox never starts anything. */
  async start(): Promise<void> {
    this.stop();
    for (const account of new Set(activeRules(this.project).map((r) => r.account))) {
      this.positions.set(account, await this.mail.position(account));
    }
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), this.every);
    this.timer.unref(); // the session's own connection keeps the process alive, not this
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.queue = [];
    this.positions.clear();
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const rules = activeRules(this.project);
      for (const account of new Set(rules.map((r) => r.account))) await this.look(account, rules);
      await this.next();
    } catch (err: any) {
      this.failed(err); // the position stays, so the next look sees the same mail again
    } finally {
      this.busy = false;
    }
  }

  private async look(account: string, rules: Rule[]): Promise<void> {
    const since = this.positions.get(account);
    const found = since === undefined ? undefined : await this.mail.added(account, since);
    if (!found) {
      // A rule for another account, added after the session subscribed; or a computer that slept for a week.
      this.positions.set(account, await this.mail.position(account));
      return;
    }
    for (const id of found.ids) {
      if (isCaught(account, id) || this.queue.some((q) => q.account === account && q.id === id)) continue;
      const meta = await this.mail.meta(account, id);
      const rule = meta && matchRule(meta, account, rules);
      if (!rule) continue;
      if (senderVerified(meta)) this.queue.push({ rule: rule.id, account, id });
      else claim(this.record(rule, id, 'blocked'));
    }
    this.positions.set(account, found.position);
  }

  /** Hand over one mail, unless a session of this project still has one it did not read. */
  private async next(): Promise<void> {
    while (this.timer && this.queue.length) {
      const all = caught();
      if (all.some((c) => c.project === this.project && isWaiting(c))) return;
      const q = this.queue.shift()!;
      const rule = activeRules(this.project).find((r) => r.id === q.rule);
      if (!rule) continue; // paused or deleted meanwhile
      const c = this.record(rule, q.id, 'pushed');
      if (!claim(c)) continue; // another session of this project was first
      if (withinLimit(rule, caught())) return this.push(c);
      setStatus(c, 'limit');
    }
  }

  private record(rule: Rule, id: string, status: CaughtStatus): Caught {
    return { id, account: rule.account, rule: rule.id, sender: rule.sender, project: this.project, at: Date.now(), status };
  }
}
