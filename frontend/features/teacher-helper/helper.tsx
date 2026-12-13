'use client';
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import { Button } from '@/frontend/components/design/button';
import { usePhone } from '@/frontend/components/design/use-phone';
import { L, useLanguage } from '@/frontend/components/language-provider';
import type { MessageKey } from '@/frontend/locales/messages';
import { FIRST_RUN_TAB_KEY, tourFor, tours, type TourId, type TourStep } from './steps';

/**
 * The Helper (TEACHER_UI_SPEC.md, "Helper"): a spotlight tour. The page is dimmed in a soft dark green, the explained part stays bright with a rounded
 * cut-out and a thin green outline, the page scrolls to it, then a small box shows the step. One tour at a time, only inside the teacher frame.
 * The "?" on a page starts that page's tour and stores nothing. The first-run walkthrough runs once on Home and stores done or skipped (walkthrough_set).
 */
type Outcome = 'done' | 'skipped';
type Running = { tour: TourId; steps: TourStep[]; index: number; returnTo: HTMLElement | null; firstRun: boolean };
type View = { welcome: true } | { welcome: false; running: Running };
type Helper = { tour: TourId | null; available: boolean; start: (tour: TourId, returnTo: HTMLElement | null) => void; offerFirstRun: () => void };
const HelperContext = createContext<Helper | null>(null);
export const useHelper = () => useContext(HelperContext);

const calm = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** The first element for a target that is really on screen: rendered, not hidden, not inside a hidden or inert part, with a size. Never the tour itself. */
export function findTarget(target: string): HTMLElement | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${CSS.escape(target)}"]`))) {
    if (el.closest('[data-helper]') || el.closest('[hidden]')) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || !el.getClientRects().length) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    return el;
  }
  return null;
}
const present = (steps: readonly TourStep[]) => steps.filter(s => findTarget(s.target));

/** A target inside a fixed or sticky bar does not move when the page scrolls (the phone header, the bottom tabs, a sticky action bar). */
function pinned(el: HTMLElement) {
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') return true; }
  return false;
}

async function record(outcome: Outcome | null) {
  const response = await fetch('/api/teacher/walkthrough', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ outcome }) });
  if (!response.ok) throw Object.assign(new Error('walkthrough'), { status: response.status });
}
const keepInTab = () => { try { sessionStorage.setItem(FIRST_RUN_TAB_KEY, '1'); } catch { /* private mode: the database decides next time */ } };
export const firstRunAllowedInTab = () => { try { return sessionStorage.getItem(FIRST_RUN_TAB_KEY) === null; } catch { return true; } };
export const clearFirstRunInTab = () => { try { sessionStorage.removeItem(FIRST_RUN_TAB_KEY); } catch { /* nothing kept */ } };

export function HelperProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  const tour = tourFor(pathname);
  const [available, setAvailable] = useState(false);
  // One overlay for the welcome card and the tour that follows it, so the dim never goes out and comes back between them.
  const [view, setView] = useState<View | null>(null);
  const viewRef = useRef<View | null>(null);
  const show = useCallback((next: View | null) => { viewRef.current = next; setView(next); }, []);

  // The "?" is shown only while the page has at least one of its tour's targets on screen: never a button that does nothing.
  useEffect(() => {
    if (!tour) { setAvailable(false); return; }
    let frame = 0;
    const check = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setAvailable(present(tours[tour]).length > 0)); };
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-tour', 'hidden', 'class', 'aria-selected'] });
    window.addEventListener('resize', check);
    return () => { observer.disconnect(); window.removeEventListener('resize', check); cancelAnimationFrame(frame); };
  }, [tour]);

  const start = useCallback((id: TourId, returnTo: HTMLElement | null) => {
    const steps = present(tours[id]);
    if (!steps.length) { if (viewRef.current?.welcome) { show(null); keepInTab(); } return; }
    show({ welcome: false, running: { tour: id, steps, index: 0, returnTo, firstRun: id === 'first_run' } });
  }, [show]);
  const offerFirstRun = useCallback(() => { if (!viewRef.current && firstRunAllowedInTab()) show({ welcome: true }); }, [show]);

  // The first-run outcome is written once; a failed write is not retried in this tab and shows nothing (the next visit asks the database again).
  const finishFirstRun = useCallback((outcome: Outcome) => { keepInTab(); void record(outcome).catch(() => undefined); }, []);
  const end = useCallback((outcome: Outcome) => {
    const current = viewRef.current;
    if (!current) return;
    show(null);
    if (current.welcome) { finishFirstRun('skipped'); focusBack(null); return; }
    if (current.running.firstRun) finishFirstRun(outcome);
    focusBack(current.running.returnTo);
  }, [finishFirstRun, show]);
  const move = useCallback((index: number) => { const current = viewRef.current; if (current && !current.welcome) show({ welcome: false, running: { ...current.running, index } }); }, [show]);
  // Leaving the page ends a tour. A first run left half way counts as Skip.
  useEffect(() => {
    const current = viewRef.current;
    if (!current) return;
    show(null);
    if (current.welcome || current.running.firstRun) finishFirstRun('skipped');
  }, [pathname, finishFirstRun, show]);

  return <HelperContext.Provider value={{ tour, available, start, offerFirstRun }}>
    {children}
    {view && <Layer view={view} onStart={() => start('first_run', null)} onMove={move} onEnd={end} />}
  </HelperContext.Provider>;
}

/** Back to the "?" that started the tour, or to the page's heading (the first run). */
function focusBack(to: HTMLElement | null) {
  requestAnimationFrame(() => {
    const target = to?.isConnected ? to : document.querySelector<HTMLElement>('main h1');
    if (!target) return;
    if (target.tagName === 'H1' && !target.hasAttribute('tabindex')) { target.setAttribute('tabindex', '-1'); target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true }); }
    target.focus({ preventScroll: true });
  });
}

/** Everything outside the tour is inert while it is open: no click, no focus, no screen reader. Restored exactly as it was. */
function useInertPage(root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const mine = root.current?.closest('[data-helper-root]');
    const changed = Array.from(document.body.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el !== mine && !el.inert);
    changed.forEach(el => { el.inert = true; });
    return () => changed.forEach(el => { el.inert = false; });
  }, [root]);
}

type Rect = { x: number; y: number; w: number; h: number };
const PAD = 6, GAP = 12, EDGE = 16;

type LayerProps = { view: View; onStart: () => void; onMove: (index: number) => void; onEnd: (outcome: Outcome) => void };
function Layer(props: LayerProps) {
  const { t, number, direction } = useLanguage();
  const phone = usePhone();
  const host = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const el = document.createElement('div'); el.setAttribute('data-helper-root', ''); document.body.appendChild(el); host.current = el; setMounted(true);
    return () => { el.remove(); host.current = null; };
  }, []);
  if (!mounted || !host.current) return null;
  return createPortal(<Overlay {...props} t={t} number={number} rtl={direction === 'rtl'} phone={phone} />, host.current);
}

function Overlay({ view, onStart, onMove, onEnd, t, number, rtl, phone }: LayerProps
  & { t: (key: MessageKey, values?: Record<string, string | number>) => string; number: (n: number) => string; rtl: boolean; phone: boolean }) {
  const welcome = view.welcome;
  const root = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null), spot = useRef<HTMLDivElement>(null);
  const titleId = useId(), bodyId = useId();
  const [shown, setShown] = useState(false); // the dim has faded in
  const [rect, setRect] = useState<Rect | null>(null); // the spotlight, once the page has scrolled to the target
  const [place, setPlace] = useState<{ x: number; y: number; top: boolean } | null>(null);
  const previous = useRef<Rect | null>(null);
  useInertPage(root);

  const running = view.welcome ? null : view.running;
  const current = running ? running.steps[running.index] : null;
  const total = running?.steps.length ?? 0, index = running?.index ?? 0;
  const close = useCallback(() => onEnd('skipped'), [onEnd]);

  useEffect(() => { const f = requestAnimationFrame(() => setShown(true)); return () => cancelAnimationFrame(f); }, []);

  // Escape closes (it counts as Skip); Tab stays inside the box.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      const items = Array.from(box.current.querySelectorAll<HTMLElement>('button:not([disabled])'));
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (!box.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [close]);

  // Focus moves into the box when it opens (the welcome card, then the first step once it is placed).
  const ready = welcome || Boolean(place);
  // The box glides between steps, but takes its first place without moving there from a corner.
  const [glide, setGlide] = useState(false);
  useEffect(() => { if (!place || glide) return; const f = requestAnimationFrame(() => setGlide(true)); return () => cancelAnimationFrame(f); }, [place, glide]);
  useEffect(() => { if (ready) box.current?.focus({ preventScroll: true }); }, [ready, welcome]);

  // Phone: room at the end of the page as tall as the box, so a target near the end can scroll clear of it; taken away when the tour ends.
  useLayoutEffect(() => {
    if (!phone || welcome) return;
    // An empty spacer just past the end of the document (the page's own layout is not touched).
    const room = document.createElement('div');
    room.setAttribute('aria-hidden', 'true'); room.setAttribute('data-helper-room', '');
    Object.assign(room.style, { position: 'absolute', insetInlineStart: '0', top: `${document.documentElement.scrollHeight}px`, width: '1px', height: `${(box.current?.offsetHeight || 220) + 2 * EDGE}px`, pointerEvents: 'none' });
    document.body.appendChild(room);
    return () => room.remove();
  }, [phone, welcome]);

  // A step: find its target (a target that went away is skipped), scroll the page smoothly to it, then light it and place the box.
  useEffect(() => {
    if (!current || !running) return;
    const el = findTarget(current.target);
    if (!el) {
      const next = running.steps.findIndex((s, i) => i > index && findTarget(s.target));
      if (next >= 0) onMove(next); else onEnd('done');
      return;
    }
    let cancelled = false;
    const boxHeight = box.current?.offsetHeight || 220;
    const vh = window.innerHeight, header = phone ? 64 : 0;
    const r = el.getBoundingClientRect();
    if (!pinned(el)) {
      const top = header + EDGE, bottom = phone ? vh - boxHeight - 2 * EDGE : vh - EDGE;
      const room = bottom - top;
      const delta = r.height > room ? r.top - top : r.top < top || r.bottom > bottom ? r.top - top - (room - r.height) / 2 : 0;
      if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: calm() ? 'auto' : 'smooth' });
    }
    // Wait until the scroll has settled (the position is the same two frames running), at most about 700 ms.
    let last = '', same = 0, frames = 0, frame = 0;
    const settle = () => {
      if (cancelled) return;
      const b = el.getBoundingClientRect(), now = `${Math.round(b.left)},${Math.round(b.top)}`;
      same = now === last ? same + 1 : 0; last = now; frames++;
      if (same >= 2 || frames > 42) setRect({ x: b.left - PAD, y: b.top - PAD, w: b.width + 2 * PAD, h: b.height + 2 * PAD });
      else frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => { cancelled = true; cancelAnimationFrame(frame); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.target, index, phone]);

  // The spotlight follows the target when the page scrolls or the window changes size, without gliding.
  useEffect(() => {
    if (!current) return;
    const follow = () => { const el = findTarget(current.target); if (!el) return; const b = el.getBoundingClientRect(); previous.current = null; setRect({ x: b.left - PAD, y: b.top - PAD, w: b.width + 2 * PAD, h: b.height + 2 * PAD }); };
    window.addEventListener('scroll', follow, { passive: true }); window.addEventListener('resize', follow);
    return () => { window.removeEventListener('scroll', follow); window.removeEventListener('resize', follow); };
  }, [current]);

  // The spotlight glides from the last target to this one with transform only (it takes the new size at once, then scales from the old one).
  useLayoutEffect(() => {
    const el = spot.current; if (!el || !rect) return;
    const from = previous.current;
    el.style.width = `${rect.w}px`; el.style.height = `${rect.h}px`;
    if (from && !calm()) {
      el.removeAttribute('data-glide');
      el.style.transform = `translate(${from.x}px, ${from.y}px) scale(${from.w / rect.w}, ${from.h / rect.h})`;
      void el.offsetWidth;
      el.setAttribute('data-glide', '');
    }
    el.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
    previous.current = rect;
  }, [rect]);

  // The box: beside the target on a desktop (below, else above; aligned to its start edge, mirrored in Arabic); at the bottom of a phone screen,
  // or at the top when the target cannot move out from under it. A target taller than the screen shows its top (scrolled there) above the box.
  useLayoutEffect(() => {
    if (!rect || !box.current) return;
    const vw = window.innerWidth, vh = window.innerHeight, bw = box.current.offsetWidth, bh = box.current.offsetHeight;
    if (phone) {
      // At the bottom unless it would cover the target; then at the top if the target is clear of it there; else at the bottom (a tall target's top is in view).
      const covered = rect.y + rect.h > vh - bh - 2 * EDGE, clearAtTop = rect.y >= 12 + bh + GAP;
      setPlace({ x: 0, y: 0, top: covered && clearAtTop }); return;
    }
    const below = rect.y + rect.h + GAP, above = rect.y - GAP - bh;
    // Neither fits: the top or the bottom of the screen, whichever covers less of the target (a tall target's top stays in view).
    const covers = (at: number) => Math.max(0, Math.min(at + bh, rect.y + rect.h) - Math.max(at, rect.y));
    const low = Math.max(EDGE, vh - bh - EDGE), fallback = covers(EDGE) < covers(low) ? EDGE : low;
    const y = below + bh <= vh - EDGE ? below : above >= EDGE ? above : fallback;
    const start = rtl ? rect.x + rect.w - bw : rect.x;
    setPlace({ x: Math.min(Math.max(start, EDGE), vw - bw - EDGE), y, top: false });
  }, [rect, phone, rtl]);

  const step = (to: number) => { if (!running) return; if (to >= total) onEnd('done'); else if (to >= 0) onMove(to); };
  const last = index === total - 1;

  return <div ref={root} data-helper data-shown={shown ? '' : undefined} className="d-helper" dir={rtl ? 'rtl' : 'ltr'}>
    <div className="d-helper-catch" aria-hidden onClick={e => e.preventDefault()} />
    <div ref={spot} aria-hidden data-helper-spot data-empty={rect && !welcome ? undefined : ''} className="d-helper-spot" />
    <div ref={box} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId} tabIndex={-1} data-helper-box
      data-phone={phone ? '' : undefined} data-top={place?.top ? '' : undefined} data-placed={ready ? '' : undefined} data-glide={glide && !phone ? '' : undefined}
      className="d-helper-box" style={!phone && place && !welcome ? { transform: `translate(${place.x}px, ${place.y}px)` } : undefined}>
      <div className="d-helper-card d-card d-card--pad d-stack-sm">
        {welcome ? <>
          <h2 id={titleId} className="d-section"><L id="helper.welcome.title" /></h2>
          <p id={bodyId} className="d-body"><L id="helper.welcome.body" /></p>
          <div className="d-helper-actions">
            <Button variant="tertiary" size="lg" data-helper-later onClick={() => onEnd('skipped')}><L id="helper.welcome.later" /></Button>
            <Button variant="primary" size="lg" data-helper-start onClick={onStart}><L id="helper.welcome.start" /></Button>
          </div>
        </> : current && <>
          <div key={index} aria-live="polite" className="d-helper-text d-stack-xs">
            <p data-helper-count className="d-meta">{t('helper.step_of', { current: number(index + 1), total: number(total) })}</p>
            <h2 id={titleId} data-helper-title className="d-label">{t(current.titleKey as MessageKey)}</h2>
            <p id={bodyId} data-helper-body className="d-body">{t(current.bodyKey as MessageKey)}</p>
          </div>
          <ol aria-hidden className="d-helper-dots">{running!.steps.map((s, i) => <li key={s.target + i} data-on={i <= index ? '' : undefined} className="d-helper-dot"><span /></li>)}</ol>
          <div className="d-helper-actions">
            <Button variant="tertiary" size="lg" data-helper-skip onClick={() => onEnd('skipped')}><L id="helper.skip" /></Button>
            <span className="d-helper-spacer" />
            {/* Back keeps its place on the first step (hidden, disabled), so Next never moves under the finger or loses focus. */}
            <Button size="lg" data-helper-back disabled={index === 0} aria-hidden={index === 0 || undefined} className={index === 0 ? 'd-helper-hidden' : undefined} onClick={() => step(index - 1)}><L id="helper.back" /></Button>
            <Button variant="primary" size="lg" data-helper-next={last ? undefined : ''} data-helper-done={last ? '' : undefined} onClick={() => step(index + 1)}><L id={last ? 'helper.done' : 'helper.next'} /></Button>
          </div>
        </>}
      </div>
    </div>
  </div>;
}

/** Home: offers the first-run walkthrough when the database has no outcome for this teacher (read with Home's own data) and this tab has not had it. */
export function FirstRunWalkthrough({ pending }: { pending: boolean }) {
  const helper = useHelper();
  const offered = useRef(false);
  useEffect(() => {
    if (!pending || !helper || offered.current) return;
    offered.current = true;
    const f = requestAnimationFrame(() => helper.offerFirstRun());
    return () => cancelAnimationFrame(f);
  }, [pending, helper]);
  return null;
}
