/**
 * All app logic in one hook; App.tsx only renders. Platform-specific bits (native scan module, streaming
 * fetch, storage) are injected here, so src/core stays testable in Node.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetch as streamingFetch } from 'expo/fetch';
import tvnet from '../modules/tvnet';
import { castUrl, getStatus, type Status } from './core/cast';
import { CastError } from './core/urlCheck';
import { discover, fetchDevice, relocate, type TvDevice } from './core/discovery';
import { DlnaRenderer } from './core/renderer';
import { normalizeDescriptionUrl, UpnpError } from './core/upnp';
import { loadTv, saveTv } from './storage';

export interface Banner { kind: 'ok' | 'warn' | 'err'; text: string }

/** Turn low-level failures into something the user can act on. */
export function explain(e: unknown): string {
  if (e instanceof CastError) return e.message;
  if (e instanceof UpnpError) return `${e.message}. The TV answered, so the network path works.`;
  const msg = e instanceof Error ? e.message : String(e);
  if (/abort/i.test(msg)) return 'The TV did not answer in time. Is it ON (not standby) and on the same Wi-Fi as this phone?';
  if (/network request failed|failed to connect|unreachable|econn|timeout/i.test(msg)) {
    return 'Could not reach the TV. Make sure it is ON (not standby), and that this phone is on the same Wi-Fi (not a guest network, no VPN). Then press Scan.';
  }
  return msg;
}

export function useTvCast() {
  const [tv, setTv] = useState<TvDevice | null>(null);
  const [savedName, setSavedName] = useState<string | null>(null); // remembered but not (yet) reachable
  const [devices, setDevices] = useState<TvDevice[]>([]);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState('');
  const [status, setStatus] = useState<Status>({ state: 'unreachable', position: null, duration: null });
  const [casting, setCasting] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [ready, setReady] = useState(false);
  const failures = useRef(0);
  const relocating = useRef(false);

  const select = useCallback(async (d: TvDevice) => {
    setTv(d); setSavedName(d.name); failures.current = 0;
    await saveTv(d);
  }, []);

  /** Re-find the remembered TV after its address changed. */
  const findAgain = useCallback(async (saved: { id: string; ip: string; name: string }) => {
    if (relocating.current) return null;
    relocating.current = true;
    try {
      const d = await relocate(saved, tvnet, undefined, setProgress);
      if (d) await select(d);
      return d;
    } catch {
      return null;
    } finally {
      relocating.current = false;
      setProgress('');
    }
  }, [select]);

  // On start: load the remembered TV; if its address no longer answers, look for it by its UDN.
  useEffect(() => {
    (async () => {
      const saved = await loadTv();
      if (saved) {
        setSavedName(saved.name);
        const d = await fetchDevice(saved.location);
        if (d) setTv(d);
        else {
          const found = await findAgain(saved);
          if (!found) setBanner({ kind: 'warn', text: `${saved.name} is not answering. Turn it on and press Scan.` });
        }
      }
      setReady(true);
    })();
  }, [findAgain]);

  const scan = useCallback(async () => {
    setScanning(true); setBanner(null); setDevices([]);
    try {
      const found = await discover(tvnet, undefined, setProgress);
      setDevices(found);
      if (!found.length) setBanner({ kind: 'warn', text: 'No TV found. Make sure it is ON, and the phone is on the same Wi-Fi. You can also enter its address by hand.' });
      else if (found.length === 1) { await select(found[0]); setBanner({ kind: 'ok', text: `Connected to ${found[0].name}.` }); }
    } catch (e) {
      setBanner({ kind: 'err', text: explain(e) });
    }
    setScanning(false); setProgress('');
  }, [select]);

  const connectManual = useCallback(async (input: string) => {
    setBanner(null); setScanning(true);
    try {
      const d = await fetchDevice(normalizeDescriptionUrl(input), undefined, 6000);
      if (!d) throw new Error('That address did not answer as a media renderer (TV). Check the address and port.');
      await select(d);
      setBanner({ kind: 'ok', text: `Connected to ${d.name}.` });
    } catch (e) {
      setBanner({ kind: 'err', text: explain(e) });
    }
    setScanning(false);
  }, [select]);

  const forget = useCallback(async () => {
    await saveTv(null);
    setTv(null); setSavedName(null); setDevices([]); setStatus({ state: 'unreachable', position: null, duration: null });
  }, []);

  const renderer = useCallback(() => (tv ? new DlnaRenderer(tv.avTransport) : null), [tv]);

  const cast = useCallback(async (url: string, title?: string) => {
    const r = renderer();
    if (!r) { setBanner({ kind: 'err', text: 'Select a TV first (press Scan).' }); return; }
    setCasting(true); setBanner(null);
    try {
      const res = await castUrl(r, { url: url.trim(), title }, { checkFetch: streamingFetch as any });
      setBanner({ kind: res.warnings.length ? 'warn' : 'ok', text: `Playing on ${tv?.name}.${res.warnings.length ? ' ' + res.warnings.join(' ') : ''}` });
    } catch (e) {
      setBanner({ kind: 'err', text: explain(e) });
    }
    setCasting(false);
  }, [renderer, tv]);

  const control = useCallback(async (action: 'play' | 'pause' | 'stop') => {
    const r = renderer();
    if (!r) return;
    try { await r[action](); setStatus(await getStatus(r)); }
    catch (e) { setBanner({ kind: 'err', text: explain(e) }); }
  }, [renderer]);

  // Poll the TV while one is selected. Two failures in a row => its address probably changed: look for it again.
  useEffect(() => {
    if (!tv) return;
    let stopped = false;
    const tick = async () => {
      const r = new DlnaRenderer(tv.avTransport, undefined, 4000);
      const s = await getStatus(r);
      if (stopped) return;
      setStatus(s);
      failures.current = s.state === 'unreachable' ? failures.current + 1 : 0;
      if (failures.current === 2 && tv) { findAgain({ id: tv.id, ip: tv.ip, name: tv.name }); }
    };
    tick();
    const id = setInterval(tick, 1500);
    return () => { stopped = true; clearInterval(id); };
  }, [tv, findAgain]);

  return { ready, tv, savedName, devices, scanning, progress, status, casting, banner, setBanner, scan, select, connectManual, forget, cast, control, canScan: !!tvnet };
}
