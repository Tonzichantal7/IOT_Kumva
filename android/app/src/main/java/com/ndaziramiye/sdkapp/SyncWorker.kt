package com.ndaziramiye.sdkapp

import android.content.Context
import android.util.Log
import androidx.work.*
import java.util.concurrent.TimeUnit

/**
 * WorkManager worker that fires every 10 minutes.
 * It sends a broadcast that MinewBleModule listens to, triggering
 * a BLE scan + history read for all registered devices.
 *
 * When the app is in the foreground the JS-side syncQueueService handles
 * scheduling. This worker is the fallback for when the app is closed.
 */
class SyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {

    override fun doWork(): Result {
        return try {
            Log.d(TAG, "SyncWorker: triggering background sync")
            // Send a local broadcast — MinewBleModule picks this up and
            // emits a 'onBackgroundSyncRequested' event to JS if the app
            // is alive, or the worker handles it natively if not.
            val intent = android.content.Intent(ACTION_BACKGROUND_SYNC)
            applicationContext.sendBroadcast(intent)
            Result.success()
        } catch (e: Exception) {
            Log.e(TAG, "SyncWorker failed", e)
            Result.retry()
        }
    }

    companion object {
        private const val TAG = "SyncWorker"
        const val ACTION_BACKGROUND_SYNC = "com.ndaziramiye.sdkapp.BACKGROUND_SYNC"
        private const val WORK_NAME = "kumva_ble_sync"

        /** Call once from MainApplication to schedule the repeating worker. */
        fun schedule(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiresBatteryNotLow(false) // run even on low battery — sensor data is critical
                .build()

            val request = PeriodicWorkRequestBuilder<SyncWorker>(10, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .setBackoffCriteria(BackoffPolicy.LINEAR, 2, TimeUnit.MINUTES)
                .build()

            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP, // don't reset timer if already scheduled
                request,
            )
            Log.d(TAG, "SyncWorker scheduled (10-min periodic)")
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
        }
    }
}
