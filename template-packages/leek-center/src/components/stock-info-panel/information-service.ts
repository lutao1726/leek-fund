import { RequestBridge } from '@/utils/requestBridge';
import { postMessage } from '@/utils/common';
import { uniqueAlphaNumericId } from '@/utils/uuid';
import type { LockupScope, StockInformationKind, StockInformationPage } from '../../../../../src/shared/stockInformation';

export function requestStockInformation(code: string, kind: StockInformationKind, page: number, refresh: boolean, signal: AbortSignal, scope: LockupScope = 'all'): Promise<StockInformationPage> {
  return requestInformation({ code, kind, page, refresh, ...(kind === 'lockups' ? { scope } : {}) }, signal);
}
export function requestWatchEvents(page: number, refresh: boolean, signal: AbortSignal): Promise<StockInformationPage> {
  return requestInformation({ watchlist: true, kind: 'events', page, refresh }, signal);
}
export function requestWatchLockups(page: number, refresh: boolean, signal: AbortSignal): Promise<StockInformationPage> {
  return requestInformation({ watchlist: true, kind: 'lockups', page, refresh }, signal);
}
function requestInformation(input: object, signal: AbortSignal): Promise<StockInformationPage> {
  const bridge = new RequestBridge((command, data) => postMessage(command === 'fetch' ? 'getStockInformation' : 'cancelStockInformation', data));
  const receive = (event: MessageEvent) => { if (event.data?.command === 'stockInformationResult') bridge.receive(event.data.data); };
  window.addEventListener('message', receive);
  return bridge.request(uniqueAlphaNumericId(), input, 90_000, signal)
    .finally(() => { window.removeEventListener('message', receive); bridge.dispose(); });
}
