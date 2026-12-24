// The stdio server of a session, on an invented mailbox: $MULTI_MAIL_HOME/mailbox.json holds
// [{ id, account, labels, from, auth, full }], and a mail's position is its place in the list.

import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { sessionServer } from '../src/watch-server.js';

const home = process.env.MULTI_MAIL_HOME!;
const box = (): any[] => JSON.parse(readFileSync(join(home, 'mailbox.json'), 'utf8'));

serveStdio(
  sessionServer(
    {
      position: async () => String(box().length),
      added: async (account, since) => {
        const all = box();
        return { ids: all.slice(Number(since)).filter((m) => m.account === account).map((m) => m.id), position: String(all.length) };
      },
      meta: async (_account, id) => box().find((m) => m.id === id),
      read: async (account, id) => ({ account, ...box().find((m) => m.id === id).full }),
      file: async (_account, id, partId) => {
        const f = box().find((m) => m.id === id).files?.[partId];
        if (!f) throw new Error('Attachment not found.');
        return f;
      },
      draft: async (c) => appendFileSync(join(home, 'drafts.jsonl'), JSON.stringify(c) + '\n'),
    },
    100
  )
);
