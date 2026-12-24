// The owner's page for mail rules: a local page, open for a few minutes, where a rule Claude
// proposed is read, corrected and approved. It is the only thing that writes a rule.
//
// Loopback only. The address holds a one-time code that becomes a cookie at the first visit;
// every form carries a token, and Host and Origin are checked, so another site can neither
// read the page nor post to it. There are no scripts, and nothing is loaded from the network.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { openBrowser } from './browser.js';
import { EVENTS_VARIABLE, eventsInSession, eventsInSettings, otherMailServers, settingsPath, turnEventsOff, turnEventsOn } from './claude-settings.js';
import { listAccounts, resolveAccount } from './config.js';
import {
  DEFAULT_PER_DAY,
  MAX_INSTRUCTIONS,
  MAX_PER_DAY,
  addRule,
  caught,
  changeRule,
  cleanRule,
  deleteRule,
  isWaiting,
  loadRules,
  ruleProblem,
  type RuleInput,
} from './watch.js';
import { TEXTS, type Lang, type Text } from './watch-text.js';

const IDLE_MS = 15 * 60_000;

export interface Answer {
  approved: boolean;
  sender?: string;
  /** Whether the session that asked can subscribe now, without being opened again. */
  events?: boolean;
}

interface Proposal {
  input: RuleInput;
  resolve(a: Answer): void;
}

const secret = () => randomBytes(24).toString('base64url');
const same = (a: unknown, b: string) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
:root{color-scheme:light dark;--bg:#f6f7f8;--card:#fff;--ink:#1c2024;--soft:#5b646d;--line:#d9dde1;--go:#1a6b4a;--go-ink:#fff;--warn:#8a4b00;--warn-bg:#fff6e6;--warn-line:#eccf9a;--bad:#a3261f}
@media(prefers-color-scheme:dark){:root{--bg:#15181b;--card:#1e2226;--ink:#e8eaec;--soft:#a3acb4;--line:#363c42;--go:#5cc79a;--go-ink:#0d1f17;--warn:#f0c27a;--warn-bg:#2b2416;--warn-line:#5a4a26;--bad:#ff9a92}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,sans-serif}
main{max-width:44rem;margin:0 auto;padding:1.5rem 1rem 4rem}
header{display:flex;justify-content:space-between;gap:1rem;align-items:baseline}
h1{font-size:1.5rem;line-height:1.25;margin:0}h2{font-size:1.1rem;margin:0 0 .75rem}p{margin:.25rem 0}
a{color:inherit}small,.soft{color:var(--soft);font-size:.875rem}.lead{margin:.5rem 0 1.25rem}
.beta{font-size:.75rem;font-weight:600;border:1px solid var(--line);border-radius:4px;padding:.1rem .4rem;vertical-align:middle;white-space:nowrap}
section,.note{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:1.1rem;margin:0 0 1rem}
label.f{display:block;font-weight:600;margin:0 0 1rem}label.f small{font-weight:400;display:block}
input,select,textarea,button{font:inherit;color:inherit}
input[type=text],input[type=number],select,textarea{width:100%;padding:.55rem .65rem;border:1px solid var(--line);border-radius:7px;background:var(--bg);margin-top:.3rem;font-weight:400}
input[type=number]{width:6rem;display:block}textarea{min-height:7rem;resize:vertical}
.risks{border:1px solid var(--warn-line);background:var(--warn-bg);border-radius:8px;padding:1rem;margin:0 0 1rem}
.risks h2{color:var(--warn)}.risks ul{margin:0;padding-inline-start:1.2rem}.risks li{margin:0 0 .6rem}
.agree{display:flex;gap:.6rem;align-items:flex-start;font-weight:600;margin:1rem 0}.agree input{width:1.15rem;height:1.15rem;margin:.2rem 0 0;flex:none}.agree small{display:block;font-weight:400}
.row{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center}
button{border:1px solid var(--line);background:var(--card);border-radius:7px;padding:.5rem 1rem;cursor:pointer;min-height:2.75rem}
button.go{background:var(--go);color:var(--go-ink);border-color:var(--go);font-weight:600;padding-inline:1.6rem}button.bad{color:var(--bad)}
:focus-visible{outline:3px solid var(--go);outline-offset:2px}
.rule{border-top:1px solid var(--line);padding:1rem 0}.rule:first-of-type{border-top:0;padding-top:0}.rule form{display:inline}
.rule .what{white-space:pre-wrap;overflow-wrap:anywhere;margin:.5rem 0 .75rem}
code,pre,.path{overflow-wrap:anywhere;font-family:ui-monospace,monospace;font-size:.875rem}pre{white-space:pre-wrap;margin:.4rem 0;padding:.6rem;background:var(--bg);border-radius:6px}
.err{color:var(--bad);font-weight:600}.log{list-style:none;margin:.5rem 0 0;padding:0}.log li{border-top:1px solid var(--line);padding:.5rem 0;overflow-wrap:anywhere}
.ok{border-color:var(--go)}`;

class Page {
  private app = express();
  private server!: Server;
  private origin = '';
  private code = secret();
  private cookie = secret();
  private token = secret();
  private idle?: NodeJS.Timeout;
  proposal?: Proposal;

  constructor(private project: string | undefined, private closed: () => void) {}

  async open(): Promise<void> {
    this.routes();
    await new Promise<void>((resolve, reject) => {
      this.server = this.app.listen(0, '127.0.0.1', (err?: Error) => (err ? reject(err) : resolve()));
    });
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    this.touch();
  }

  /** A fresh one-time address. Never given to Claude: it goes to the browser alone. */
  link(): string {
    this.code = secret();
    return `${this.origin}/?code=${this.code}`;
  }

  /** Inside a session: the page must not keep the process alive after the session has gone. */
  unref(): void {
    this.server.unref();
    this.server.on('connection', (s) => s.unref());
    this.idle?.unref();
  }

  close(): void {
    clearTimeout(this.idle);
    this.settle({ approved: false });
    this.server.close();
    this.server.closeIdleConnections();
    this.closed();
  }

  settle(a: Answer): void {
    const p = this.proposal;
    this.proposal = undefined;
    p?.resolve(a);
  }

  private touch(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), IDLE_MS);
    this.idle.unref();
  }

  private get cookieName() {
    return `mm${new URL(this.origin).port}`; // cookies are shared between ports
  }

  private lang(req: express.Request): Lang {
    const asked = req.query.lang ?? req.body?.lang;
    if (asked === 'he' || asked === 'en') return asked;
    return /^\s*(he|iw)\b/i.test(req.headers['accept-language'] ?? '') ? 'he' : 'en';
  }

  private routes(): void {
    const app = this.app;
    app.disable('x-powered-by');
    app.use((req, res, next) => {
      const nonce = secret();
      res.locals.nonce = nonce;
      res.set({
        'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Opener-Policy': 'same-origin',
      });
      if (`http://${req.headers.host}` !== this.origin) return void res.status(403).send('Forbidden');
      next();
    });
    app.get('/', (req, res, next) => {
      if (req.query.code === undefined) return next();
      if (!same(req.query.code, this.code)) return void this.message(req, res, 403, 'expired');
      this.code = secret(); // used up
      res.cookie(this.cookieName, this.cookie, { httpOnly: true, sameSite: 'strict', path: '/' });
      res.redirect(303, '/');
    });
    app.use((req, res, next) => {
      const sent = (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${this.cookieName}=`));
      if (!same(sent?.slice(this.cookieName.length + 1), this.cookie)) return void this.message(req, res, 403, 'expired');
      next();
    });
    app.use(express.urlencoded({ extended: false, limit: '64kb' }));
    app.use((req, res, next) => {
      if (req.method === 'POST' && (req.headers.origin !== this.origin || !same(req.body?.token, this.token))) {
        return void res.status(403).send('Forbidden');
      }
      this.touch();
      next();
    });

    app.get('/', (req, res) => this.show(req, res));
    app.post('/approve', (req, res) => {
      const b = req.body as Record<string, string>;
      // The folder comes from the session, never from a field.
      const input = cleanRule({
        project: this.proposal?.input.project ?? this.project ?? '',
        account: String(b.account ?? ''),
        sender: String(b.sender ?? ''),
        instructions: String(b.instructions ?? ''),
        perDay: Number(b.per_day),
        attachments: b.attachments === 'yes',
      });
      const problem = ruleProblem(input, listAccounts().map((a) => a.email), loadRules()) ?? (b.agree === 'yes' ? undefined : 'agree');
      if (problem) return this.show(req, res.status(400), { error: problem, input });
      addRule(input);
      const written = eventsInSession() || turnEventsOn();
      this.settle({ approved: true, sender: input.sender, events: eventsInSession() });
      this.back(req, res, !written ? 'approved_manual' : eventsInSession() ? 'approved' : 'approved_new');
    });
    app.post('/reject', (req, res) => {
      this.message(req, res, 200, 'rejected');
      res.on('finish', () => this.close());
    });
    app.post('/done', (req, res) => {
      this.message(req, res, 200, 'closed');
      res.on('finish', () => this.close());
    });
    app.post(['/pause', '/resume', '/files-on', '/files-off', '/delete'], (req, res) => {
      const id = String(req.body.id ?? '');
      if (req.path === '/delete') deleteRule(id);
      else if (req.path.startsWith('/files')) changeRule(id, { attachments: req.path === '/files-on' });
      else changeRule(id, { enabled: req.path === '/resume' });
      this.back(req, res, 'changed');
    });
    app.post('/events-off', (req, res) => this.back(req, res, turnEventsOff() ? 'events_off' : 'events_off_failed'));
    app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
      console.error('watch page:', err.message);
      if (!res.headersSent) res.status(500).type('text').send(err.message);
    });
  }

  private back(req: express.Request, res: express.Response, notice: keyof Text['notice']): void {
    res.redirect(303, `/?lang=${this.lang(req)}&notice=${notice}`);
  }

  private frame(req: express.Request, res: express.Response, body: (t: Text, lang: Lang) => string): void {
    const lang = this.lang(req);
    const t = TEXTS[lang];
    res.type('html').send(
      `<!doctype html><html lang="${lang}" dir="${t.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<title>${t.title}</title><link rel="icon" href="data:,"><style nonce="${res.locals.nonce}">${CSS}</style></head><body><main>${body(t, lang)}</main></body></html>`
    );
  }

  private message(req: express.Request, res: express.Response, status: number, what: 'expired' | 'closed' | 'rejected'): void {
    this.frame(req, res.status(status), (t) => `<h1>${t[what]}</h1>${what === 'rejected' ? `<p>${t.closed}</p>` : ''}`);
  }

  private show(req: express.Request, res: express.Response, failed?: { error: keyof Text['error']; input: RuleInput }): void {
    this.frame(req, res, (t, lang) => {
      const other = lang === 'he' ? 'en' : 'he';
      const hidden = `<input type="hidden" name="token" value="${this.token}"><input type="hidden" name="lang" value="${lang}">`;
      const button = (path: string, label: string, id = '', cls = '') =>
        `<form method="post" action="${path}">${hidden}${id && `<input type="hidden" name="id" value="${esc(id)}">`}<button class="${cls}">${label}</button></form>`;
      const notice = Object.hasOwn(t.notice, String(req.query.notice)) ? (String(req.query.notice) as keyof Text['notice']) : undefined;
      const manual = notice === 'approved_manual' || notice === 'events_off_failed';
      const input = failed?.input ?? this.proposal?.input;
      const project = this.proposal?.input.project ?? this.project;

      const form = project ? this.form(t, hidden, project, input, failed?.error) : '';
      const open = this.proposal || failed;
      return [
        `<header><h1>${t.title} <span class="beta">${t.beta}</span></h1><a href="/?lang=${other}" lang="${other}">${t.other}</a></header>`,
        `<p class="lead soft">${t.lead}</p>`,
        notice ? `<div class="note ok" role="status"><p>${t.notice[notice]}</p>${manual ? `<pre dir="ltr">"${EVENTS_VARIABLE}": "1"</pre><p class="path" dir="ltr">${esc(settingsPath())}</p>` : ''}</div>` : '',
        open ? form : '',
        this.rules(t, button),
        !open && form ? `<details><summary>${t.add}</summary><br>${form}</details><br>` : '',
        `<div class="row">${button('/done', t.done)}<small>${t.close_help}</small></div>`,
      ].join('');
    });
  }

  private form(t: Text, hidden: string, project: string, input?: RuleInput, error?: keyof Text['error']): string {
    const accounts = listAccounts();
    if (!accounts.length) return `<section><p class="err">${t.no_accounts}</p></section>`;
    const servers = otherMailServers(project);
    const deny = JSON.stringify({ permissions: { deny: servers.map((s) => `mcp__${s.replace(/[^\w-]/g, '_')}`) } });
    return `<section><form method="post" action="/approve">${hidden}
<h2>${this.proposal ? t.filled : t.add}</h2>
${error ? `<p class="err" role="alert">${t.error[error]}</p>` : ''}
<label class="f">${t.sender}<input type="text" name="sender" dir="ltr" autocomplete="off" spellcheck="false" required maxlength="320" value="${esc(input?.sender ?? '')}"><small>${t.sender_help}</small></label>
<label class="f">${t.account}<select name="account" dir="ltr">${accounts.map((a) => `<option value="${esc(a.email)}"${a.email === input?.account ? ' selected' : ''}>${esc(a.email)}${a.alias ? ` (${esc(a.alias)})` : ''}</option>`).join('')}</select></label>
<label class="f">${t.instructions}<textarea name="instructions" dir="auto" required maxlength="${MAX_INSTRUCTIONS}">\n${esc(input?.instructions ?? '')}</textarea></label>
<label class="f">${t.per_day}<input type="number" name="per_day" min="1" max="${MAX_PER_DAY}" required value="${Number(input?.perDay) || DEFAULT_PER_DAY}"><small>${t.per_day_help}</small></label>
<label class="agree"><input type="checkbox" name="attachments" value="yes" autocomplete="off"${input?.attachments ? ' checked' : ''}><span>${t.files}<small>${t.files_help}</small></span></label>
<p><strong>${t.project}</strong><br><span class="path" dir="ltr">${esc(project)}</span></p><br>
<div class="risks"><h2>${t.risks}</h2><ul>${t.risk.map(([head, rest]) => `<li><strong>${head}</strong> ${rest}</li>`).join('')}</ul>${
      servers.length
        ? `<p><strong>${t.servers}</strong> <code dir="ltr">${servers.map(esc).join(', ')}</code></p><p>${t.servers_help}</p><pre dir="ltr">${esc(deny)}</pre>`
        : ''
    }</div>
<p>${t.effect}</p>${eventsInSession() || eventsInSettings() ? '' : `<p>${t.events}</p>`}
<label class="agree"><input type="checkbox" name="agree" value="yes" required autocomplete="off"><span>${t.agree}</span></label>
<div class="row"><button class="go">${t.approve}</button>${this.proposal ? `<button formaction="/reject" formnovalidate>${t.reject}</button>` : ''}</div>
</form></section>`;
  }

  private rules(t: Text, button: (path: string, label: string, id?: string, cls?: string) => string): string {
    const rules = loadRules();
    const recent = caught().slice(0, 20);
    const list = rules.map(
      (r) => `<div class="rule"><strong dir="ltr">${esc(r.sender)}</strong> <span class="beta">${r.enabled ? t.on : t.off}</span>
<p class="soft"><span dir="ltr">${esc(r.account)}</span> · ${t.a_day(r.perDay)} · ${r.attachments ? t.files_yes : t.files_no}<br><span class="path" dir="ltr">${esc(r.project)}</span></p>
<p class="what" dir="auto">${esc(r.instructions)}</p>
<div class="row">${r.enabled ? button('/pause', t.pause, r.id) : button('/resume', t.resume, r.id)}${r.attachments ? button('/files-off', t.files_off, r.id) : button('/files-on', t.files_on, r.id)}${button('/delete', t.delete, r.id, 'bad')}</div></div>`
    );
    const files = rules.length ? `<small>${t.files_risk}</small>` : '';
    const off = !rules.length && eventsInSettings() ? `<p>${t.events_off}</p>${button('/events-off', t.events_off_button)}` : '';
    const log = recent.map((c) => {
      const status = c.status === 'pushed' && !isWaiting(c) ? 'unread' : c.status;
      return `<li><span dir="ltr">${esc(c.sender)}</span> · ${t.status[status]}<br><small><time dir="ltr">${new Date(c.at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</time></small></li>`;
    });
    return (
      `<section><h2>${t.rules}</h2>${list.join('') || `<p class="soft">${t.none}</p>`}${files}${off}</section>` +
      (log.length ? `<section><h2>${t.recent}</h2><small>${t.recent_help}</small><ul class="log">${log.join('')}</ul></section>` : '')
    );
  }
}

let page: Page | undefined;

async function current(project?: string): Promise<Page> {
  if (page) return page;
  const p = new Page(project, () => (page = undefined));
  await p.open();
  return (page = p);
}

/** Opens the page with a rule filled in, and waits for the owner. */
export async function propose(a: { project: string; account?: string; sender: string; instructions: string }, signal: AbortSignal): Promise<Answer> {
  const input = cleanRule({ ...a, account: resolveAccount(a.account).email, perDay: DEFAULT_PER_DAY, attachments: false }); // files are the owner's own choice
  const problem = ruleProblem(input, listAccounts().map((x) => x.email), loadRules());
  if (problem) throw new Error(TEXTS.en.error[problem]);
  const p = await current(a.project);
  if (p.proposal) throw new Error('A proposal is already open in the browser. Wait for the user to answer it.');
  const answer = new Promise<Answer>((resolve) => (p.proposal = { input, resolve }));
  const cancel = () => p.settle({ approved: false }); // the call was stopped, so the form must not stay approvable for it
  signal.addEventListener('abort', cancel, { once: true });
  p.unref();
  openBrowser(p.link());
  return answer.finally(() => signal.removeEventListener('abort', cancel));
}

export async function openRulesPage(project?: string): Promise<void> {
  const p = await current(project);
  p.unref();
  openBrowser(p.link());
}

/** `multi-mail-mcp watch`: the same page from a terminal, until it is closed. */
export async function rulesPageFromTerminal(project?: string): Promise<void> {
  const p = await current(project);
  const link = p.link();
  console.log(`\nThe mail rules page is open in your browser. If it did not open, visit:\n\n${link}\n`);
  openBrowser(link);
}
