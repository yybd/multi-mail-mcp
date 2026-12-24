// Gmail operations, one authorized client per connected account.

import { gmail as gmailApi, auth, type gmail_v1 } from '@googleapis/gmail';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { HOME, attachDirs, bareAddress, hasLabelScope, isOwnAddress, listAccounts, loadClientSecrets, resolveAccount, senderOf, updateTokens, type Account } from './config.js';
import type { MailSource } from './watch.js';
import { addressList, attachmentParts, buildMessage, extractBody, header, safeFilename, type Attachment } from './mime.js';

export function oauthClient(redirectUri?: string) {
  const { clientId, clientSecret } = loadClientSecrets();
  return new auth.OAuth2(clientId, clientSecret, redirectUri);
}

type OAuth = ReturnType<typeof oauthClient>;
const auths = new Map<string, { refresh: string; auth: OAuth }>();
const gmails = new WeakMap<OAuth, gmail_v1.Gmail>();

/** One authorized OAuth client per account, shared by Gmail and Calendar. */
export function authFor(acc: Account): OAuth {
  const refresh = acc.tokens.refresh_token ?? '';
  const cached = auths.get(acc.email);
  if (cached && cached.refresh === refresh) return cached.auth;
  if (!refresh) throw new Error(`${acc.email} has no refresh token — reconnect it: npx -y @yybd/multi-mail-mcp add`);
  const client = oauthClient();
  client.setCredentials(acc.tokens);
  client.on('tokens', (t) => updateTokens(acc.email, t));
  auths.set(acc.email, { refresh, auth: client });
  return client;
}

export function apiFor(acc: Account): gmail_v1.Gmail {
  const auth = authFor(acc);
  let api = gmails.get(auth);
  if (!api) {
    api = gmailApi({ version: 'v1', auth });
    gmails.set(auth, api);
  }
  return api;
}

/** Turns Google's terse auth failures into something the user can act on. */
export function friendlyError(acc: Account, err: any): Error {
  const msg = String(err?.response?.data?.error_description ?? err?.response?.data?.error?.message ?? err?.message ?? err);
  if (/invalid_grant|unauthorized_client|Token has been expired or revoked/i.test(msg)) {
    return new Error(
      `Access to ${acc.email} has expired or was revoked. Reconnect: npx -y @yybd/multi-mail-mcp add ${acc.email}. ` +
        '(If this happens every 7 days, the OAuth app is still in "Testing" — publish it, see README.)'
    );
  }
  return new Error(`${acc.email}: ${msg}`);
}

async function call<T>(acc: Account, fn: (api: gmail_v1.Gmail) => Promise<T>): Promise<T> {
  try {
    return await fn(apiFor(acc));
  } catch (err: any) {
    throw friendlyError(acc, err);
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------- read ----------

export interface Summary {
  account: string;
  id: string;
  threadId: string;
  date: string;
  from: string;
  to: string;
  subject: string;
  snippet: string;
  labels: string[];
  unread: boolean;
}

function summarize(account: string, m: gmail_v1.Schema$Message): Summary {
  const labels = m.labelIds ?? [];
  return {
    account,
    id: m.id ?? '',
    threadId: m.threadId ?? '',
    date: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : header(m, 'Date') ?? '',
    from: header(m, 'From') ?? '',
    to: header(m, 'To') ?? '',
    subject: header(m, 'Subject') ?? '(no subject)',
    snippet: decodeSnippet(m.snippet ?? ''),
    labels,
    unread: labels.includes('UNREAD'),
  };
}

function decodeSnippet(s: string): string {
  return s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

export async function searchAccount(
  acc: Account,
  query: string,
  maxResults: number,
  pageToken?: string
): Promise<{ messages: Summary[]; nextPageToken?: string; estimate?: number }> {
  return call(acc, async (api) => {
    const list = await api.users.messages.list({ userId: 'me', q: query || undefined, maxResults, pageToken });
    const ids = (list.data.messages ?? []).map((m) => m.id!).filter(Boolean);
    const full = await mapLimit(ids, 10, (id) =>
      api.users.messages.get({
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['From', 'To', 'Subject', 'Date'],
      })
    );
    return {
      messages: full.map((r) => summarize(acc.email, r.data)),
      nextPageToken: list.data.nextPageToken ?? undefined,
      estimate: list.data.resultSizeEstimate ?? undefined,
    };
  });
}

/** Search one account, or every account at once ("all"), newest first. */
export async function search(accountSel: string | undefined, query: string, maxResults: number, pageToken?: string) {
  if (accountSel?.trim().toLowerCase() === 'all') {
    const accounts = listAccounts();
    if (accounts.length === 0) throw new Error('No Gmail accounts are connected. Run: npx -y @yybd/multi-mail-mcp add');
    const results = await Promise.all(
      accounts.map((a) =>
        searchAccount(a, query, maxResults).then(
          (r) => ({ ok: true as const, r }),
          (e: Error) => ({ ok: false as const, error: `${a.email}: ${e.message}` })
        )
      )
    );
    const messages = results
      .flatMap((x) => (x.ok ? x.r.messages : []))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, maxResults);
    const errors = results.flatMap((x) => (x.ok ? [] : [x.error]));
    if (errors.length === accounts.length) throw new Error(errors.join('\n'));
    return { messages, ...(errors.length ? { errors } : {}) };
  }
  return searchAccount(resolveAccount(accountSel), query, maxResults, pageToken);
}

export interface FullMessage extends Summary {
  cc: string;
  replyTo: string;
  messageIdHeader: string;
  body: string;
  truncated: boolean;
  attachments: Attachment[];
}

function toFull(account: string, m: gmail_v1.Schema$Message, maxChars: number): FullMessage {
  const { text, attachments } = extractBody(m.payload);
  return {
    ...summarize(account, m),
    cc: header(m, 'Cc') ?? '',
    replyTo: header(m, 'Reply-To') ?? '',
    messageIdHeader: header(m, 'Message-ID') ?? '',
    body: text.length > maxChars ? `${text.slice(0, maxChars)}\n…[truncated]` : text,
    truncated: text.length > maxChars,
    attachments,
  };
}

export async function readMessage(accountSel: string | undefined, id: string, maxChars: number): Promise<FullMessage> {
  const acc = resolveAccount(accountSel);
  return call(acc, async (api) => {
    const r = await api.users.messages.get({ userId: 'me', id, format: 'full' });
    return toFull(acc.email, r.data, maxChars);
  });
}

export async function readThread(accountSel: string | undefined, threadId: string, maxChars: number) {
  const acc = resolveAccount(accountSel);
  return call(acc, async (api) => {
    const r = await api.users.threads.get({ userId: 'me', id: threadId, format: 'full' });
    const msgs = r.data.messages ?? [];
    const per = Math.max(2000, Math.floor(maxChars / Math.max(1, msgs.length)));
    return { account: acc.email, threadId, messages: msgs.map((m) => toFull(acc.email, m, per)) };
  });
}

export async function listLabels(accountSel: string | undefined) {
  const acc = resolveAccount(accountSel);
  return call(acc, async (api) => {
    const r = await api.users.labels.list({ userId: 'me' });
    return {
      account: acc.email,
      labels: (r.data.labels ?? [])
        .map((l) => ({ id: l.id, name: l.name, type: l.type }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name))),
    };
  });
}

/** What the watch looks at (watch.ts): positions in the mailbox's history, and headers without a body. */
export const gmailSource: MailSource = {
  async position(account) {
    return String((await getProfile(resolveAccount(account))).historyId ?? '');
  },
  async added(account, since) {
    return call(resolveAccount(account), async (api) => {
      const ids = new Set<string>();
      let position = since;
      let pageToken: string | undefined;
      do {
        let r;
        try {
          r = await api.users.history.list({ userId: 'me', startHistoryId: since, historyTypes: ['messageAdded'], pageToken });
        } catch (err: any) {
          if (Number(err?.response?.status ?? err?.code) === 404) return undefined; // Gmail keeps about a week
          throw err;
        }
        for (const h of r.data.history ?? []) for (const m of h.messagesAdded ?? []) if (m.message?.id) ids.add(m.message.id);
        position = String(r.data.historyId ?? position);
        pageToken = r.data.nextPageToken ?? undefined;
      } while (pageToken);
      return { ids: [...ids], position };
    });
  },
  async meta(account, id) {
    return call(resolveAccount(account), async (api) => {
      try {
        const m = await api.users.messages.get({ userId: 'me', id, format: 'metadata', metadataHeaders: ['From', 'Authentication-Results'] });
        const all = (name: string) =>
          (m.data.payload?.headers ?? []).filter((h) => h.name?.toLowerCase() === name).map((h) => h.value ?? '');
        return { labels: m.data.labelIds ?? [], from: all('from'), auth: all('authentication-results') };
      } catch (err: any) {
        if (Number(err?.response?.status ?? err?.code) === 404) return undefined;
        throw err;
      }
    });
  },
};

export async function getProfile(acc: Account) {
  return call(acc, async (api) => (await api.users.getProfile({ userId: 'me' })).data);
}

// ---------- write ----------

export interface Compose {
  account?: string;
  to?: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  subject?: string;
  body: string;
  html?: string;
  replyToMessageId?: string;
  replyAll?: boolean;
  /** Absolute paths of files to attach; each must sit inside a folder from attachDirs(). */
  attachments?: string[];
}

/** Gmail refuses mail whose attachments add up to more than 25 MB. */
export const MAX_ATTACH_BYTES = 25 * 1024 * 1024;

const inside = (base: string, target: string) => {
  const rel = relative(base, target);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};

/**
 * The real path of a file the model asked to attach, or an error. Only absolute paths,
 * only regular files, and only inside one of the allowed folders once symlinks and ".."
 * are resolved — so a link or a "../" cannot reach anything else on the machine.
 */
export async function resolveAttachment(p: string, dirs: string[] = attachDirs()): Promise<{ path: string; size: number }> {
  if (dirs.length === 0) {
    throw new Error(
      'Attachments are off: no folder is allowed. Set MULTI_MAIL_ATTACH_DIRS (folders separated by ":"), ' +
        `or "attach_dirs" in ${join(HOME, 'config.json')}, to the folder(s) files may be attached from.`
    );
  }
  if (!isAbsolute(p)) throw new Error(`Attachment path must be absolute: ${p}`);
  const roots: string[] = [];
  for (const d of dirs) {
    try {
      roots.push(await realpath(d));
    } catch {
      /* a configured folder that does not exist allows nothing */
    }
  }
  const asGiven = resolve(p);
  const lexical = dirs.some((d) => inside(resolve(d), asGiven)) || roots.some((r) => inside(r, asGiven));
  if (!lexical) throw new Error(`Refused: ${p} is outside the folders attachments may come from (${dirs.join(', ')})`);
  let real: string;
  try {
    real = await realpath(asGiven);
  } catch {
    throw new Error(`No such file: ${p}`);
  }
  if (!roots.some((r) => inside(r, real))) {
    throw new Error(`Refused: ${p} leads outside the folders attachments may come from`);
  }
  const st = await stat(real);
  if (!st.isFile()) throw new Error(`Not a regular file: ${p}`);
  return { path: real, size: st.size };
}

async function loadAttachments(paths: string[]) {
  const found = [];
  for (const p of paths) found.push({ asked: p, ...(await resolveAttachment(p)) });
  const total = found.reduce((n, f) => n + f.size, 0);
  if (total > MAX_ATTACH_BYTES) {
    throw new Error(`Attachments total ${(total / 1048576).toFixed(1)} MB; Gmail allows 25 MB. Send fewer or smaller files.`);
  }
  return Promise.all(found.map(async (f) => ({ filename: basename(f.asked), data: await readFile(f.path), size: f.size })));
}

const sameAddr = (a: string, b: string) => bareAddress(a) === bareAddress(b);

interface Prepared {
  acc: Account;
  mime: string;
  threadId?: string;
  to: string[];
  subject: string;
  attachments: { filename: string; size: number }[];
}

async function prepare(c: Compose): Promise<Prepared> {
  const acc = resolveAccount(c.account);
  // Files first: a refused path should fail before anything is fetched from Gmail.
  const files = c.attachments?.length ? await loadAttachments(c.attachments) : [];
  let to = addressList(c.to);
  let cc = addressList(c.cc);
  let subject = c.subject ?? '';
  let inReplyTo: string | undefined;
  let references: string | undefined;
  let threadId: string | undefined;

  if (c.replyToMessageId) {
    const orig = await call(acc, (api) =>
      api.users.messages.get({
        userId: 'me',
        id: c.replyToMessageId!,
        format: 'metadata',
        metadataHeaders: ['From', 'To', 'Cc', 'Reply-To', 'Subject', 'Message-ID', 'References'],
      })
    );
    const m = orig.data;
    threadId = m.threadId ?? undefined;
    inReplyTo = header(m, 'Message-ID');
    references = [header(m, 'References'), inReplyTo].filter(Boolean).join(' ') || undefined;
    const origSubject = header(m, 'Subject') ?? '';
    if (!subject) subject = /^re:/i.test(origSubject) ? origSubject : `Re: ${origSubject}`;
    if (to.length === 0) {
      const sender = header(m, 'Reply-To') ?? header(m, 'From') ?? '';
      // Replying to a message I sent goes back to its recipients, not to me.
      to = isOwnAddress(acc, sender) ? addressList(header(m, 'To')) : addressList(sender);
      if (c.replyAll) {
        const others = [...addressList(header(m, 'To')), ...addressList(header(m, 'Cc'))];
        for (const a of others) {
          if (!isOwnAddress(acc, a) && !to.some((t) => sameAddr(t, a)) && !cc.some((t) => sameAddr(t, a))) cc.push(a);
        }
      }
    }
  }

  if (to.length === 0) throw new Error('No recipient: give "to", or "reply_to_message_id" to answer a message.');
  if (!subject) throw new Error('No subject given.');

  const mime = buildMessage({
    from: senderOf(acc),
    to,
    cc,
    bcc: addressList(c.bcc),
    subject,
    text: c.body,
    html: c.html,
    inReplyTo,
    references,
    attachments: files,
  });
  const attachments = files.map((f) => ({ filename: f.filename, size: f.size }));
  return { acc, mime, threadId, to: [...to, ...cc], subject, attachments };
}

// The message goes up as an RFC 822 media upload (up to 35 MB), not as base64 inside JSON,
// so a message with large attachments is not refused for the size of the request.
const media = (p: Prepared) => ({ mimeType: 'message/rfc822', body: p.mime });
const withFiles = (p: Prepared) => (p.attachments.length ? { attachments: p.attachments } : {});

export async function sendEmail(c: Compose) {
  const p = await prepare(c);
  const r = await call(p.acc, (api) =>
    api.users.messages.send({ userId: 'me', requestBody: { threadId: p.threadId }, media: media(p) })
  );
  return { sent: true, account: p.acc.email, from: senderOf(p.acc), id: r.data.id, threadId: r.data.threadId, to: p.to, subject: p.subject, ...withFiles(p) };
}

export async function createDraft(c: Compose) {
  const p = await prepare(c);
  const r = await call(p.acc, (api) =>
    api.users.drafts.create({ userId: 'me', requestBody: { message: { threadId: p.threadId } }, media: media(p) })
  );
  return {
    draft: true,
    account: p.acc.email,
    from: senderOf(p.acc),
    draftId: r.data.id,
    messageId: r.data.message?.id,
    to: p.to,
    subject: p.subject,
    ...withFiles(p),
    note: 'Saved in Gmail Drafts — not sent.',
  };
}

/** The addresses Gmail lets this account send from: the mailbox, and every verified "Send mail as". */
export async function sendAsAddresses(acc: Account): Promise<{ email: string; from: string }[]> {
  const r = await call(acc, (api) => api.users.settings.sendAs.list({ userId: 'me' }));
  return (r.data.sendAs ?? [])
    .filter((s) => s.sendAsEmail && (s.isPrimary || s.verificationStatus === 'accepted'))
    .map((s) => ({ email: s.sendAsEmail!, from: formatSender(s.sendAsEmail!, s.displayName) }));
}

/** "Name" <a@b.com>, as encodeAddress reads it. Quotes inside the name stay: Hebrew needs them (בע"מ, ד"ר). */
export function formatSender(email: string, displayName?: string | null): string {
  const name = (displayName ?? '').replace(/[\\<>\r\n]/g, '').trim();
  return name ? `"${name}" <${email}>` : email;
}

export async function listDrafts(accountSel: string | undefined, maxResults: number) {
  const acc = resolveAccount(accountSel);
  return call(acc, async (api) => {
    const list = await api.users.drafts.list({ userId: 'me', maxResults });
    const drafts = await mapLimit(list.data.drafts ?? [], 10, async (d) => {
      const r = await api.users.drafts.get({ userId: 'me', id: d.id!, format: 'metadata' });
      const m = r.data.message ?? {};
      return { draftId: d.id, ...summarize(acc.email, m) };
    });
    return { account: acc.email, drafts };
  });
}

export async function sendDraft(accountSel: string | undefined, draftId: string) {
  const acc = resolveAccount(accountSel);
  const r = await call(acc, (api) => api.users.drafts.send({ userId: 'me', requestBody: { id: draftId } }));
  return { sent: true, account: acc.email, id: r.data.id, threadId: r.data.threadId };
}

// ---------- attachments ----------

const TEXT_TYPES = /^(text\/|application\/(json|xml|csv|x-csv|javascript|x-yaml|yaml|rtf))/i;
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp)$/i;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export interface FetchedAttachment {
  account: string;
  messageId: string;
  partId: string;
  filename: string;
  mimeType: string;
  size: number;
  /** text, or PDF text layer */
  text?: string;
  truncated?: boolean;
  /** base64 image for clients that can see images */
  image?: { data: string; mimeType: string };
  /** where the file was written, when it was saved */
  savedTo?: string;
  note?: string;
}

function saveAttachment(account: string, messageId: string, filename: string, bytes: Buffer): string {
  const dir = join(HOME, 'attachments', safeFilename(account), safeFilename(messageId));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, safeFilename(filename));
  writeFileSync(path, bytes, { mode: 0o600 });
  return path;
}

async function pdfText(bytes: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  return (Array.isArray(text) ? text.join('\n\n') : text).trim();
}

/**
 * Download one attachment. Text and PDF come back as text, images as an image,
 * anything else is saved under ~/.multi-mail/attachments and its path returned.
 */
export async function getAttachment(
  accountSel: string | undefined,
  messageId: string,
  which: { partId?: string; filename?: string },
  /** maxBytes: refuse a larger file before downloading it, and never write one to the disk. */
  opts: { save: boolean; maxChars: number; maxBytes?: number }
): Promise<FetchedAttachment> {
  const acc = resolveAccount(accountSel);
  return call(acc, async (api) => {
    const msg = (await api.users.messages.get({ userId: 'me', id: messageId, format: 'full' })).data;
    const parts = attachmentParts(msg.payload);
    if (parts.length === 0) throw new Error('This message has no attachments.');
    const list = parts.map((p) => `${p.partId}: ${p.filename}`).join(', ');
    let part = which.partId ? parts.find((p) => p.partId === which.partId) : undefined;
    if (!part && which.filename) {
      const hits = parts.filter((p) => p.filename?.toLowerCase() === which.filename!.toLowerCase());
      if (hits.length > 1) throw new Error(`Several attachments are named "${which.filename}" — pass part_id. Attachments: ${list}`);
      part = hits[0];
    }
    if (!part && !which.partId && !which.filename && parts.length === 1) part = parts[0];
    if (!part) throw new Error(`Attachment not found. Attachments: ${list}`);

    if (opts.maxBytes && (part.body?.size ?? 0) > opts.maxBytes) throw new Error(`${part.filename} is too large to read here.`);
    const data = part.body?.data
      ? part.body.data
      : (await api.users.messages.attachments.get({ userId: 'me', messageId, id: part.body!.attachmentId! })).data.data;
    const bytes = Buffer.from(data ?? '', 'base64url');
    const mimeType = (part.mimeType ?? 'application/octet-stream').toLowerCase();
    const out: FetchedAttachment = {
      account: acc.email,
      messageId,
      partId: part.partId ?? '',
      filename: part.filename ?? 'attachment',
      mimeType,
      size: bytes.length,
    };
    const keep = () => {
      if (!opts.maxBytes) out.savedTo = saveAttachment(acc.email, messageId, out.filename, bytes);
    };
    const truncate = (t: string) => {
      out.truncated = t.length > opts.maxChars;
      return out.truncated ? `${t.slice(0, opts.maxChars)}\n…[truncated]` : t;
    };

    if (mimeType === 'application/pdf' || out.filename.toLowerCase().endsWith('.pdf')) {
      try {
        const t = await pdfText(bytes);
        if (t) out.text = truncate(t);
        else out.note = 'The PDF has no text layer (probably scanned). It was saved so you can open it.';
      } catch (e) {
        out.note = `Could not read the PDF (${(e as Error).message}). It was saved so you can open it.`;
      }
      if (!out.text) keep();
    } else if (TEXT_TYPES.test(mimeType)) {
      out.text = truncate(bytes.toString('utf8'));
    } else if (IMAGE_TYPES.test(mimeType) && bytes.length <= MAX_IMAGE_BYTES) {
      out.image = { data: bytes.toString('base64'), mimeType: mimeType.replace('jpg', 'jpeg') };
    } else {
      keep();
      out.note = 'This file type cannot be shown inline, so it was saved.';
    }
    if (opts.save && !out.savedTo) keep();
    return out;
  });
}

// ---------- labels (opt-in: `add --labels`) ----------

/** Labels this server will not apply: they would move mail to trash or spam. */
export const FORBIDDEN_LABELS = ['TRASH', 'SPAM'];

function requireLabels(acc: Account) {
  if (!hasLabelScope(acc)) {
    throw new Error(
      `Labels are not enabled for ${acc.email}. Reconnect it with label permission: ` +
        `npx -y @yybd/multi-mail-mcp add ${acc.email} --labels`
    );
  }
}

/** Map label names (any case) or ids to ids; system labels like UNREAD pass through. */
export function resolveLabelIds(
  labels: { id?: string | null; name?: string | null }[],
  wanted: string[]
): { ids: string[]; unknown: string[] } {
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const w of wanted) {
    const t = w.trim();
    if (!t) continue;
    const hit =
      labels.find((l) => l.id === t) ??
      labels.find((l) => l.name?.toLowerCase() === t.toLowerCase()) ??
      labels.find((l) => l.id?.toLowerCase() === t.toLowerCase());
    if (hit?.id) ids.push(hit.id);
    else unknown.push(t);
  }
  return { ids, unknown };
}

export async function modifyLabels(
  accountSel: string | undefined,
  target: { messageIds?: string[]; threadId?: string },
  add: string[],
  remove: string[]
) {
  const acc = resolveAccount(accountSel);
  requireLabels(acc);
  const banned = add.filter((a) => FORBIDDEN_LABELS.includes(a.trim().toUpperCase()));
  if (banned.length) throw new Error(`Refusing to add ${banned.join(', ')}: this server does not trash or spam mail.`);
  if (!target.threadId && !target.messageIds?.length) throw new Error('Give message_ids or thread_id.');
  return call(acc, async (api) => {
    const labels = (await api.users.labels.list({ userId: 'me' })).data.labels ?? [];
    const a = resolveLabelIds(labels, add);
    const r = resolveLabelIds(labels, remove);
    const unknown = [...a.unknown, ...r.unknown];
    if (unknown.length) throw new Error(`Unknown label(s): ${unknown.join(', ')}. Create one with create_label, or see list_labels.`);
    if (target.threadId) {
      await api.users.threads.modify({
        userId: 'me',
        id: target.threadId,
        requestBody: { addLabelIds: a.ids, removeLabelIds: r.ids },
      });
    } else {
      await api.users.messages.batchModify({
        userId: 'me',
        requestBody: { ids: target.messageIds, addLabelIds: a.ids, removeLabelIds: r.ids },
      });
    }
    return {
      account: acc.email,
      ...(target.threadId ? { threadId: target.threadId } : { messages: target.messageIds!.length }),
      added: a.ids,
      removed: r.ids,
    };
  });
}

export async function createLabel(accountSel: string | undefined, name: string) {
  const acc = resolveAccount(accountSel);
  requireLabels(acc);
  return call(acc, async (api) => {
    const r = await api.users.labels.create({
      userId: 'me',
      requestBody: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
    });
    return { account: acc.email, id: r.data.id, name: r.data.name };
  });
}
