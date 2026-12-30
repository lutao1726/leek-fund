import Jin10FlushService from './impl/Jin10FlushService';
import XuanGuBaoFlushService from './impl/XuanGuBaoFLushServices';
import ClsFlushService from './impl/ClsFlushService';
import { EventEmitter } from 'events';
import Log from '../../shared/log';
import type { SummaryNewsInput } from '../../shared/dailySummary';
import type { Jin10Flash } from '../../service/jin10Flash';
import NewsFlushServiceAbstractClass, {
  FlashNewsServerInterface,
} from './NewsFlushServiceAbstractClass';



let instance: FlashNewsDaemon | undefined;
const newsUpdates = new EventEmitter();

function notify(action: () => void) {
  try { action(); }
    catch { Log.warn('快讯回调执行失败'); }
}

export default class FlashNewsDaemon {
  public depServers = new Set<FlashNewsServerInterface>();
  public flushServices = new Set<NewsFlushServiceAbstractClass>();
  public caches: any[][] = [];

  isDestroy = false;

  constructor() {
    this.initServices();
  }

  /** Observing cached news never starts an additional poller. */
  static cachedNews(): SummaryNewsInput[] {
    return (instance?.caches || []).map(([content, source, receivedAt]) => ({ content, source, receivedAt }));
  }

  static onNews(listener: () => void): () => void {
    const safeListener = () => notify(listener);
    newsUpdates.on('change', safeListener);
    return () => newsUpdates.off('change', safeListener);
  }

  static publishJin10History(entries: Jin10Flash[]) {
    for (const service of instance?.flushServices ?? []) {
      if (service instanceof Jin10FlushService) service.publishHistory(entries);
    }
  }

  static KillAllServer() {
    if (instance) {
      instance.depServers.forEach((dep) => {
        notify(() => dep.destroy());
        instance?.depServers.delete(dep);
      });
      instance.destroy();
    }
  }

  static registerServer(dep: FlashNewsServerInterface) {
    if (!instance) {
      instance = new FlashNewsDaemon();
    }

    instance.depServers.add(dep);
    [...instance.caches].reverse().forEach((params) => {
      notify(() => dep.print(params[0], params[1]));
    });

    if (instance.isDestroy) {
      instance.initServices();
    }
    const daemon = instance;
    return function cancelServer() {
      if (daemon.depServers.delete(dep)) daemon.tryDestroy();
    };
  }

  initServices() {
    if (this.flushServices.size) return;
    this.isDestroy = false;
    this.flushServices.add(new Jin10FlushService(this));
    this.flushServices.add(new XuanGuBaoFlushService(this));
    this.flushServices.add(new ClsFlushService(this));
  }

  print(news: string, source?: { type: string; data: any; time: number }) {
    if (this.isDestroy) return;
    this.caches.unshift([news, source, Date.now()]);
    this.caches = this.caches.slice(0, 100);
    newsUpdates.emit('change');
    this.depServers.forEach((dep) => {
      notify(() => dep.print(news, source));
    });
  }

  tryDestroy() {
    if (this.depServers.size < 1) {
      this.destroy();
    }
  }

  /**
   * 销毁
   */
  destroy() {
    if (this.isDestroy) return;
    this.isDestroy = true;
    this.caches.length = 0;
    const services = [...this.flushServices];
    this.flushServices.clear();
    services.forEach(service => notify(() => service.destroy()));
    newsUpdates.emit('change');
  }

  reload() {}
}
