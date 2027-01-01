'use client';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Loader2, Maximize, Minimize, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { createProtectedPlayback, loadPlayerLibrary, type PlaybackProblem } from '@/frontend/lib/protected-playback';
import { createVideoSession } from '@/frontend/lib/video-session';
import { isCaptureKey, nextMove, nextNinth, pictureIn, tagFont, tagPlace, viewerText, type Viewer } from '@/frontend/lib/viewer-tag';
import type { MessageKey } from '@/frontend/locales/messages';

// The player of a protected lesson video (docs/ai/LESSON-VIDEOS.md): for students on the lesson page and, as a preview, for the teacher in
// the lesson editor. It has its own controls, because the browser's can show the bare video full screen without the viewer's name on it.

const words: Record<PlaybackProblem, MessageKey> = {
  processing: 'video.processing', failed: 'video.failed', elsewhere: 'video.elsewhere', devices: 'video.devices', storage: 'video.storage', clock: 'video.clock',
  denied: 'video.denied', unsupported: 'video.unsupported', problem: 'video.problem',
};
/** Trying again by hand can help with these. */
const again: readonly PlaybackProblem[] = ['processing', 'elsewhere', 'clock', 'problem'];
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
/** How long the name stays larger after something a viewer never does by accident. */
const HEAVY_MS = 5 * 60_000;
const WAIT_MS = 60_000;

// One per page: the first session has to be answered before a second is asked for (frontend/lib/video-session.ts).
const startSession = createVideoSession();
const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0)), two = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
};

/** Draws the viewer's name over the picture, moves it, and puts it back if it is taken away. Returns the way to stop. */
function showViewer(stage: HTMLElement, video: HTMLVideoElement, viewer: Viewer, report: (kind: string) => void) {
  const text = viewerText(viewer);
  let tag: HTMLDivElement, ninth: number | null = null, x = 0.5, y = 0.5, heavyUntil = 0, away = false, timer = 0;
  const make = () => {
    tag = document.createElement('div');
    tag.dataset.viewerTag = '';
    tag.setAttribute('aria-hidden', 'true');
    tag.dir = 'auto';
    stage.append(tag);
  };
  const draw = () => {
    const heavy = away || Date.now() < heavyUntil, box = { width: stage.clientWidth, height: stage.clientHeight }, size = { width: video.videoWidth, height: video.videoHeight };
    tag.textContent = text;
    tag.style.cssText = `position:absolute;left:0;top:0;z-index:2;max-width:${pictureIn(box, size).width}px;pointer-events:none;user-select:none;overflow-wrap:anywhere;text-align:center;color:#fff;text-shadow:0 0 3px #000,0 0 1px #000;font-weight:600;line-height:1.2;opacity:${heavy ? 0.75 : 0.45};font-size:${tagFont(pictureIn(box, size).height, heavy)}px`;
    const place = tagPlace(box, size, { width: tag.offsetWidth, height: tag.offsetHeight }, ninth ?? 4, x, y);
    tag.style.left = `${place.left}px`; tag.style.top = `${place.top}px`;
  };
  const move = () => { ninth = nextNinth(ninth, Math.random()); x = Math.random(); y = Math.random(); draw(); timer = window.setTimeout(move, nextMove(Math.random())); };
  const emphasize = () => { heavyUntil = Date.now() + HEAVY_MS; draw(); };
  make(); move();
  // Deleted or hidden by editing the page.
  const guard = window.setInterval(() => {
    const style = tag.isConnected ? getComputedStyle(tag) : null;
    if (style && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) >= 0.2 && tag.offsetWidth > 0 && tag.textContent === text) return;
    video.pause(); tag.remove(); make(); emphasize(); report('watermark_tampered');
  }, 1000);
  const resized = new ResizeObserver(draw);
  resized.observe(stage);
  let dark = 0;
  const key = (e: KeyboardEvent) => {
    if (!isCaptureKey(e)) return;
    video.style.visibility = 'hidden';
    window.clearTimeout(dark); dark = window.setTimeout(() => { video.style.visibility = ''; }, 1500);
    emphasize(); report('screenshot_key');
  };
  const blur = () => { away = true; draw(); }, focus = () => { away = false; draw(); }, hidden = () => { if (document.visibilityState === 'hidden') video.pause(); };
  window.addEventListener('keydown', key); window.addEventListener('keyup', key);
  window.addEventListener('blur', blur); window.addEventListener('focus', focus); document.addEventListener('visibilitychange', hidden);
  return () => {
    window.clearTimeout(timer); window.clearInterval(guard); window.clearTimeout(dark); resized.disconnect(); video.style.visibility = ''; tag.remove();
    window.removeEventListener('keydown', key); window.removeEventListener('keyup', key);
    window.removeEventListener('blur', blur); window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', hidden);
  };
}

type Props = {
  courseId: string; segmentId: string; title?: string; video?: RefObject<HTMLVideoElement>;
  onLoadedMetadata?: () => void; onPlay?: () => void; onPause?: () => void; onTimeUpdate?: () => void; onEnded?: () => void;
};
export function ProtectedVideo({ courseId, segmentId, title, video: given, onLoadedMetadata, onPlay, onPause, onTimeUpdate, onEnded }: Props) {
  const { t } = useLanguage();
  const own = useRef<HTMLVideoElement>(null), video = given ?? own, stage = useRef<HTMLDivElement>(null);
  // The element is free again only when the last attempt has let go of it.
  const closing = useRef<Promise<void>>(Promise.resolve());
  const [attempt, setAttempt] = useState(0), [problem, setProblem] = useState<PlaybackProblem | null>(null), [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false), [time, setTime] = useState(0), [length, setLength] = useState(0), [muted, setMuted] = useState(false), [speed, setSpeed] = useState(1);
  const [full, setFull] = useState(false), [canFull, setCanFull] = useState(false);

  useEffect(() => {
    const element = video.current, box = stage.current;
    if (!element || !box) return;
    let hideViewer: (() => void) | null = null, signalUrl = '';
    const free = closing.current;
    const report = (kind: string) => { if (signalUrl) void fetch(signalUrl, { method: 'POST', credentials: 'include', keepalive: true, body: JSON.stringify({ kind }) }).catch(() => undefined); };
    setProblem(null); setReady(false);
    const playback = createProtectedPlayback(element, {
      start: () => startSession(courseId, segmentId), library: () => free.then(loadPlayerLibrary), fetch: (url, init) => fetch(url, init),
      setTimeout: (run, ms) => window.setTimeout(run, ms), clearTimeout: timer => window.clearTimeout(timer as number),
    }, {
      onSession: session => {
        signalUrl = `${session.gatewayUrl}/v/${encodeURIComponent(session.videoId)}/signal`;
        // The name is there before the first picture, and no picture is shown without one.
        hideViewer ??= showViewer(box, element, session.viewer, report);
      },
      onReady: () => setReady(true),
      onProblem: setProblem,
    });
    return () => { hideViewer?.(); closing.current = playback.destroy(); };
  }, [attempt, courseId, segmentId, video]);

  // A video being prepared: look again once a minute while the page is open.
  useEffect(() => {
    if (problem !== 'processing') return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') setAttempt(n => n + 1); }, WAIT_MS);
    return () => clearInterval(timer);
  }, [problem]);
  useEffect(() => {
    setCanFull(Boolean(document.fullscreenEnabled));
    const changed = () => setFull(document.fullscreenElement === stage.current && stage.current !== null);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  const toggle = () => { const v = video.current; if (!v || !ready || problem) return; if (v.paused) void v.play().catch(() => undefined); else v.pause(); };
  const label = title ?? t('common.lesson_explanation_video');
  const control = 'grid h-10 w-10 shrink-0 place-items-center rounded-lg text-white hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white';
  return <div ref={stage} data-protected-player={problem ?? (ready ? 'ready' : 'loading')} role="group" aria-label={label} onContextMenu={e => e.preventDefault()}
    className="relative aspect-video w-full overflow-hidden rounded-xl bg-black">
    <video ref={video} playsInline preload="metadata" disablePictureInPicture disableRemotePlayback aria-label={label} className="h-full w-full bg-black" onClick={toggle}
      onLoadedMetadata={e => { setLength(e.currentTarget.duration); e.currentTarget.playbackRate = speed; onLoadedMetadata?.(); setTime(e.currentTarget.currentTime); }}
      onDurationChange={e => setLength(e.currentTarget.duration)} onSeeking={e => setTime(e.currentTarget.currentTime)}
      onPlay={() => { setPlaying(true); onPlay?.(); }} onPause={() => { setPlaying(false); onPause?.(); }}
      onTimeUpdate={e => { setTime(e.currentTarget.currentTime); onTimeUpdate?.(); }} onEnded={() => { setPlaying(false); onEnded?.(); }} />
    {(problem || !ready) && <div className="absolute inset-0 z-[3] flex flex-col items-center justify-center gap-3 bg-black/80 p-6 text-center text-sm text-white">
      {problem ? <p role="alert"><L id={words[problem]} /></p> : <p role="status" className="flex items-center gap-2"><Loader2 aria-hidden className="h-4 w-4 animate-spin" /><L id="video.loading" /></p>}
      {problem && again.includes(problem) && <button type="button" data-protected-player-retry onClick={() => setAttempt(n => n + 1)} className="rounded-lg bg-white px-4 py-2 font-semibold text-slate-900"><L id="video.retry" /></button>}
    </div>}
    {ready && !problem && <div dir="ltr" className="absolute inset-x-0 bottom-0 z-[4] flex items-center gap-2 bg-gradient-to-t from-black/80 to-transparent px-3 pb-2 pt-6 text-xs text-white">
      <button type="button" className={control} onClick={toggle} aria-label={t(playing ? 'video.pause' : 'video.play')}>{playing ? <Pause aria-hidden className="h-5 w-5" /> : <Play aria-hidden className="h-5 w-5" />}</button>
      <input type="range" min={0} max={Math.max(1, length || 0)} step={1} value={Math.min(time, length || 0)} aria-label={t('video.seek')} aria-valuetext={`${clock(time)} / ${clock(length)}`}
        className="h-1 min-w-0 flex-1 cursor-pointer accent-white" onChange={e => { const v = video.current; if (v) v.currentTime = Number(e.target.value); setTime(Number(e.target.value)); }} />
      <span className="shrink-0 tabular-nums">{clock(time)} / {clock(length)}</span>
      <button type="button" className={control} onClick={() => { const v = video.current; if (v) { v.muted = !v.muted; setMuted(v.muted); } }} aria-label={t(muted ? 'video.unmute' : 'video.mute')}>{muted ? <VolumeX aria-hidden className="h-5 w-5" /> : <Volume2 aria-hidden className="h-5 w-5" />}</button>
      <select value={speed} aria-label={t('video.speed')} className="h-10 shrink-0 rounded-lg bg-black/60 px-1 text-white" onChange={e => { const next = Number(e.target.value); setSpeed(next); if (video.current) video.current.playbackRate = next; }}>
        {SPEEDS.map(s => <option key={s} value={s}>{s}×</option>)}
      </select>
      {canFull && <button type="button" className={control} aria-label={t(full ? 'video.fullscreen_exit' : 'video.fullscreen')}
        onClick={() => void (full ? document.exitFullscreen() : stage.current?.requestFullscreen())?.catch(() => undefined)}>{full ? <Minimize aria-hidden className="h-5 w-5" /> : <Maximize aria-hidden className="h-5 w-5" />}</button>}
    </div>}
  </div>;
}
