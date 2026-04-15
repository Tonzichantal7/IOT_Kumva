import { Device } from '../types/device';
import { Reading } from '../types/reading';
import { getIncidentsByDevice, insertIncident, closeIncident } from '../database/repositories/incidentRepository';
import { scheduleAlert } from './notificationService';

/**
 * Call this with readings sorted oldest-first after every sync.
 * - Opens an incident when temp first crosses a threshold.
 * - Updates max_temperature while the breach continues.
 * - Closes the incident (sets end_time) when temp returns to normal range.
 */
export async function processReadingsForIncidents(
  device: Device,
  readings: Omit<Reading, 'reading_id'>[],
): Promise<void> {
  if (!readings.length) return;

  const { temp_low_threshold, temp_high_threshold, device_id, name } = device;

  // Sort oldest → newest so we replay history in order
  const sorted = [...readings].sort((a, b) => a.timestamp - b.timestamp);

  // Find the current open incident for this device (end_time IS NULL)
  const existing = await getIncidentsByDevice(device_id);
  let openIncident = existing.find(i => i.end_time == null) ?? null;

  for (const reading of sorted) {
    const { temperature, timestamp } = reading;
    const outOfRange = temperature > temp_high_threshold || temperature < temp_low_threshold;

    if (outOfRange) {
      if (!openIncident) {
        // First reading outside range → open a new incident
        await insertIncident({
          device_id,
          start_time: timestamp,
          end_time: null,
          max_temperature: temperature,
        });
        // Re-fetch to get the incident_id
        const fresh = await getIncidentsByDevice(device_id);
        openIncident = fresh.find(i => i.end_time == null) ?? null;

        await scheduleAlert(
          'Temperature Alert',
          `${name}: ${temperature.toFixed(1)}°C is outside the safe range.`,
        );
      } else {
        // Already in breach — update max_temperature if this reading is more extreme
        if (temperature > openIncident.max_temperature) {
          openIncident = { ...openIncident, max_temperature: temperature };
          const conn = await (await import('../database/db')).getReadyDb();
          await conn.runAsync(
            'UPDATE incidents SET max_temperature = ? WHERE incident_id = ?',
            temperature,
            openIncident.incident_id,
          );
        }
      }
    } else {
      if (openIncident) {
        // Temperature back in range → close the incident
        await closeIncident(openIncident.incident_id as number, timestamp);
        openIncident = null;
      }
    }
  }
}
