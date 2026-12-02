import type { History } from 'history';
import { createLocation } from 'history';

const routes = new Set(['/author-review', '/learning', '/agent', '/my-stocks', '/portfolio', '/research', '/daily-summary',
  '/settings', '/market-overview', '/market-map', '/stock-changes', '/sector-boards', '/limit-up']);

/** Native opens replace by default; explicit research drill-downs preserve their source entry. */
export function applyWebviewNavigation(message: unknown, history: Pick<History, 'push' | 'replace' | 'location'>, selectStock: (code: string) => void): boolean {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  const envelope = message as { command?: unknown; data?: unknown };
  if (envelope.command !== 'navigate' || !envelope.data || typeof envelope.data !== 'object' || Array.isArray(envelope.data)) return false;
  const data = envelope.data as { route?: unknown; code?: unknown; mode?: unknown };
  if (typeof data.route !== 'string') return false;
  const pathname = data.route.split(/[?#]/)[0].replace(/\/$/, '');
  if (!routes.has(pathname) && !/^\/sector-boards\/BK\d{4}$/.test(pathname)) return false;
  if (typeof data.code === 'string' && data.code) selectStock(data.code);
  if (data.mode === 'push') {
    const target = createLocation(data.route);
    const current = history.location.pathname.replace(/\/$/, '') + history.location.search + history.location.hash;
    const destination = target.pathname.replace(/\/$/, '') + target.search + target.hash;
    if (current !== destination) {
      const source = { key: history.location.key, route: history.location.pathname + history.location.search + history.location.hash };
      history.push(data.route, { leekNavigationSource: source });
    }
  } else history.replace(data.route);
  return true;
}

/** Verify the actual adjacent MemoryRouter entry before offering a return action. */
export function canReturnToNavigationSource(history: Pick<History, 'location'>, location = history.location): boolean {
  const state = location.state as { leekNavigationSource?: { key?: unknown; route?: unknown } } | undefined;
  const source = state?.leekNavigationSource;
  const memory = history as typeof history & { index?: number; entries?: History['location'][] };
  if (!source || typeof source.key !== 'string' || !source.key || typeof source.route !== 'string' ||
    !Array.isArray(memory.entries) || typeof memory.index !== 'number' || !Number.isInteger(memory.index) || memory.index < 1 || memory.index >= memory.entries.length) return false;
  const previous = memory.entries[memory.index - 1], current = memory.entries[memory.index];
  return !!previous && !!current && current.key === location.key && previous.key === source.key &&
    previous.pathname + previous.search + previous.hash === source.route;
}
