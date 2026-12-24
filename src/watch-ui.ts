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
import { HOME, listAccounts, resolveAccount } from './config.js';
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
import { CSS } from './watch-style.js';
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

  private frame(req: express.Request, res: express.Response, body: (t: Text, lang: Lang) => string, inside = false): void {
    const lang = this.lang(req);
    const t = TEXTS[lang];
    const langs = (['he', 'en'] as const).map(
      (l) => `<a href="/?lang=${l}" lang="${l}" hreflang="${l}"${l === lang ? ' aria-current="true"' : ''}>${l === 'he' ? 'עברית' : 'English'}</a>`
    );
    res.type('html').send(
      `<!doctype html><html lang="${lang}" dir="${t.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<title>${t.title}</title><link rel="icon" href="data:,"><style nonce="${res.locals.nonce}">${CSS}</style></head><body>` +
        `<header class="site-header"><div class="container"><span class="wordmark">multi<span>-mail</span></span><span class="chip">${t.beta}</span></div></header>` +
        `<main>${body(t, lang)}</main>` +
        (inside
          ? `<footer class="site-footer"><div class="container"><span>${t.local}</span><nav class="langs">${langs.join('')}</nav><span class="mono ltr">${esc(HOME)}</span></div></footer>`
          : '') +
        '</body></html>'
    );
  }

  private message(req: express.Request, res: express.Response, status: number, what: 'expired' | 'closed' | 'rejected'): void {
    this.frame(
      req,
      res.status(status),
      (t) => `<section class="hero container"><span class="overline">${t.kicker}</span><h2>${t[what]}</h2>${what === 'rejected' ? `<p class="lede">${t.closed}</p>` : ''}</section>`
    );
  }

  private show(req: express.Request, res: express.Response, failed?: { error: keyof Text['error']; input: RuleInput }): void {
    const body = (t: Text, lang: Lang) => {
      const hidden = `<input type="hidden" name="token" value="${this.token}"><input type="hidden" name="lang" value="${lang}">`;
      const button = (path: string, label: string, id = '', cls = 'pick') =>
        `<form method="post" action="${path}">${hidden}${id && `<input type="hidden" name="id" value="${esc(id)}">`}<button class="${cls}">${label}</button></form>`;
      const notice = Object.hasOwn(t.notice, String(req.query.notice)) ? (String(req.query.notice) as keyof Text['notice']) : undefined;
      const manual = notice === 'approved_manual' || notice === 'events_off_failed';
      const input = failed?.input ?? this.proposal?.input;
      const project = this.proposal?.input.project ?? this.project;

      const form = project ? this.form(t, hidden, project, input, failed?.error) : '';
      const open = this.proposal || failed;
      const head = this.proposal ? t.filled : t.add;
      return [
        `<section class="hero container"><span class="overline">${t.kicker}</span><h1>${t.title}</h1><p class="lede">${open ? t.lead : t.lead_rules}</p></section>`,
        notice
          ? `<section class="container"><div class="notice notice--strong" role="status"><p>${t.notice[notice]}</p>${manual ? `<pre class="ltr">"${EVENTS_VARIABLE}": "1"</pre><p class="mono ltr">${esc(settingsPath())}</p>` : ''}</div></section>`
          : '',
        open && form ? `<section class="container section"><div class="section-head"><h2>${head}</h2></div>${form}</section>` : '',
        this.rules(t, button),
        !open && form ? `<section class="container section"><details class="add"><summary>${head}</summary>${form}</details></section>` : '',
        `<section class="container"><div class="actions">${button('/done', t.done, '', 'btn btn-secondary')}<span class="hint">${t.close_help}</span></div></section>`,
      ].join('');
    };
    this.frame(req, res, body, true);
  }

  private form(t: Text, hidden: string, project: string, input?: RuleInput, error?: keyof Text['error']): string {
    const accounts = listAccounts();
    if (!accounts.length) return `<p class="notice notice--strong">${t.no_accounts}</p>`;
    const servers = otherMailServers(project);
    const deny = JSON.stringify({ permissions: { deny: servers.map((s) => `mcp__${s.replace(/[^\w-]/g, '_')}`) } });
    return `<form class="form" method="post" action="/approve">${hidden}
${error ? `<p class="notice notice--strong" role="alert">${t.error[error]}</p>` : ''}
<div class="field"><label for="sender">${t.sender}</label><input id="sender" type="text" name="sender" dir="ltr" autocomplete="off" spellcheck="false" required maxlength="320" value="${esc(input?.sender ?? '')}"><span class="hint">${t.sender_help}</span></div>
<div class="field-row">
<div class="field"><label for="account">${t.account}</label><select id="account" name="account" dir="ltr">${accounts.map((a) => `<option value="${esc(a.email)}"${a.email === input?.account ? ' selected' : ''}>${esc(a.email)}${a.alias ? ` (${esc(a.alias)})` : ''}</option>`).join('')}</select></div>
<div class="field"><label for="per_day">${t.per_day}</label><input id="per_day" type="number" name="per_day" min="1" max="${MAX_PER_DAY}" required value="${Number(input?.perDay) || DEFAULT_PER_DAY}"></div>
</div>
<p class="hint">${t.per_day_help}</p>
<div class="field"><label for="instructions">${t.instructions}</label><textarea id="instructions" name="instructions" rows="5" dir="auto" required maxlength="${MAX_INSTRUCTIONS}">
${esc(input?.instructions ?? '')}</textarea></div>
<label class="check"><input type="checkbox" name="attachments" value="yes" autocomplete="off"${input?.attachments ? ' checked' : ''}><span>${t.files}<span class="hint">${t.files_help}</span></span></label>
<div><p class="label">${t.project}</p><p class="mono ltr">${esc(project)}</p></div>
<div class="notice notice--strong" id="risks"><strong>${t.risks}</strong><ul>${t.risk.map(([head, rest]) => `<li><strong>${head}</strong> ${rest}</li>`).join('')}</ul>${
      servers.length
        ? `<p><strong>${t.servers}</strong> <code class="ltr">${servers.map(esc).join(', ')}</code></p><p>${t.servers_help}</p><pre class="ltr">${esc(deny)}</pre>`
        : ''
    }</div>
<p class="muted">${t.effect}</p>${eventsInSession() || eventsInSettings() ? '' : `<p class="muted">${t.events}</p>`}
<label class="check"><input type="checkbox" name="agree" value="yes" required autocomplete="off"><span>${t.agree}</span></label>
<div class="actions"><button class="btn btn-primary" id="approve">${t.approve}</button>${this.proposal ? `<button class="btn btn-secondary" formaction="/reject" formnovalidate>${t.reject}</button>` : ''}</div>
</form>`;
  }

  private rules(t: Text, button: (path: string, label: string, id?: string, cls?: string) => string): string {
    const rules = loadRules();
    const recent = caught().slice(0, 20);
    const two = (n: number) => String(n).padStart(2, '0');
    const list = rules.map(
      (r, i) => `<li class="row"><span class="row-num">${two(i + 1)}</span><div class="row-body">
<h3><span class="ltr">${esc(r.sender)}</span> <span class="chip${r.enabled ? '' : ' chip--low'}">${r.enabled ? t.on : t.off}</span></h3>
<p class="row-meta"><span class="ltr">${esc(r.account)}</span><span>${t.a_day(r.perDay)}</span><span>${r.attachments ? t.files_yes : t.files_no}</span><span class="mono ltr">${esc(r.project)}</span></p>
<p class="row-what" dir="auto">${esc(r.instructions)}</p>
<div class="actions">${r.enabled ? button('/pause', t.pause, r.id) : button('/resume', t.resume, r.id)}${r.attachments ? button('/files-off', t.files_off, r.id) : button('/files-on', t.files_on, r.id)}${button('/delete', t.delete, r.id, 'pick pick--quiet')}</div></div></li>`
    );
    const files = rules.length ? `<p class="hint">${t.files_risk}</p>` : '';
    const off = !rules.length && eventsInSettings() ? `<div class="notice"><p>${t.events_off}</p><div class="actions">${button('/events-off', t.events_off_button)}</div></div>` : '';
    const log = recent.map((c) => {
      const status = c.status === 'pushed' && !isWaiting(c) ? 'unread' : c.status;
      return `<li><time class="muted mono ltr">${new Date(c.at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}</time> <span class="ltr">${esc(c.sender)}</span> · ${t.status[status]}</li>`;
    });
    return (
      `<section class="container section"><div class="section-head"><h2>${t.rules}</h2><span class="overline">${two(rules.length)}</span></div>${list.length ? `<ul class="rows">${list.join('')}</ul>` : `<p class="muted">${t.none}</p>`}${files}${off}</section>` +
      (log.length ? `<section class="container section"><div class="section-head"><h2>${t.recent}</h2></div><p class="hint">${t.recent_help}</p><ul class="log">${log.join('')}</ul></section>` : '')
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
