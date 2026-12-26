import React, { useImperativeHandle, useRef } from 'react';
import { StyleSheet } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { MAP_HTML } from './mapHtml';

export type MapPoint = [number, number, number | null, number]; // [lat, lon, vitesse en nœuds, heure en ms]
export type MapWaypoint = { id: string; name: string; lat: number; lon: number; shared?: boolean };
export type MapCatch = {
  id: string; // sortie
  shared: boolean;
  lat: number;
  lon: number;
  r: number; // rayon en px
  kg: number;
  kgText: string;
  color: string;
  title: string;
  sub: string;
  detail: string;
};

export type MapHandle = {
  setTrack: (pts: MapPoint[]) => void;
  appendTrack: (pts: MapPoint[]) => void;
  fit: () => void;
  setPosition: (lat: number, lon: number, accuracy: number | null) => void;
  setWaypoints: (list: MapWaypoint[]) => void;
  centerOn: (lat: number, lon: number, zoom?: number) => void;
  setFollow: (v: boolean) => void;
  setBase: (name: 'osm' | 'ocean') => void;
  setSeamarks: (on: boolean) => void;
  setThresholds: (arretMax: number, pecheMax: number) => void;
  setFarthest: (lat: number, lon: number, label: string) => void;
  setCatches: (list: MapCatch[]) => void;
  showCatches: (on: boolean, fitAll: boolean) => void;
};

type Props = {
  ref?: React.Ref<MapHandle>;
  onReady?: () => void;
  onLongPress?: (lat: number, lon: number) => void;
  onFollowChange?: (follow: boolean) => void;
  onWaypointPress?: (id: string) => void;
  onTripPress?: (id: string, shared: boolean) => void;
};

export default function MapView({ ref, onReady, onLongPress, onFollowChange, onWaypointPress, onTripPress }: Props) {
  // (WebView<{}> : contourne un défaut de typage de react-native-webview avec TypeScript 6)
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  const web = useRef<WebView<{}>>(null);

  const call = (fn: string, ...args: unknown[]) => {
    const js = `window.app && window.app.${fn}(${args.map((a) => JSON.stringify(a ?? null)).join(',')}); true;`;
    web.current?.injectJavaScript(js);
  };

  useImperativeHandle(ref, () => ({
    setTrack: (pts) => call('setTrack', pts),
    appendTrack: (pts) => call('appendTrack', pts),
    fit: () => call('fit'),
    setPosition: (lat, lon, acc) => call('setPosition', lat, lon, acc),
    setWaypoints: (list) => call('setWaypoints', list),
    centerOn: (lat, lon, zoom) => call('centerOn', lat, lon, zoom ?? 15),
    setFollow: (v) => call('setFollow', v),
    setBase: (name) => call('setBase', name),
    setSeamarks: (on) => call('setSeamarks', on),
    setThresholds: (a, p) => call('setThresholds', a, p),
    setFarthest: (lat, lon, label) => call('setFarthest', lat, lon, label),
    setCatches: (list) => call('setCatches', list),
    showCatches: (on, fitAll) => call('showCatches', on, fitAll),
  }));

  const onMessage = (e: WebViewMessageEvent) => {
    let msg: { type?: string; lat?: number; lon?: number; value?: boolean; id?: string; shared?: boolean };
    try {
      msg = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (msg.type === 'ready') onReady?.();
    else if (msg.type === 'longpress' && msg.lat != null && msg.lon != null) onLongPress?.(msg.lat, msg.lon);
    else if (msg.type === 'follow') onFollowChange?.(!!msg.value);
    else if (msg.type === 'waypoint' && msg.id) onWaypointPress?.(msg.id);
    else if (msg.type === 'trip' && msg.id) onTripPress?.(msg.id, !!msg.shared);
  };

  return (
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    <WebView<{}>
      ref={web}
      style={styles.map}
      originWhitelist={['*']}
      source={{ html: MAP_HTML, baseUrl: 'https://suivi-peche.app/' }}
      onMessage={onMessage}
      javaScriptEnabled
      domStorageEnabled
      cacheEnabled
      setSupportMultipleWindows={false}
      overScrollMode="never"
      bounces={false}
    />
  );
}

const styles = StyleSheet.create({ map: { flex: 1, backgroundColor: '#AAD3DF' } });
