// Offline checks: MIME encoding, account selection, and the MCP surface over stdio and HTTP.
// No Google account is needed — the Gmail calls themselves are not exercised here.

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const home = mkdtempSync(join(tmpdir(), 'multi-mail-test-'));
process.env.MULTI_MAIL_HOME = home;
mkdirSync(join(home, 'accounts'), { recursive: true });
writeFileSync(join(home, 'credentials.json'), JSON.stringify({ installed: { client_id: 'x', client_secret: 'y' } }));
for (const [email, alias] of [['me.work@gmail.com', 'work'], ['me.home@gmail.com', 'home']]) {
  writeFileSync(join(home, 'accounts', `${email}.json`), JSON.stringify({ email, alias, tokens: { refresh_token: 'r', ...(alias === 'home' ? { scope: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/calendar.events' } : {}) }, added: '2026-11-07' }));
}

const { buildRaw, encodeAddress, addressList, extractBody, htmlToText, safeFilename, mimeTypeFor } = await import('../src/mime.js');
const { formatSender, resolveLabelIds, resolveAttachment } = await import('../src/gmail.js');
const { toInstant, formatInTz, mergeBusy, freeSlots } = await import('../src/calendar.js');
const { resolveAccount, senderOf, isOwnAddress } = await import('../src/config.js');

// --- MIME ---
const raw = Buffer.from(
  buildRaw({ from: 'me.work@gmail.com', to: ['ישראל ישראלי <a@b.com>'], subject: 'שלום עולם — בדיקה ארוכה מאוד של נושא בעברית שחייב להתפצל', text: 'גוף ההודעה\nשורה שנייה' }),
  'base64url'
).toString('utf8');
assert.match(raw, /^Subject: =\?UTF-8\?B\?/m);
const subj = raw.match(/^Subject: ([\s\S]*?)\r\n(?=\S)/m)![1];
const decoded = subj.split(/\r\n /).map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');
assert.equal(decoded, 'שלום עולם — בדיקה ארוכה מאוד של נושא בעברית שחייב להתפצל');
const body = raw.split('\r\n\r\n')[1].replace(/\r\n/g, '');
assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'גוף ההודעה\nשורה שנייה');
assert.match(encodeAddress('ישראל <a@b.com>'), /^=\?UTF-8\?B\?.+\?= <a@b\.com>$/);
assert.equal(encodeAddress('"Bob, Jr" <b@c.com>'), '"Bob, Jr" <b@c.com>');
assert.deepEqual(addressList('a@x.com, "Smith, J" <j@y.com>; c@z.com'), ['a@x.com', '"Smith, J" <j@y.com>', 'c@z.com']);
const html = Buffer.from('<p>שלום&nbsp;<b>עולם</b></p><a href="https://x.y">קישור</a>').toString('base64url');
assert.equal(extractBody({ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: html } }] }).text, 'שלום עולם\nקישור (https://x.y)');
assert.equal(htmlToText('a &#1488; &amp; b'), 'a א & b');
const withAtt = extractBody({ mimeType: 'multipart/mixed', parts: [
  { partId: '0', mimeType: 'text/plain', body: { data: Buffer.from('hi').toString('base64url') } },
  { partId: '1', mimeType: 'application/pdf', filename: 'חשבונית.pdf', body: { attachmentId: 'A', size: 1234 } },
] });
assert.deepEqual(withAtt.attachments, [{ partId: '1', filename: 'חשבונית.pdf', mimeType: 'application/pdf', size: 1234 }]);
assert.equal(safeFilename('../../etc/passwd'), 'passwd');
assert.equal(safeFilename('..\\..\\x:y?.pdf'), 'x_y_.pdf');
assert.equal(safeFilename('.hidden'), 'hidden');
assert.equal(safeFilename(''), 'attachment');
console.log('✓ mime');

// --- outgoing attachments: multipart/mixed, Hebrew file name, threading headers kept ---
const docx = Buffer.alloc(5000, 7);
const withFile = Buffer.from(
  buildRaw({
    from: 'me.work@gmail.com', to: ['a@b.com'], subject: 'Re: דוח', text: 'מצורף', html: '<p>מצורף</p>',
    inReplyTo: '<x@y>', references: '<w@y> <x@y>',
    attachments: [{ filename: 'דוח בדיקה — רחל.docx', data: docx }],
  }),
  'base64url'
).toString('utf8');
assert.ok(/^[\x00-\x7f]*$/.test(withFile), 'message is pure ASCII');
assert.match(withFile, /^In-Reply-To: <x@y>$/m);
assert.match(withFile, /^References: <w@y> <x@y>$/m);
const mixed = withFile.match(/^Content-Type: multipart\/mixed; boundary="([^"]+)"$/m)![1];
const mparts = withFile.split(`--${mixed}`);
assert.equal(mparts.length, 4); // preamble, body, file, closing "--"
assert.match(mparts[1], /Content-Type: multipart\/alternative/);
const filePart = mparts[2];
assert.match(filePart, /Content-Type: application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document;/);
const star = filePart.match(/filename\*=UTF-8''(\S+)/)![1];
assert.equal(decodeURIComponent(star), 'דוח בדיקה — רחל.docx');
const fb = filePart.match(/ filename="([^"]+)"/)![1];
assert.equal(fb.split(' ').map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join(''), 'דוח בדיקה — רחל.docx');
const fileB64 = filePart.split('\r\n\r\n')[1];
assert.ok(fileB64.trim().split('\r\n').every((l) => l.length <= 76));
assert.deepEqual(Buffer.from(fileB64.replace(/\s/g, ''), 'base64'), docx);
assert.equal(mimeTypeFor('a.PDF'), 'application/pdf');
assert.equal(mimeTypeFor('noext'), 'application/octet-stream');
console.log('✓ attachments: multipart/mixed, Hebrew name (RFC 2231 + 2047), threading kept');

// --- attachment folder guard ---
const allowed = join(home, 'allowed');
const outside = join(home, 'outside');
mkdirSync(join(allowed, 'sub'), { recursive: true });
mkdirSync(outside);
writeFileSync(join(allowed, 'sub', 'דוח.docx'), 'x');
writeFileSync(join(outside, 'secret.txt'), 's');
symlinkSync(join(outside, 'secret.txt'), join(allowed, 'link.txt'));
const okFile = await resolveAttachment(join(allowed, 'sub', 'דוח.docx'), [allowed]);
assert.equal(okFile.size, 1);
await assert.rejects(resolveAttachment(join(allowed, 'sub', 'דוח.docx'), []), /Attachments are off/);
await assert.rejects(resolveAttachment(join(outside, 'secret.txt'), [allowed]), /outside/);
await assert.rejects(resolveAttachment(join(allowed, '..', 'outside', 'secret.txt'), [allowed]), /outside/);
await assert.rejects(resolveAttachment(join(allowed, 'link.txt'), [allowed]), /leads outside/);
await assert.rejects(resolveAttachment('sub/דוח.docx', [allowed]), /absolute/);
await assert.rejects(resolveAttachment(join(allowed, 'sub'), [allowed]), /Not a regular file/);
await assert.rejects(resolveAttachment(join(allowed, 'nope.pdf'), [allowed]), /No such file/);
console.log('✓ attachment guard: off when unset, ".." and symlinks refused');

const labels = [{ id: 'UNREAD', name: 'UNREAD' }, { id: 'INBOX', name: 'INBOX' }, { id: 'Label_7', name: 'Projects/Acme' }];
assert.deepEqual(resolveLabelIds(labels, ['projects/acme', 'unread', 'Label_7', 'nope']), { ids: ['Label_7', 'UNREAD', 'Label_7'], unknown: ['nope'] });
console.log('✓ label names');

// --- calendar time math (pure) ---
const TZ = 'Asia/Jerusalem';
assert.equal(toInstant('2026-11-09T14:30', TZ).toISOString(), '2026-11-09T12:30:00.000Z'); // winter, +02:00
assert.equal(toInstant('2026-07-01T09:00', TZ).toISOString(), '2026-07-01T06:00:00.000Z'); // summer, +03:00
assert.equal(toInstant('2026-11-09T14:30:00Z', TZ).toISOString(), '2026-11-09T14:30:00.000Z');
assert.equal(formatInTz(new Date('2026-11-09T12:30:00Z'), TZ), '2026-11-09T14:30:00+02:00');
assert.throws(() => toInstant('tomorrow', TZ), /Not a valid time/);
const H = (t: string) => toInstant(t, TZ).getTime();
assert.deepEqual(mergeBusy([{ start: 5, end: 10 }, { start: 1, end: 6 }, { start: 20, end: 30 }]), [{ start: 1, end: 10 }, { start: 20, end: 30 }]);
const slots = freeSlots(
  [{ start: H('2026-11-09T10:00'), end: H('2026-11-09T11:00') }, { start: H('2026-11-09T10:30'), end: H('2026-11-09T12:00') }],
  { start: H('2026-11-09T00:00'), end: H('2026-11-11T00:00') },
  TZ,
  { minutes: 60, dayStart: '09:00', dayEnd: '18:00', weekdays: [0, 1, 2, 3, 4], maxSlots: 10 }
).map((x) => [formatInTz(new Date(x.start), TZ).slice(5, 16), formatInTz(new Date(x.end), TZ).slice(11, 16)]);
// Monday 9th: 09-10 free, busy 10-12 (merged), 12-18 free; Tuesday 10th: whole day.
assert.deepEqual(slots, [['11-09T09:00', '10:00'], ['11-09T12:00', '18:00'], ['11-10T09:00', '18:00']]);
const fri = freeSlots([], { start: H('2026-11-13T00:00'), end: H('2026-11-15T00:00') }, TZ, { minutes: 30, dayStart: '09:00', dayEnd: '18:00', weekdays: [0, 1, 2, 3, 4], maxSlots: 5 });
assert.equal(fri.length, 0); // Friday and Saturday are excluded
console.log('✓ calendar time math');

// --- accounts ---
assert.equal(resolveAccount('work').email, 'me.work@gmail.com');
assert.equal(resolveAccount('me.home').email, 'me.home@gmail.com');
assert.equal(resolveAccount('ME.HOME@gmail.com').email, 'me.home@gmail.com');
assert.throws(() => resolveAccount(), /Several accounts/);
assert.throws(() => resolveAccount('nobody'), /Unknown account/);
console.log('✓ account selection');

// --- MCP over stdio ---
const EXPECTED = ['create_draft', 'create_event', 'create_label', 'fetch', 'find_free_time', 'get_attachment', 'list_accounts', 'list_drafts', 'list_events', 'list_labels', 'modify_labels', 'read_email', 'read_thread', 'search', 'search_emails', 'send_draft', 'send_email'];
const DRAFTS_ONLY = EXPECTED.filter((t) => !t.startsWith('send_'));
const env = { ...process.env, MULTI_MAIL_HOME: home, MULTI_MAIL_ATTACH_DIRS: '' } as Record<string, string>;
const stdio = new Client({ name: 'test', version: '0' });
await stdio.connect(new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/server.ts'], env }));
const tools = (await stdio.listTools()).tools.map((t) => t.name).sort();
assert.deepEqual(tools, EXPECTED);
const accs = await stdio.callTool({ name: 'list_accounts', arguments: {} });
assert.match((accs.content as any)[0].text, /me\.work@gmail\.com/);
const noAcc = await stdio.callTool({ name: 'read_email', arguments: { message_id: 'x' } });
assert.equal(noAcc.isError, true);
assert.match((noAcc.content as any)[0].text, /Several accounts/);
const lbl = await stdio.callTool({ name: 'modify_labels', arguments: { account: 'work', message_ids: ['x'], remove: ['UNREAD'] } });
assert.equal(lbl.isError, true);
assert.match((lbl.content as any)[0].text, /Labels are not enabled .*--labels/);
const trash = await stdio.callTool({ name: 'modify_labels', arguments: { account: 'home', message_ids: ['x'], add: ['trash'] } });
assert.equal(trash.isError, true);
assert.match((trash.content as any)[0].text, /Refusing to add trash/);
const cal = await stdio.callTool({ name: 'list_events', arguments: { account: 'work', from: '2026-11-09', to: '2026-11-10' } });
assert.equal(cal.isError, true);
assert.match((cal.content as any)[0].text, /Calendar is not enabled .*--calendar/);
await stdio.close();
console.log('✓ stdio:', tools.length, 'tools; labels need --labels; TRASH refused; calendar needs --calendar');

// --- the same server, to a client on the newer protocol revision ---
{
  const connect = async (versionNegotiation?: { mode: 'auto' }) => {
    const c = new Client({ name: 'test', version: '0' }, versionNegotiation ? { versionNegotiation } : {});
    await c.connect(new StdioClientTransport({ command: 'npx', args: ['tsx', 'src/main.ts'], env }));
    return c;
  };
  const [older, newer] = await Promise.all([connect(), connect({ mode: 'auto' })]);
  assert.equal(older.getNegotiatedProtocolVersion(), '2025-11-25');
  assert.equal(newer.getNegotiatedProtocolVersion(), '2026-07-28');
  assert.deepEqual((await newer.listTools()).tools, (await older.listTools()).tools);
  assert.equal(newer.getInstructions(), older.getInstructions());
  const ask = { name: 'list_accounts', arguments: {} };
  assert.deepEqual((await newer.callTool(ask)).content, (await older.callTool(ask)).content);
  await Promise.all([older.close(), newer.close()]);
}
console.log('✓ stdio: the same tools and answers on protocol 2025-11-25 and 2026-07-28');

// --- drafts-only: the send tools are not there at all ---
for (const how of [{ args: ['tsx', 'src/main.ts', '--drafts-only'], env }, { args: ['tsx', 'src/main.ts'], env: { ...env, MULTI_MAIL_SEND: 'off' } }]) {
  const c = new Client({ name: 'test', version: '0' });
  await c.connect(new StdioClientTransport({ command: 'npx', args: how.args, env: how.env }));
  assert.deepEqual((await c.listTools()).tools.map((t) => t.name).sort(), DRAFTS_ONLY);
  const acc = JSON.parse(((await c.callTool({ name: 'list_accounts', arguments: {} })).content as any)[0].text);
  assert.equal(acc.sending, 'off (drafts only)');
  const draftTool = (await c.listTools()).tools.find((t) => t.name === 'create_draft')!;
  assert.ok((draftTool.inputSchema.properties as any).attachments, 'create_draft takes attachments in drafts-only mode');
  const refused = await c.callTool({ name: 'create_draft', arguments: { account: 'work', to: 'a@b.com', subject: 's', body: 'b', attachments: ['/etc/passwd'] } });
  assert.equal(refused.isError, true);
  assert.match((refused.content as any)[0].text, /Attachments are off/);
  await c.close();
}
console.log('✓ drafts-only (flag and env): no send tools');

// --- sender ---
const plain = resolveAccount('work');
assert.equal(senderOf(plain), 'me.work@gmail.com');
const aliased = { ...plain, from: '"Support" <support@x.com>' };
assert.equal(senderOf(aliased), '"Support" <support@x.com>');
assert.ok(isOwnAddress(aliased, 'Support <SUPPORT@x.com>') && isOwnAddress(aliased, 'me.work@gmail.com'));
assert.ok(!isOwnAddress(plain, 'support@x.com'));
// an address inside someone's display name is not their address
assert.ok(!isOwnAddress(plain, '"Me <me.work@gmail.com>" <other@y.com>'));
assert.equal(formatSender('a@x.com', ''), 'a@x.com');
assert.equal(encodeAddress(formatSender('a@x.com', 'Smith, Jo "JJ" (x)')), '"Smith, Jo \\"JJ\\" (x)" <a@x.com>');
assert.equal(encodeAddress(formatSender('a@x.com', 'Evil\r\nBcc: <b@y.com>')), '"EvilBcc: b@y.com" <a@x.com>');
const hebrewName = 'ד"ר כהן, חברה לדוגמה בע"מ';
const hebrewFrom = encodeAddress(formatSender('a@x.com', hebrewName));
assert.ok(hebrewFrom.endsWith(' <a@x.com>') && /^[\x20-\x7e\r\n]*$/.test(hebrewFrom));
assert.equal(
  [...hebrewFrom.matchAll(/=\?UTF-8\?B\?(.*?)\?=/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8')).join(''),
  hebrewName
);
console.log('✓ sender: the mailbox by default, else its "from"; both count as own');

// --- MCP over HTTP ---
const TOKEN = 'test-token-0123456789-abcdefghij';
const port = 39000 + Math.floor(Math.random() * 500);
const srv = spawn('npx', ['tsx', 'src/http.ts'], { env: { ...env, MCP_AUTH_TOKEN: TOKEN, PORT: String(port) }, stdio: 'pipe' });
await new Promise<void>((res, rej) => {
  srv.stdout.on('data', (d) => String(d).includes('listening') && res());
  srv.on('exit', (c) => rej(new Error(`http exited ${c}`)));
});
const base = `http://127.0.0.1:${port}`;
const ping = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const post = (url: string, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(ping) });
assert.equal((await post(`${base}/mcp`)).status, 401);
assert.equal((await post(`${base}/mcp?api_key=wrong`)).status, 401);
assert.equal((await post(`${base}/mcp?api_key=${TOKEN}`)).status, 200);
const http = new Client({ name: 'test', version: '0' });
await http.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
assert.deepEqual((await http.listTools()).tools.map((t) => t.name).sort(), EXPECTED);
const s = await http.callTool({ name: 'search', arguments: { query: 'x' } });
assert.equal(s.isError, true); // fake tokens → Google rejects; the error must come back as a tool error, not a crash
await http.close();
srv.kill();
console.log('✓ http: auth enforced, tools listed');

// --- HTTP refuses to start without a token ---
const bad = spawn('npx', ['tsx', 'src/http.ts'], { env: { ...env, MCP_AUTH_TOKEN: '' } });
assert.equal(await new Promise((r) => bad.on('exit', r)), 1);
console.log('✓ http refuses to start without MCP_AUTH_TOKEN');
console.log('\nall tests passed');
