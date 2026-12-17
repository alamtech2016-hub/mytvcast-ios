/**
 * My TV Cast (phone). Milestone 3+4: scan/remember the TV, cast links, route video through the phone (https, HLS,
 * protected videos) and an in-app browser that finds the videos. Logic: src/useTvCast.ts and src/core (unit-tested).
 */
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTvCast } from './src/useTvCast';
import BrowserScreen from './src/ui/BrowserScreen';

const BUILD = '0.3.0 · relay + browser';

const fmt = (s: number | null) => {
  if (s == null || !Number.isFinite(s)) return '';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
};

const STATE_LABEL: Record<string, string> = {
  playing: 'Playing', paused: 'Paused', buffering: 'Buffering…', stopped: 'Stopped', idle: 'Idle', error: 'Error', unknown: 'Connected', unreachable: 'Not reachable',
};

function Btn(p: { label: string; onPress: () => void; kind?: 'primary' | 'ghost'; disabled?: boolean; busy?: boolean }) {
  return (
    <Pressable style={[styles.btn, p.kind === 'ghost' && styles.btnGhost, (p.disabled || p.busy) && styles.btnOff]} onPress={p.onPress} disabled={p.disabled || p.busy}>
      {p.busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>{p.label}</Text>}
    </Pressable>
  );
}

function Screen() {
  const insets = useSafeAreaInsets();
  const t = useTvCast();
  const [tab, setTab] = useState<'tv' | 'browser'>('tv');
  const [url, setUrl] = useState('');
  const [manual, setManual] = useState('');
  const [showManual, setShowManual] = useState(false);

  const active = t.tv && ['playing', 'paused', 'buffering'].includes(t.status.state);
  const pct = t.status.duration && t.status.position != null ? Math.min(100, (t.status.position / t.status.duration) * 100) : 0;
  const pill = !t.tv ? { text: t.savedName ? 'TV not found' : 'No TV', color: '#f5b94a' }
    : t.status.state === 'unreachable' ? { text: 'TV unreachable', color: '#ff6b6b' }
    : active ? { text: STATE_LABEL[t.status.state], color: '#6c8cff' }
    : { text: 'Connected', color: '#3ecf8e' };

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {/* ---------------- TV tab ---------------- */}
      <View style={[styles.flex, tab !== 'tv' && styles.hidden]}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingTop: insets.top + 12, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>My TV Cast</Text>
              <Text style={styles.sub}>Build {BUILD}</Text>
            </View>
            <View style={[styles.pill, { borderColor: pill.color }]}>
              <View style={[styles.dot, { backgroundColor: pill.color }]} />
              <Text style={[styles.pillText, { color: pill.color }]}>{pill.text}</Text>
            </View>
          </View>

          {t.banner && (
            <Pressable onPress={() => t.setBanner(null)} style={[styles.banner, t.banner.kind === 'ok' ? styles.bannerOk : t.banner.kind === 'warn' ? styles.bannerWarn : styles.bannerErr]}>
              <Text style={styles.bannerText}>{t.banner.text}</Text>
            </Pressable>
          )}

          <View style={styles.card}>
            <Text style={styles.cardTitle}>{t.tv ? t.tv.name : t.savedName ?? 'No TV selected'}</Text>
            <Text style={styles.row}>
              {t.tv ? `${t.tv.ip}${t.tv.modelName ? ' · ' + t.tv.modelName : ''}` : t.canScan ? 'Press Scan to find your TV.' : 'Enter your TV address below.'}
            </Text>
            {t.progress ? <Text style={styles.progress}>{t.progress}</Text> : null}

            <View style={styles.buttons}>
              {t.canScan && <View style={{ flex: 1 }}><Btn label={t.scanning ? 'Scanning…' : 'Scan for TV'} onPress={t.scan} busy={t.scanning} /></View>}
              <View style={{ flex: 1 }}><Btn kind="ghost" label={showManual ? 'Hide address' : 'Enter address'} onPress={() => setShowManual((v) => !v)} /></View>
            </View>

            {t.devices.length > 1 && t.devices.map((d) => (
              <Pressable key={d.id} style={[styles.device, t.tv?.id === d.id && styles.deviceOn]} onPress={() => t.select(d)}>
                <Text style={styles.deviceName}>{d.name}{d.isLG ? '  · LG' : ''}</Text>
                <Text style={styles.row}>{d.ip}{t.tv?.id === d.id ? '  · selected' : ''}</Text>
              </Pressable>
            ))}

            {showManual && (
              <View style={{ marginTop: 12 }}>
                <TextInput style={styles.input} value={manual} onChangeText={setManual} placeholder="192.168.1.50:1905" placeholderTextColor="#5c6478"
                  autoCapitalize="none" autoCorrect={false} keyboardType="url" spellCheck={false} />
                <Text style={styles.hint}>IP and UPnP port (the port changes when the TV restarts; Scan finds it for you).</Text>
                <Btn label="Connect" onPress={() => t.connectManual(manual)} busy={t.scanning} />
              </View>
            )}
            {(t.tv || t.savedName) && <Pressable onPress={t.forget}><Text style={styles.link}>Forget this TV</Text></Pressable>}
          </View>

          {active && (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>{STATE_LABEL[t.status.state]}</Text>
              {t.status.inferred
                ? <Text style={styles.hint}>This TV does not report progress for HLS streams, and refuses Pause for them. Use Stop here, or the TV remote.</Text>
                : <>
                  <View style={styles.bar}><View style={[styles.barFill, { width: `${pct}%` }]} /></View>
                  <View style={styles.times}><Text style={styles.row}>{fmt(t.status.position) || '0:00'}</Text><Text style={styles.row}>{fmt(t.status.duration)}</Text></View>
                </>}
              <View style={styles.buttons}>
                {!t.status.inferred && (
                  <View style={{ flex: 1 }}>
                    <Btn label={t.status.state === 'playing' ? 'Pause' : 'Play'} onPress={() => t.control(t.status.state === 'playing' ? 'pause' : 'play')} disabled={t.status.state === 'buffering'} />
                  </View>
                )}
                <View style={{ flex: 1 }}><Btn kind="ghost" label="Stop" onPress={() => t.control('stop')} /></View>
              </View>
            </View>
          )}

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Cast a link</Text>
            <TextInput style={styles.input} value={url} onChangeText={setUrl} placeholder="https://…/video.mp4  or  …/stream.m3u8" placeholderTextColor="#5c6478"
              autoCapitalize="none" autoCorrect={false} keyboardType="url" spellCheck={false} />
            <Text style={styles.hint}>MP4, MKV, TS files and HLS (.m3u8) streams. For videos on web pages use the Browser tab: it finds them for you.</Text>
            <Btn label={t.casting ? 'Casting…' : 'Cast to TV'} onPress={() => t.cast({ url })} busy={t.casting} disabled={!t.tv || !url.trim()} />
          </View>

          <View style={styles.card}>
            <View style={styles.switchRow}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={styles.cardTitle}>Route video through this phone</Text>
                <Text style={styles.hint}>
                  The TV streams from your phone instead of the video server. Try it when a video stutters or a server refuses the TV.
                  https videos, HLS and protected videos are always routed this way (the TV cannot open them directly).
                  {t.canRelay ? ' The phone must stay on Wi-Fi; a notification keeps casting alive with the screen off.' : ' (Android only.)'}
                </Text>
              </View>
              <Switch value={t.routeThroughPhone} onValueChange={t.setRoute} disabled={!t.canRelay} trackColor={{ true: '#4a63d8', false: '#272d3a' }} thumbColor="#fff" />
            </View>
            {t.canRelay && <Pressable onPress={t.relayLog}><Text style={styles.link}>Show relay log (for troubleshooting)</Text></Pressable>}
          </View>
        </ScrollView>
      </View>

      {/* ---------------- Browser tab (kept mounted so the page and its videos survive tab switches) ---------------- */}
      <View style={[styles.flex, tab !== 'browser' && styles.hidden]}>
        <BrowserScreen
          active={tab === 'browser'} topInset={insets.top} canCast={!!t.tv} casting={t.casting}
          onCast={async (v) => { const ok = await t.cast(v); if (ok) setTab('tv'); return ok; }}
        />
      </View>

      <View style={[styles.tabs, { paddingBottom: Math.max(insets.bottom, 6) }]}>
        {(['tv', 'browser'] as const).map((k) => (
          <Pressable key={k} style={styles.tab} onPress={() => setTab(k)}>
            <Text style={[styles.tabText, tab === k && styles.tabOn]}>{k === 'tv' ? 'TV' : 'Browser'}</Text>
            {tab === k && <View style={styles.tabLine} />}
          </Pressable>
        ))}
      </View>
      <StatusBar style="light" />
    </KeyboardAvoidingView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Screen />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0e1015' },
  flex: { flex: 1 },
  hidden: { display: 'none' },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  title: { color: '#e8ebf2', fontSize: 24, fontWeight: '700' },
  sub: { color: '#8b93a7', fontSize: 12, marginTop: 2 },
  pill: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 99, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: '#161a22' },
  dot: { width: 7, height: 7, borderRadius: 4, marginRight: 6 },
  pillText: { fontSize: 12, fontWeight: '600' },
  card: { backgroundColor: '#161a22', borderColor: '#272d3a', borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 14 },
  cardTitle: { color: '#e8ebf2', fontSize: 17, fontWeight: '700' },
  row: { color: '#8b93a7', marginTop: 4, fontSize: 13 },
  progress: { color: '#6c8cff', marginTop: 8, fontSize: 12.5 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 12 },
  btn: { backgroundColor: '#4a63d8', borderRadius: 10, paddingVertical: 12, alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  btnGhost: { backgroundColor: '#1c212c', borderColor: '#272d3a', borderWidth: 1 },
  btnOff: { opacity: 0.5 },
  btnText: { color: '#fff', fontWeight: '600', fontSize: 15 },
  input: { backgroundColor: '#0e1015', borderColor: '#272d3a', borderWidth: 1, borderRadius: 10, color: '#e8ebf2', paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, marginTop: 10 },
  hint: { color: '#8b93a7', fontSize: 12.5, marginTop: 8, marginBottom: 12, lineHeight: 18 },
  link: { color: '#8b93a7', textDecorationLine: 'underline', marginTop: 14, fontSize: 13 },
  switchRow: { flexDirection: 'row', alignItems: 'flex-start' },
  device: { backgroundColor: '#1c212c', borderColor: '#272d3a', borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 10 },
  deviceOn: { borderColor: '#4a63d8' },
  deviceName: { color: '#e8ebf2', fontWeight: '600' },
  bar: { height: 5, backgroundColor: '#1c212c', borderRadius: 99, overflow: 'hidden', marginTop: 12 },
  barFill: { height: 5, backgroundColor: '#6c8cff', borderRadius: 99 },
  times: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
  banner: { borderRadius: 12, borderWidth: 1, padding: 12, marginBottom: 14 },
  bannerOk: { backgroundColor: 'rgba(62,207,142,.1)', borderColor: 'rgba(62,207,142,.4)' },
  bannerWarn: { backgroundColor: 'rgba(245,185,74,.1)', borderColor: 'rgba(245,185,74,.4)' },
  bannerErr: { backgroundColor: 'rgba(255,107,107,.1)', borderColor: 'rgba(255,107,107,.4)' },
  bannerText: { color: '#e8ebf2', lineHeight: 20 },
  tabs: { flexDirection: 'row', backgroundColor: '#161a22', borderTopColor: '#272d3a', borderTopWidth: 1 },
  tab: { flex: 1, alignItems: 'center', paddingTop: 10, paddingBottom: 4 },
  tabText: { color: '#8b93a7', fontWeight: '600', fontSize: 14 },
  tabOn: { color: '#e8ebf2' },
  tabLine: { marginTop: 6, height: 3, width: 28, borderRadius: 2, backgroundColor: '#4a63d8' },
});
