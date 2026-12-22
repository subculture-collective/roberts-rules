/** What this needs from `window`. */
export interface LinkBrowser { location: { pathname: string; search: string; hash: string }; history: { replaceState(data: unknown, title: string, url?: string | URL | null): void } }

const PREFIX = '#token=';

/**
 * A personal link carries its single-use token after the `#`, which browsers do not send to any server (ADR 0013).
 * Called before the app renders: takes the token, and removes it from the address bar and this tab's history.
 */
export function takeLinkToken({ location, history }: LinkBrowser): string | undefined {
  const { hash } = location;
  if (!hash.startsWith(PREFIX)) return undefined;
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  return hash.slice(PREFIX.length) || undefined;
}
