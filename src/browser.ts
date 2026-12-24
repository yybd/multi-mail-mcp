import { spawn } from 'node:child_process';

/** Opens a page in the user's browser; BROWSER names another command to open it with. */
export function openBrowser(url: string): void {
  const own = process.env.BROWSER;
  const cmd = own || (process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open');
  const args = !own && process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true })
      .on('error', () => {}) // no browser on this machine
      .unref();
  } catch {
    /* whoever called says what to do without a browser */
  }
}
