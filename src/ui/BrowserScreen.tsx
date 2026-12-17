/**
 * In-app browser: browse a site, the app finds the videos on the page (see src/browserScript.ts) and casts them.
 * Casting sends the page's Referer/User-Agent (and cookies for same-site videos) to the phone relay, which repeats
 * them toward the video server; the TV itself never sees them.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { WebView as RNWebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview';
import { BROWSER_UA, INJECTED_JS } from '../browserScript';
import {
  dedupeKey, headersForPage, hostOf, looksLikeVideoUrl, makeItem, mergeItem, titleFromUrl, visibleItems, type VideoItem,
} from '../core/videoDetector';

export interface BrowserCast { url: string; title: string; headers: Record<string, string> }

interface Props {
  active: boolean;
  topInset: number;
  canCast: boolean;
  casting: boolean;
  /** resolves true when the cast started (the app then switches to the TV tab) */
  onCast: (v: BrowserCast) => Promise<boolean>;
}

// react-native-webview's class typing does not resolve under React 19 types; the runtime component is fine.
const WebView = RNWebView as unknown as React.ComponentType<any>;
const HOME = 'https://www.google.com/';

/** What the user typed -> a URL (or a search). */
export function toUrl(text: string): string {
  const t = text.trim();
  if (!t) return HOME;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return t;
  if (!/\s/.test(t) && /\.[a-z]{2,}(\/|:|$)/i.test(t)) return 'https://' + t;
  return 'https://www.google.com/search?q=' + encodeURIComponent(t);
}

const dur = (s: number) => {
  if (!s || !Number.isFinite(s)) return '';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
};

export default function BrowserScreen({ active, topInset, canCast, casting, onCast }: Props) {
  const web = useRef<any>(null);
  const page = useRef('');
  const [input, setInput] = useState(HOME);
  const [uri, setUri] = useState(HOME);
  const [nav, setNav] = useState({ back: false, forward: false, loading: false });
  const [items, setItems] = useState<VideoItem[]>([]);
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Android back button walks back through the page history while the browser tab is showing.
  useEffect(() => {
    if (!active) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (nav.back) { web.current?.goBack(); return true; }
      return false;
    });
    return () => sub.remove();
  }, [active, nav.back]);

  const onMessage = useCallback((e: WebViewMessageEvent) => {
    let m: any;
    try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (m?.type !== 'video' || typeof m.url !== 'string') return;
    // <video> elements are always interesting (even blob:); network hits must look like media/playlists.
    if (m.via === 'dom' ? !/^(https?|blob):/i.test(m.url) : !looksLikeVideoUrl(m.url)) return;
    const headers = headersForPage(String(m.pageUrl || ''), m.url, String(m.cookie || ''), String(m.ua || ''));
    const item = makeItem(m.url, { title: String(m.title || '') || titleFromUrl(m.url), width: m.width, height: m.height, duration: m.duration, headers });
    setItems((prev) => mergeItem(prev, item));
  }, []);

  const onNav = useCallback((n: WebViewNavigation) => {
    setNav({ back: n.canGoBack, forward: n.canGoForward, loading: n.loading });
    if (n.url && n.url !== 'about:blank') setInput(n.url);
    // a new page: forget the videos of the old one (same page re-navigations keep them)
    if (n.loading && n.url && dedupeKey(n.url) !== page.current) { page.current = dedupeKey(n.url); setItems([]); setOpen(false); }
  }, []);

  const go = () => { const u = toUrl(input); setUri(u); setInput(u); };
  const shown = visibleItems(items);

  async function cast(v: VideoItem) {
    setBusyId(v.id);
    const ok = await onCast({ url: v.url, title: v.title || titleFromUrl(v.url), headers: v.headers ?? {} });
    setBusyId(null);
    if (ok) setOpen(false);
  }

  return (
    <View style={styles.root}>
      <View style={[styles.bar, { paddingTop: topInset + 8 }]}>
        <Pressable style={[styles.nbtn, !nav.back && styles.off]} disabled={!nav.back} onPress={() => web.current?.goBack()}><Text style={styles.nbtnText}>‹</Text></Pressable>
        <Pressable style={[styles.nbtn, !nav.forward && styles.off]} disabled={!nav.forward} onPress={() => web.current?.goForward()}><Text style={styles.nbtnText}>›</Text></Pressable>
        <TextInput
          style={styles.url} value={input} onChangeText={setInput} onSubmitEditing={go} returnKeyType="go"
          autoCapitalize="none" autoCorrect={false} keyboardType="url" spellCheck={false} selectTextOnFocus
          placeholder="Search or type a URL" placeholderTextColor="#5c6478"
        />
        <Pressable style={styles.nbtn} onPress={() => (nav.loading ? web.current?.stopLoading() : web.current?.reload())}>
          {nav.loading ? <ActivityIndicator size="small" color="#8b93a7" /> : <Text style={styles.nbtnText}>⟳</Text>}
        </Pressable>
      </View>

      <WebView
        ref={web}
        source={{ uri }}
        style={styles.web}
        userAgent={BROWSER_UA}
        injectedJavaScriptBeforeContentLoaded={INJECTED_JS}
        injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
        injectedJavaScript={INJECTED_JS}
        injectedJavaScriptForMainFrameOnly={false}
        onMessage={onMessage}
        onNavigationStateChange={onNav}
        // only real web pages: no intent:// / market:// / app deep links from ad scripts
        onShouldStartLoadWithRequest={(r: { url: string }) => /^(https?:|about:|blob:|data:)/i.test(r.url)}
        setSupportMultipleWindows={false}
        javaScriptEnabled domStorageEnabled thirdPartyCookiesEnabled sharedCookiesEnabled
        allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false}
        originWhitelist={['http://*', 'https://*']}
      />

      {open && (
        <View style={styles.sheet}>
          <ScrollView keyboardShouldPersistTaps="handled">
            {shown.length === 0 && <Text style={styles.empty}>No videos found on this page yet. Start playing the video, then check again.</Text>}
            {shown.map((v) => {
              const disabled = !v.castable || !canCast || casting;
              return (
                <View key={v.id} style={[styles.row, !v.castable && styles.dim]}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowTitle} numberOfLines={1}>{v.title || hostOf(v.url)}</Text>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      {[v.format || 'video', v.width ? `${v.width}×${v.height}` : '', dur(v.duration), hostOf(v.url)].filter(Boolean).join(' · ')}
                    </Text>
                    {v.note ? <Text style={styles.rowNote}>{v.note}</Text> : null}
                  </View>
                  <Pressable style={[styles.cast, disabled && styles.off]} disabled={disabled} onPress={() => cast(v)}>
                    {busyId === v.id ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.castText}>Cast</Text>}
                  </Pressable>
                </View>
              );
            })}
            {!canCast && shown.length > 0 && <Text style={styles.empty}>Select a TV on the TV tab first.</Text>}
          </ScrollView>
        </View>
      )}

      <Pressable style={[styles.found, shown.length > 0 && styles.foundOn]} onPress={() => setOpen((o) => !o)}>
        <Text style={styles.foundText}>{shown.length ? `▶  ${shown.length} video${shown.length > 1 ? 's' : ''} found` : 'No videos found yet'}{open ? '  ▾' : '  ▴'}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0e1015' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingBottom: 8, backgroundColor: '#161a22', borderBottomColor: '#272d3a', borderBottomWidth: 1 },
  nbtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: '#1c212c' },
  nbtnText: { color: '#e8ebf2', fontSize: 20, marginTop: -2 },
  off: { opacity: 0.4 },
  url: { flex: 1, height: 36, borderRadius: 18, backgroundColor: '#0e1015', borderColor: '#272d3a', borderWidth: 1, color: '#e8ebf2', paddingHorizontal: 14, fontSize: 14 },
  web: { flex: 1, backgroundColor: '#fff' },
  found: { paddingVertical: 12, alignItems: 'center', backgroundColor: '#161a22', borderTopColor: '#272d3a', borderTopWidth: 1 },
  foundOn: { backgroundColor: '#4a63d8' },
  foundText: { color: '#fff', fontWeight: '600' },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 44, maxHeight: '55%', backgroundColor: '#161a22', borderTopColor: '#272d3a', borderTopWidth: 1, padding: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#1c212c', borderRadius: 12, padding: 10, marginBottom: 8, borderColor: '#272d3a', borderWidth: 1 },
  dim: { opacity: 0.7 },
  rowTitle: { color: '#e8ebf2', fontWeight: '600' },
  rowMeta: { color: '#8b93a7', fontSize: 12, marginTop: 2 },
  rowNote: { color: '#f5b94a', fontSize: 12, marginTop: 3 },
  cast: { backgroundColor: '#4a63d8', borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10, minWidth: 64, alignItems: 'center' },
  castText: { color: '#fff', fontWeight: '700' },
  empty: { color: '#8b93a7', textAlign: 'center', padding: 14 },
});
