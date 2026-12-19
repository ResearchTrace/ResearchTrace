export interface QueueStatus {
  pending: number;
  active: number;
}

export interface BoundedQueue<T> {
  enqueue: (item: T, key: string) => boolean;
  status: () => QueueStatus;
}

export function createBoundedQueue<T>(
  concurrency: number,
  worker: (item: T) => Promise<void>,
  onChange: (status: QueueStatus) => void = () => undefined,
): BoundedQueue<T> {
  const limit = Math.max(1, Math.min(8, Math.floor(concurrency) || 1));
  const items: Array<{ item: T; key: string }> = [];
  const keys = new Set<string>();
  let active = 0;

  const status = (): QueueStatus => ({ pending: items.length, active });
  const notify = () => onChange(status());
  const pump = () => {
    while (active < limit && items.length) {
      const current = items.shift()!;
      active += 1;
      notify();
      void worker(current.item).catch(() => undefined).finally(() => {
        active -= 1;
        keys.delete(current.key);
        notify();
        pump();
      });
    }
    notify();
  };

  return {
    enqueue(item, key) {
      if (keys.has(key)) return false;
      keys.add(key);
      items.push({ item, key });
      pump();
      return true;
    },
    status,
  };
}
