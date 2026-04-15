import { useEffect } from 'react';
import { startSyncQueue, stopSyncQueue } from '../services/syncQueueService';

export function useSync() {
  useEffect(() => {
    startSyncQueue();
    return () => stopSyncQueue();
  }, []);
}
