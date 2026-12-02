import type { BrowserContext } from '@playwright/test';

/** Page-level synthetic routes take precedence; all unmatched external HTTP is blocked. */
export async function localBrowserNetworkOnly(context: BrowserContext) {
  await context.route(
    (url) =>
      ['http:', 'https:'].includes(url.protocol) &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
    (route) => route.abort('blockedbyclient'),
  );
}
