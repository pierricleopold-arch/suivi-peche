import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { COLORS } from './src/config';
import { supabase } from './src/supabase';
import { refreshConfig, syncAll } from './src/sync';
import * as db from './src/db';
import UpdateBanner from './src/components/UpdateBanner';
import RecordScreen from './src/screens/RecordScreen';
import TripsScreen from './src/screens/TripsScreen';
import WaypointsScreen from './src/screens/WaypointsScreen';
import AccountScreen from './src/screens/AccountScreen';
import TripSheet, { type TripRef } from './src/components/TripSheet';

type Tab = 'map' | 'trips' | 'points' | 'account';
const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'map', label: 'Carte', icon: '🧭' },
  { key: 'trips', label: 'Sorties', icon: '〰️' },
  { key: 'points', label: 'Points', icon: '📍' },
  { key: 'account', label: 'Compte', icon: '☁️' },
];

export default function App() {
  const [tab, setTab] = useState<Tab>('map');
  const [viewTrip, setViewTrip] = useState<TripRef | null>(null);
  const [sheet, setSheet] = useState<TripRef | null>(null);
  const [focus, setFocus] = useState<{ lat: number; lon: number; key: number } | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const bump = useCallback(() => setDataVersion((v) => v + 1), []);

  // Synchro silencieuse à l'ouverture et à chaque retour au premier plan
  // (+ réglages communs : seuils pêche/route, nouvelle version de l'appli)
  useEffect(() => {
    const run = () => {
      refreshConfig().then((changed) => changed && bump()).catch(() => undefined);
      syncAll().then(() => bump()).catch(() => undefined);
    };
    run();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        supabase?.auth.startAutoRefresh();
        run();
      } else {
        supabase?.auth.stopAutoRefresh();
      }
    });
    return () => sub.remove();
  }, [bump]);

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
        {tab !== 'map' && (
          <View style={styles.header}>
            <Text style={styles.headerText}>{TABS.find((t) => t.key === tab)?.label}</Text>
          </View>
        )}
        <View style={styles.body}>
          {/* La carte reste montée en permanence pour ne pas la recharger */}
          <View style={[styles.screen, tab !== 'map' && styles.hidden]} pointerEvents={tab === 'map' ? 'auto' : 'none'}>
            <RecordScreen
              viewTrip={viewTrip}
              onClearView={() => setViewTrip(null)}
              onTripEnded={(id) => setSheet({ id, shared: false })}
              onOpenTrip={setSheet}
              focus={focus}
              dataVersion={dataVersion}
              onDataChanged={bump}
            />
          </View>
          {tab === 'trips' && (
            <TripsScreen
              dataVersion={dataVersion}
              onDataChanged={bump}
              onOpen={setSheet}
              onView={(t) => {
                setViewTrip(t);
                setTab('map');
              }}
            />
          )}
          {tab === 'points' && (
            <WaypointsScreen
              dataVersion={dataVersion}
              onDataChanged={bump}
              onShowOnMap={(lat, lon) => {
                setFocus({ lat, lon, key: Date.now() });
                setTab('map');
              }}
            />
          )}
          {tab === 'account' && <AccountScreen dataVersion={dataVersion} onDataChanged={bump} />}
        </View>
      </SafeAreaView>
      <UpdateBanner recording={!!db.getMeta('active_trip')} configVersion={dataVersion} />
      <SafeAreaView edges={['bottom']} style={styles.tabBarWrap}>
        <View style={styles.tabBar}>
          {TABS.map((t) => (
            <Pressable key={t.key} style={styles.tab} onPress={() => setTab(t.key)}>
              <Text style={styles.tabIcon}>{t.icon}</Text>
              <Text style={[styles.tabLabel, tab === t.key && styles.tabLabelOn]}>{t.label}</Text>
            </Pressable>
          ))}
        </View>
      </SafeAreaView>
      <TripSheet
        trip={sheet}
        onClose={() => setSheet(null)}
        onChanged={bump}
        onShowOnMap={(t) => {
          setSheet(null);
          setViewTrip(t);
          setTab('map');
        }}
      />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  header: { paddingHorizontal: 16, paddingVertical: 12, backgroundColor: COLORS.navy },
  headerText: { color: '#fff', fontSize: 20, fontWeight: '800' },
  body: { flex: 1 },
  screen: { ...StyleSheet.absoluteFill },
  hidden: { opacity: 0, zIndex: -1 },
  tabBarWrap: { backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: COLORS.border },
  tabBar: { flexDirection: 'row', height: 60 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tabIcon: { fontSize: 20 },
  tabLabel: { fontSize: 12, color: COLORS.muted, marginTop: 2, fontWeight: '600' },
  tabLabelOn: { color: COLORS.navy, fontWeight: '800' },
});
