import { getAllDevices, updateDeviceSync } from '../database/repositories/deviceRepository';
import {
  enqueueDevice,
  claimNextPending,
  markDone,
  markFailed,
} from '../database/repositories/syncQueueRepository';
import { insertReadings } from '../database/repositories/readingRepository';
import { processReadingsForIncidents } from './thresholdService';
import {
  connect,
  disConnect,
  readThHistoryData,
  stopScan,
  startScan,
  onConnState,
  onThHistoryData,
} from './bluetoothService';
import { SYNC_INTERVAL_MS } from '../utils/constants';

/** device_id → pending setTimeout handle */
const deviceTimers = new Map<string, ReturnType<typeof setTimeout>>();
let isProcessing = false;
let started = false;

/**
 * Returns ms until next sync for a device.
 * - null / 0  → fire immediately (never synced)
 * - overdue   → fire immediately
 * - otherwise → ms remaining until last_sync + 10 min
 */
function msUntilNextSync(last_sync: number | null | undefined): number {
  if (!last_sync) return 0;
  const remaining = last_sync + SYNC_INTERVAL_MS - Date.now();
  return remaining > 0 ? remaining : 0;
}

/**
 * Arm a per-device setTimeout.
 * When it fires it only enqueues the device — processQueue does the actual work
 * and re-arms the timer once the sync is confirmed done.
 */
function armTimer(device_id: string, last_sync: number | null | undefined): void {
  const existing = deviceTimers.get(device_id);
  if (existing) clearTimeout(existing);

  const delay = msUntilNextSync(last_sync);

  const handle = setTimeout(async () => {
    deviceTimers.delete(device_id);
    try {
      const slot = Math.floor(Date.now() / SYNC_INTERVAL_MS);
      await enqueueDevice(device_id, slot, Date.now());
    } catch (e) {
      console.warn(`[SyncQueue] enqueue error for ${device_id}`, e);
    }
    processQueue();
  }, delay);

  deviceTimers.set(device_id, handle);
}

/** BLE sync: connect → readHistory → collect items → disconnect. */
function syncDevice(macAddress: string): Promise<any[]> {
  return new Promise((resolve, reject) => {
    let connSub: any;
    let histSub: any;

    const timer = setTimeout(() => {
      cleanup();
      disConnect(macAddress);
      reject(new Error('Sync timed out'));
    }, 25000);

    const cleanup = () => {
      clearTimeout(timer);
      connSub?.remove?.();
      histSub?.remove?.();
    };

    histSub = onThHistoryData((event: any) => {
      const items = Array.isArray(event)
        ? event
        : Array.isArray(event?.history) ? event.history : [];
      cleanup();
      disConnect(macAddress);
      resolve(items);
    });

    connSub = onConnState((event: any) => {
      if (!event || event.mac !== macAddress) return;
      if (event.state === 'connected_complete') {
        readThHistoryData(macAddress);
      } else if (event.state === 'password_error' || event.state === 'disconnected') {
        cleanup();
        reject(new Error(event.state));
      }
    });

    connect(macAddress);
  });
}

/**
 * Drain the pending queue serially.
 * After each device finishes (success or failure) re-arm its timer
 * using the fresh last_sync written to the DB.
 */
async function processQueue(): Promise<void> {
  if (isProcessing) return;
  isProcessing = true;
  stopScan();

  try {
    while (true) {
      const item = await claimNextPending();
      if (!item) break;

      const devices = await getAllDevices();
      const device = devices.find(d => d.device_id === item.device_id);

      if (!device) {
        await markFailed(item.queue_id, 'Device not found');
        continue;
      }

      try {
        // ── BLE sync ──────────────────────────────────────────────────────
        const historyItems = await syncDevice(device.mac_address);

        // ── Persist readings into the readings table ──────────────────────
        const readings = historyItems.map((h: any) => ({
          device_id: device.device_id,
          temperature: Number(h.temperature) || 0,
          humidity: h.humidity != null ? Number(h.humidity) : null,
          timestamp: Number(h.timestamp) || Date.now(),
        }));
        if (readings.length > 0) {
          await insertReadings(readings);
          // ── Evaluate thresholds and open/close incidents ────────────────
          await processReadingsForIncidents(device, readings);
        }

        // ── Update last_sync to NOW (the moment sync completed) ───────────
        const syncedAt = Date.now();
        await updateDeviceSync(device.device_id, syncedAt);
        await markDone(item.queue_id);

        // ── Re-arm this device's timer: fires 10 min from syncedAt ────────
        armTimer(device.device_id, syncedAt);

      } catch (err: any) {
        await markFailed(item.queue_id, err?.message ?? 'Unknown error');
        // Re-arm anyway so the device retries at the next 10-min window
        armTimer(device.device_id, device.last_sync ?? null);
      }
    }
  } finally {
    isProcessing = false;
    startScan();
  }
}

/** Boot: load all devices and arm a timer for each based on its last_sync. */
export async function startSyncQueue(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const devices = await getAllDevices();
    for (const d of devices) {
      armTimer(d.device_id, d.last_sync ?? null);
    }
  } catch (e) {
    console.warn('[SyncQueue] startSyncQueue error', e);
  }
}

/**
 * Call after inserting a new device.
 * last_sync is null → timer fires immediately for first sync.
 */
export function scheduleNewDevice(device_id: string): void {
  armTimer(device_id, null);
}

/** Clear all timers (e.g. on logout / unmount). */
export function stopSyncQueue(): void {
  for (const h of deviceTimers.values()) clearTimeout(h);
  deviceTimers.clear();
  started = false;
}
