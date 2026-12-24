#!/usr/bin/env node
// stdio entry point — Claude Desktop and Claude Code run this as a local process.

import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { sessionServer } from './watch-server.js';

// Speaks protocol revision 2026-07-28, and the earlier ones with clients that open with `initialize`.
serveStdio(sessionServer(), { onerror: (err) => console.error('mcp:', err.message) });
