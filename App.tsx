import React, { useEffect, useState, Component } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AppNavigator from './src/navigation/AppNavigator';
import { initDb } from './src/database/db';
import { requestNotificationPermissions } from './src/services/notificationService';
import { checkAllStatus, requestPermissions } from './src/utils/permissions';
import { onScanResult, startScan, stopScan } from './src/services/bluetoothService';
import { setLiveSensorState } from './src/services/liveDeviceService';

class ErrorBoundary extends Component<{ children: React.ReactNode }, { error: string | null }> {
  state = { error: null };
  static getDerivedStateFromError(e: Error) { return { error: e.message }; }
  render() {
    if (this.state.error) {
      return (
        <View style={s.err}>
          <Text style={s.errTitle}>Something went wrong</Text>
          <Text style={s.errMsg}>{this.state.error}</Text>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    initDb()
      .then(() => requestNotificationPermissions().catch(() => {}))
      .then(() => setReady(true))
      .catch(e => setError(e?.message ?? 'DB init failed'));
  }, []);

  useEffect(() => {
    let active = true;
    let scanSubscription: any;

    async function initBleScan() {
      try {
        const status = await checkAllStatus();
        if (status !== 'granted') {
          const requested = await requestPermissions();
          if (requested !== 'granted') return;
        }
        if (!active) return;

        startScan();
        scanSubscription = onScanResult((devices: any[]) => {
          devices?.forEach(device => {
            const mac = device?.mac ?? device?.identifier;
            const hasLiveValues =
              typeof device?.temperature === 'number' ||
              typeof device?.humidity === 'number' ||
              typeof device?.battery === 'number';

            if (!mac || !hasLiveValues) return;

            setLiveSensorState(mac, {
              temperature: typeof device.temperature === 'number' ? device.temperature : undefined,
              humidity: typeof device.humidity === 'number' ? device.humidity : undefined,
              battery: typeof device.battery === 'number' ? device.battery : undefined,
            });
          });
        });
      } catch (e) {
        console.error('BLE scan init failed', e);
      }
    }

    initBleScan();

    return () => {
      active = false;
      scanSubscription?.remove?.();
      stopScan();
    };
  }, []);

  if (error) {
    return (
      <View style={s.err}>
        <Text style={s.errTitle}>Startup Error</Text>
        <Text style={s.errMsg}>{error}</Text>
      </View>
    );
  }

  if (!ready) return null;

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <AppNavigator />
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  err: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, backgroundColor: '#fff' },
  errTitle: { fontSize: 18, fontWeight: '700', color: '#DC2626', marginBottom: 8 },
  errMsg: { fontSize: 13, color: '#6B7280', textAlign: 'center' },
});
