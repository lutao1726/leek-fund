import Jin10FlushService from './impl/Jin10FlushService';
import XuanGuBaoFlushService from './impl/XuanGuBaoFLushServices';
import ClsFlushService from './impl/ClsFlushService';
import { EventEmitter } from 'events';
import type { SummaryNewsInput } from '../../shared/dailySummary';
import type { Jin10Flash } from '../../service/jin10Flash';
import NewsFlushServiceAbstractClass, {
  FlashNewsServerInterface,
} from './NewsFlushServiceAbstractClass';



let instance: FlashNewsDaemon | undefined;
const newsUpdates = new EventEmitter();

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
    newsUpdates.on('change', listener);
    return () => newsUpdates.off('change', listener);
  }

  static publishJin10History(entries: Jin10Flash[]) {
    for (const service of instance?.flushServices ?? []) {
      if (service instanceof Jin10FlushService) service.publishHistory(entries);
    }
  }

  static KillAllServer() {
    if (instance) {
      instance.depServers.forEach((dep) => {
        dep.destroy();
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
      return dep.print.apply(dep, [params[0], params[1]]);
    });

    if (instance.isDestroy) {
      instance.initServices();
    }
    return function cancelServer() {
      instance?.depServers.delete(dep);
      instance?.tryDestroy();
    };
  }

  initServices() {
    // 暂时不要金十快讯，金十更适合期货。
    this.flushServices.add(new Jin10FlushService(this));
    this.flushServices.add(new XuanGuBaoFlushService(this));
    this.flushServices.add(new ClsFlushService(this));
    this.isDestroy = false;
  }

  print(news: string, source?: { type: string; data: any; time: number }) {
    this.caches.unshift([news, source, Date.now()]);
    this.caches = this.caches.slice(0, 100);
    newsUpdates.emit('change');
    this.depServers.forEach((dep) => {
      dep.print(news, source);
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
    this.caches.length = 0;
    this.flushServices.forEach((service) => {
      service.destroy();
    });
    this.flushServices.clear();
    this.isDestroy = true;
    newsUpdates.emit('change');
  }

  reload() {}
}
