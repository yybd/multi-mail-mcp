// Building outgoing RFC 5322 messages and reading incoming Gmail payloads.
// Everything is UTF-8 safe, so Hebrew subjects, names and bodies survive.

import type { gmail_v1 } from '@googleapis/gmail';

// ---------- outgoing ----------

const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);

/** RFC 2047 encoded-words, split so no chunk breaks a UTF-8 character. */
export function encodeHeader(value: string): string {
  if (isAscii(value)) return value;
  const chunks: string[] = [];
  let cur = '';
  for (const ch of value) {
    if (Buffer.byteLength(cur + ch, 'utf8') > 45) {
      chunks.push(cur);
      cur = '';
    }
    cur += ch;
  }
  if (cur) chunks.push(cur);
  return chunks.map((c) => `=?UTF-8?B?${Buffer.from(c, 'utf8').toString('base64')}?=`).join('\r\n ');
}

/** RFC 2047 words on one line, for a quoted parameter, where folding is not allowed. */
const encodedWords = (value: string) => encodeHeader(value).replace(/\r\n /g, ' ');

/** "Name <a@b.c>" or "a@b.c" — encodes a non-ASCII display name. */
export function encodeAddress(addr: string): string {
  const m = addr.match(/^\s*"?(.*?)"?\s*<([^<>]+)>\s*$/);
  if (!m) return addr.trim();
  const [, name, email] = m;
  if (!name) return email.trim();
  return `${isAscii(name) ? `"${name.replace(/"/g, '\\"')}"` : encodeHeader(name)} <${email.trim()}>`;
}

function b64Lines(s: string | Buffer): string {
  return (typeof s === 'string' ? Buffer.from(s, 'utf8') : s).toString('base64').replace(/.{76}/g, '$&\r\n');
}

const boundary = () => `mm_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

const MIME_TYPES: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  md: 'text/markdown',
  html: 'text/html',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  zip: 'application/zip',
};

/** Content-Type for a file name, by its extension. */
export function mimeTypeFor(filename: string): string {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

/**
 * Content-Disposition for an attachment. ASCII names go in plain; others get RFC 2231
 * (filename*=UTF-8''…, read by Gmail and modern clients) and an RFC 2047 filename= for
 * older ones.
 */
export function attachmentDisposition(filename: string): string {
  if (isAscii(filename) && !/["\\]/.test(filename)) return `attachment; filename="${filename}"`;
  const star = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment;\r\n filename="${encodedWords(filename)}";\r\n filename*=UTF-8''${star}`;
}

export interface OutgoingFile {
  filename: string;
  data: Buffer;
  mimeType?: string;
}

/** Turn "a@x, b@y" or ["a@x", "b@y"] into a clean list. */
export function addressList(v?: string | string[]): string[] {
  if (!v) return [];
  const src = Array.isArray(v) ? v : [v];
  const out: string[] = [];
  for (const s of src) {
    // split on , or ; outside "quotes" and <angle brackets>
    let cur = '';
    let quoted = false;
    let angle = false;
    for (const ch of s) {
      if (ch === '"' && !angle) quoted = !quoted;
      else if (ch === '<' && !quoted) angle = true;
      else if (ch === '>' && !quoted) angle = false;
      if ((ch === ',' || ch === ';') && !quoted && !angle) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

export interface Outgoing {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string;
  references?: string;
  attachments?: OutgoingFile[];
}

/** Returns the message as base64url, ready for Gmail's `raw` field. */
export function buildRaw(m: Outgoing): string {
  return Buffer.from(buildMessage(m), 'utf8').toString('base64url');
}

/** The whole RFC 5322 message, CRLF line endings, ASCII only. */
export function buildMessage(m: Outgoing): string {
  const headers: string[] = [
    `From: ${encodeAddress(m.from)}`,
    `To: ${m.to.map(encodeAddress).join(', ')}`,
  ];
  if (m.cc?.length) headers.push(`Cc: ${m.cc.map(encodeAddress).join(', ')}`);
  if (m.bcc?.length) headers.push(`Bcc: ${m.bcc.map(encodeAddress).join(', ')}`);
  headers.push(`Subject: ${encodeHeader(m.subject)}`);
  if (m.inReplyTo) headers.push(`In-Reply-To: ${m.inReplyTo}`);
  if (m.references) headers.push(`References: ${m.references}`);
  headers.push('MIME-Version: 1.0');

  // The text (or text + HTML) part, as its own headers and body.
  let partHeaders: string[];
  let partBody: string;
  if (m.html) {
    const b = boundary();
    partHeaders = [`Content-Type: multipart/alternative; boundary="${b}"`];
    partBody = [
      `--${b}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      b64Lines(m.text),
      `--${b}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      b64Lines(m.html),
      `--${b}--`,
      '',
    ].join('\r\n');
  } else {
    partHeaders = ['Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64'];
    partBody = b64Lines(m.text);
  }

  let body: string;
  if (m.attachments?.length) {
    const b = boundary();
    headers.push(`Content-Type: multipart/mixed; boundary="${b}"`);
    const parts = [[...partHeaders, '', partBody].join('\r\n')];
    for (const f of m.attachments) {
      const type = f.mimeType ?? mimeTypeFor(f.filename);
      parts.push(
        [
          `Content-Type: ${type};\r\n name="${encodedWords(f.filename).replace(/["\\]/g, '_')}"`,
          `Content-Disposition: ${attachmentDisposition(f.filename)}`,
          'Content-Transfer-Encoding: base64',
          '',
          b64Lines(f.data),
        ].join('\r\n')
      );
    }
    body = parts.map((p) => `--${b}\r\n${p}\r\n`).join('') + `--${b}--\r\n`;
  } else {
    headers.push(...partHeaders);
    body = partBody;
  }
  return `${headers.join('\r\n')}\r\n\r\n${body}`;
}

// ---------- incoming ----------

export function header(msg: gmail_v1.Schema$Message, name: string): string | undefined {
  const n = name.toLowerCase();
  return msg.payload?.headers?.find((h) => h.name?.toLowerCase() === n)?.value ?? undefined;
}

function decode(data?: string | null): string {
  return data ? Buffer.from(data, 'base64url').toString('utf8') : '';
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, txt) => `${txt} (${href})`)
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface Attachment {
  /** Pass to get_attachment to fetch this one. Stable for a given message. */
  partId: string;
  filename: string;
  mimeType: string;
  size: number;
}

export function extractBody(payload?: gmail_v1.Schema$MessagePart): { text: string; attachments: Attachment[] } {
  let text = '';
  let html = '';
  const attachments: Attachment[] = [];
  const walk = (p?: gmail_v1.Schema$MessagePart) => {
    if (!p) return;
    if (p.filename && (p.body?.attachmentId || p.body?.size)) {
      attachments.push({ partId: p.partId ?? '', filename: p.filename, mimeType: p.mimeType ?? '', size: p.body?.size ?? 0 });
    } else if (p.mimeType === 'text/plain' && p.body?.data && !text) {
      text = decode(p.body.data);
    } else if (p.mimeType === 'text/html' && p.body?.data && !html) {
      html = decode(p.body.data);
    }
    p.parts?.forEach(walk);
  };
  walk(payload);
  return { text: text.trim() || htmlToText(html), attachments };
}

/** Every part that carries a file, with the ids needed to download it. */
export function attachmentParts(payload?: gmail_v1.Schema$MessagePart): gmail_v1.Schema$MessagePart[] {
  const out: gmail_v1.Schema$MessagePart[] = [];
  const walk = (p?: gmail_v1.Schema$MessagePart) => {
    if (!p) return;
    if (p.filename && (p.body?.attachmentId || p.body?.size)) out.push(p);
    p.parts?.forEach(walk);
  };
  walk(payload);
  return out;
}

/** A file name that cannot climb out of a folder or hide as a dotfile. */
export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').trim();
  return clean.slice(0, 200) || 'attachment';
}
