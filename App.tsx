/**
 * My TV Cast (iPhone) - Milestone 1: "Hello iPhone".
 *
 * Goal of this milestone is to prove the whole chain on a real phone:
 *   cloud build -> Sideloadly install -> Local Network permission -> HTTP to the TV -> real DLNA SOAP.
 * It deliberately does nothing else yet (no casting). See README-IOS.md for the roadmap.
 */
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchText, normalizeDescriptionUrl, parseDescription, soapCall, UpnpError, type TvDescription } from './src/core/upnp';

const BUILD = '0.1.0 · milestone 1';

type Result = { kind: 'ok' | 'err' | 'info'; text: string };

/** Map low-level failures to what the user can actually do about them. */
function explain(e: unknown): string {
  if (e instanceof UpnpError) return `${e.message}. The TV answered, so the network path works.`;
  const msg = e instanceof Error ? e.message : String(e);
  if (/abort/i.test(msg)) return 'The TV did not answer in time. Is it ON (not standby) and on the same Wi-Fi as this phone?';
  if (/network request failed/i.test(msg)) {
    const perm = Platform.OS === 'ios'
      ? '• Settings → Privacy & Security → Local Network → My TV Cast must be ON.\n• The first time, iOS asks for permission: allow it, then press the button again.'
      : '• Make sure mobile data/VPN/"private DNS" are not routing around Wi-Fi.\n• If Android asks for permission to access nearby/local devices, allow it and try again.';
    return `Could not reach the TV.\n${perm}\n• The phone must be on the same Wi-Fi as the TV (not a guest network), and the TV must be ON.`;
  }
  return msg;
}

function Screen() {
  const insets = useSafeAreaInsets();
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [tv, setTv] = useState<TvDescription | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  async function readTv() {
    setBusy(true); setResult(null); setTv(null);
    try {
      const url = normalizeDescriptionUrl(address);
      const res = await fetchText(url, {}, 6000);
      if (res.status !== 200) throw new Error(`The TV answered HTTP ${res.status}.`);
      const d = parseDescription(res.body, url);
      setTv(d);
      setResult(d.avTransport
        ? { kind: 'ok', text: 'Connected. This device can play URLs (AVTransport found).' }
        : { kind: 'err', text: 'Reached a device, but it has no AVTransport service, so it cannot play cast URLs.' });
    } catch (e) {
      setResult({ kind: 'err', text: explain(e) });
    }
    setBusy(false);
  }

  async function askState() {
    if (!tv?.avTransport) return;
    setBusy(true);
    try {
      const r = await soapCall(tv.avTransport, 'GetTransportInfo', { InstanceID: 0 });
      setResult({ kind: 'ok', text: `TV answered a real DLNA command from this phone.\nState: ${r.CurrentTransportState} · Status: ${r.CurrentTransportStatus}` });
    } catch (e) {
      setResult({ kind: 'err', text: explain(e) });
    }
    setBusy(false);
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>My TV Cast</Text>
        <Text style={styles.sub}>Build {BUILD}</Text>

        <View style={styles.card}>
          <Text style={styles.label}>TV address (UPnP description)</Text>
          <TextInput
            style={styles.input} value={address} onChangeText={setAddress}
            placeholder="192.168.1.50:1233" placeholderTextColor="#5c6478"
            autoCapitalize="none" autoCorrect={false} keyboardType="url" spellCheck={false}
          />
          <Text style={styles.hint}>
            Use the address from the PC probe report (for your TV: its IP, then :1233). Automatic port search comes in the next milestone.
          </Text>
          <Pressable style={[styles.btn, busy && styles.btnOff]} onPress={readTv} disabled={busy}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>Read TV</Text>}
          </Pressable>
        </View>

        {tv && (
          <View style={styles.card}>
            <Text style={styles.tvName}>{tv.friendlyName ?? 'Unnamed device'}</Text>
            <Text style={styles.row}>{[tv.manufacturer, tv.modelName].filter(Boolean).join(' · ')}</Text>
            <Text style={styles.row} numberOfLines={1}>{tv.UDN}</Text>
            <Pressable style={[styles.btn, styles.btnGhost, (busy || !tv.avTransport) && styles.btnOff]} onPress={askState} disabled={busy || !tv.avTransport}>
              <Text style={styles.btnText}>Ask the TV for its state (read-only)</Text>
            </Pressable>
          </View>
        )}

        {result && (
          <View style={[styles.banner, result.kind === 'ok' ? styles.bannerOk : styles.bannerErr]}>
            <Text style={styles.bannerText}>{result.text}</Text>
          </View>
        )}
      </ScrollView>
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
  title: { color: '#e8ebf2', fontSize: 26, fontWeight: '700' },
  sub: { color: '#8b93a7', marginTop: 2, marginBottom: 18 },
  card: { backgroundColor: '#161a22', borderColor: '#272d3a', borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 14 },
  label: { color: '#e8ebf2', fontWeight: '600', marginBottom: 8 },
  input: { backgroundColor: '#0e1015', borderColor: '#272d3a', borderWidth: 1, borderRadius: 10, color: '#e8ebf2', paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  hint: { color: '#8b93a7', fontSize: 12.5, marginTop: 8, marginBottom: 12 },
  btn: { backgroundColor: '#4a63d8', borderRadius: 10, paddingVertical: 12, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  btnGhost: { backgroundColor: '#1c212c', borderColor: '#272d3a', borderWidth: 1, marginTop: 12 },
  btnOff: { opacity: 0.5 },
  btnText: { color: '#fff', fontWeight: '600', fontSize: 15 },
  tvName: { color: '#e8ebf2', fontSize: 17, fontWeight: '700' },
  row: { color: '#8b93a7', marginTop: 4, fontSize: 13 },
  banner: { borderRadius: 12, borderWidth: 1, padding: 12 },
  bannerOk: { backgroundColor: 'rgba(62,207,142,.1)', borderColor: 'rgba(62,207,142,.4)' },
  bannerErr: { backgroundColor: 'rgba(255,107,107,.1)', borderColor: 'rgba(255,107,107,.4)' },
  bannerText: { color: '#e8ebf2', lineHeight: 20 },
});
