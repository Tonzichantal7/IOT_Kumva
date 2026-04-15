import { getReadyDb } from '../db';

export interface SyncQueueItem {
  queue_id: number;
  device_id: string;
  sync_slot: number;
  scheduled_at: number;
  status: 'pending' | 'running' | 'done' | 'failed';
  attempts: number;
  last_error: string | null;
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
  updated_at: number;
}

/** Upsert a pending entry for device+slot (one slot per 10-min window). */
export async function enqueueDevice(device_id: string, sync_slot: number, scheduled_at: number): Promise<void> {
  const db = await getReadyDb();
  const now = Date.now();
  await db.runAsync(
    `INSERT INTO sync_queue (device_id, sync_slot, scheduled_at, status, attempts, last_error, started_at, finished_at, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 0, NULL, NULL, NULL, ?, ?)
     ON CONFLICT(device_id, sync_slot) DO UPDATE SET
       status = CASE WHEN status = 'done' THEN 'pending' ELSE status END,
       scheduled_at = excluded.scheduled_at,
       updated_at = excluded.updated_at`,
    device_id, sync_slot, scheduled_at, now, now,
  );
}

/** Claim the oldest pending item and mark it running. Returns null if queue is empty. */
export async function claimNextPending(): Promise<SyncQueueItem | null> {
  const db = await getReadyDb();
  const rows = await db.getAllAsync<SyncQueueItem>(
    `SELECT * FROM sync_queue WHERE status = 'pending' ORDER BY scheduled_at ASC, queue_id ASC LIMIT 1`,
  );
  if (!rows.length) return null;
  const item = rows[0];
  const now = Date.now();
  await db.runAsync(
    `UPDATE sync_queue SET status = 'running', started_at = ?, attempts = attempts + 1, updated_at = ? WHERE queue_id = ?`,
    now, now, item.queue_id,
  );
  return item;
}

export async function markDone(queue_id: number): Promise<void> {
  const db = await getReadyDb();
  const now = Date.now();
  await db.runAsync(
    `UPDATE sync_queue SET status = 'done', finished_at = ?, updated_at = ? WHERE queue_id = ?`,
    now, now, queue_id,
  );
}

export async function markFailed(queue_id: number, error: string): Promise<void> {
  const db = await getReadyDb();
  const now = Date.now();
  await db.runAsync(
    `UPDATE sync_queue SET status = 'failed', last_error = ?, finished_at = ?, updated_at = ? WHERE queue_id = ?`,
    error, now, now, queue_id,
  );
}

export async function getPendingCount(): Promise<number> {
  const db = await getReadyDb();
  const rows = await db.getAllAsync<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM sync_queue WHERE status IN ('pending', 'running')`,
  );
  return rows[0]?.cnt ?? 0;
}
