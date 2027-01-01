'use client';
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter } from 'next/navigation';
import { Button } from '@/frontend/components/design/button';
import { usePhone } from '@/frontend/components/design/use-phone';
import { L, useLanguage } from '@/frontend/components/language-provider';
import type { MessageKey } from '@/frontend/locales/messages';
import { FIRST_RUN_TAB_KEY, tourFor, tours, type TourId, type TourInteraction, type TourStep } from './steps';

/**
 * The Helper (TEACHER_UI_SPEC.md, "Helper"): a spotlight tour. The page is dimmed in a soft dark green, the explained part stays bright with a rounded
 * cut-out and a thin green outline, the page scrolls to it, then a small box shows the step. One tour at a time, only inside the teacher frame.
 * The first-run walkthrough opens each tab before showing it off, includes a hands-on profile-menu step, and is required on initial onboarding
 * while staying skippable when replayed from Settings or the account menu.
 */
type Outcome = 'done' | 'skipped';
type Running = { tour: TourId; steps: TourStep[]; index: number; returnTo: HTMLElement | null; firstRun: boolean; forced: boolean; completed: string[] };
type View = { welcome: true; forced: boolean } | { welcome: false; running: Running };
type OfferOptions = { skippable?: boolean };
type Helper = { tour: TourId | null; available: boolean; start: (tour: TourId, returnTo: HTMLElement | null) => void; offerFirstRun: (options?: OfferOptions) => void };
const HelperContext = createContext<Helper | null>(null);
export const useHelper = () => useContext(HelperContext);

const calm = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const RESUME_KEY = 'edulabs.helper.resume';
const REPLAY_KEY = 'edulabs.helper.replay';
type ResumeState = { tour: TourId; index: number; route: string; forced: boolean; completed: string[] };

const readResume = (): ResumeState | null => {
  try {
    const raw = sessionStorage.getItem(RESUME_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ResumeState>;
    if (!parsed || typeof parsed.tour !== 'string' || typeof parsed.index !== 'number' || typeof parsed.route !== 'string') return null;
    if (!(parsed.tour in tours)) return null;
    return {
      tour: parsed.tour as TourId,
      index: parsed.index,
      route: parsed.route,
      forced: Boolean(parsed.forced),
      completed: Array.isArray(parsed.completed) ? parsed.completed.filter((x): x is string => typeof x === 'string') : [],
    };
  } catch {
    return null;
  }
};
const writeResume = (state: ResumeState) => { try { sessionStorage.setItem(RESUME_KEY, JSON.stringify(state)); } catch { /* private mode */ } };
const clearResume = () => { try { sessionStorage.removeItem(RESUME_KEY); } catch { /* nothing kept */ } };
const closeOpenMenus = () => { try { window.dispatchEvent(new CustomEvent('edulabs:helper-close-menus')); } catch { /* SSR */ } };

export const markFirstRunReplay = () => { try { sessionStorage.setItem(REPLAY_KEY, '1'); } catch { /* private mode */ } };
const hasFirstRunReplay = () => { try { return sessionStorage.getItem(REPLAY_KEY) === '1'; } catch { return false; } };
const consumeFirstRunReplay = () => {
  try {
    const flag = sessionStorage.getItem(REPLAY_KEY) === '1';
    if (flag) sessionStorage.removeItem(REPLAY_KEY);
    return flag;
  } catch {
    return false;
  }
};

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

function isInteractionOpen(interaction: TourInteraction): boolean {
  if (interaction === 'phone-menu') return Boolean(document.querySelector('[data-phone-account-menu]'));
  if (interaction === 'desktop-menu') return document.querySelector('[data-tour="nav-account-desktop"]')?.getAttribute('data-open') === 'true';
  return false;
}

function resolveSpotElement(step: TourStep, revealed: boolean): HTMLElement | null {
  if (step.interactive === 'phone-menu' && revealed) {
    const menu = document.querySelector<HTMLElement>('[data-phone-account-menu]');
    if (menu) return menu;
  }
  return findTarget(step.target);
}

function resolveActionElement(step: TourStep): HTMLElement | null {
  if (step.interactive === 'desktop-menu') {
    const btn = document.querySelector<HTMLElement>('[data-tour="nav-account-desktop"] [data-teacher-profile]');
    if (btn) return btn;
  }
  return findTarget(step.target);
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
  const router = useRouter();
  const tour = tourFor(pathname);
  const [available, setAvailable] = useState(false);
  // One overlay for the welcome card and the tour that follows it, so the dim never goes out and comes back between them.
  const [view, setView] = useState<View | null>(null);
  const viewRef = useRef<View | null>(null);
  const pendingNavRef = useRef<{ running: Running; targetRoute: string } | null>(null);
  const prevPathRef = useRef(pathname);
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

  const navigateForStep = useCallback((nextRunning: Running, targetRoute: string) => {
    closeOpenMenus();
    writeResume({
      tour: nextRunning.tour,
      index: nextRunning.index,
      route: targetRoute,
      forced: nextRunning.forced,
      completed: nextRunning.completed,
    });
    pendingNavRef.current = { running: nextRunning, targetRoute };
    router.push(targetRoute);
  }, [router]);

  const start = useCallback((id: TourId, returnTo: HTMLElement | null) => {
    const steps = present(tours[id]);
    if (!steps.length) { if (viewRef.current?.welcome) { show(null); keepInTab(); } return; }
    consumeFirstRunReplay();
    const forced = Boolean(viewRef.current?.welcome && viewRef.current.forced);
    const running: Running = { tour: id, steps, index: 0, returnTo, firstRun: id === 'first_run', forced, completed: [] };
    const targetRoute = steps[0]?.route;
    if (targetRoute && pathname !== targetRoute) {
      navigateForStep(running, targetRoute);
      return;
    }
    show({ welcome: false, running });
  }, [navigateForStep, pathname, show]);

  const offerFirstRun = useCallback((options?: OfferOptions) => {
    if (viewRef.current) return;
    const consumed = consumeFirstRunReplay();
    const replay = Boolean(options?.skippable) || consumed;
    if (!replay && !firstRunAllowedInTab()) return;
    show({ welcome: true, forced: !replay });
  }, [show]);

  // The first-run outcome is written once; a failed write is not retried in this tab and shows nothing (the next visit asks the database again).
  const finishFirstRun = useCallback((outcome: Outcome) => { keepInTab(); void record(outcome).catch(() => undefined); }, []);
  const end = useCallback((outcome: Outcome) => {
    const current = viewRef.current;
    if (!current) return;
    const forced = current.welcome ? current.forced : current.running.forced;
    if (outcome === 'skipped' && forced) return;
    pendingNavRef.current = null;
    clearResume();
    consumeFirstRunReplay();
    closeOpenMenus();
    show(null);
    if (current.welcome) { finishFirstRun('skipped'); focusBack(null); return; }
    if (current.running.firstRun) finishFirstRun(outcome);
    if (current.running.firstRun && outcome === 'done' && pathname !== '/home') {
      router.push('/home');
      return;
    }
    focusBack(current.running.returnTo);
  }, [finishFirstRun, pathname, router, show]);

  const move = useCallback((index: number) => {
    const current = viewRef.current;
    if (!current || current.welcome) return;
    closeOpenMenus();
    const nextRunning: Running = { ...current.running, index };
    const targetRoute = nextRunning.steps[index]?.route;
    if (targetRoute && pathname !== targetRoute) {
      navigateForStep(nextRunning, targetRoute);
      return;
    }
    show({ welcome: false, running: nextRunning });
  }, [navigateForStep, pathname, show]);

  const completeInteraction = useCallback((target: string) => {
    const current = viewRef.current;
    if (!current || current.welcome) return;
    if (current.running.completed.includes(target)) return;
    show({ welcome: false, running: { ...current.running, completed: [...current.running.completed, target] } });
  }, [show]);

  // Handle planned tab-opening transitions (both SPA and full-reload), replay triggers, and unexpected page leaves.
  useEffect(() => {
    const prev = prevPathRef.current;
    prevPathRef.current = pathname;

    const pending = pendingNavRef.current;
    if (pending) {
      if (pending.targetRoute === pathname) {
        pendingNavRef.current = null;
        clearResume();
        show({ welcome: false, running: pending.running });
        return;
      }
      if (prev !== pathname) {
        pendingNavRef.current = null;
        clearResume();
      }
    }

    if (!viewRef.current) {
      const resume = readResume();
      if (resume) {
        clearResume();
        if (resume.route === pathname) {
          const steps = present(tours[resume.tour]);
          if (steps.length && resume.index >= 0 && resume.index < steps.length) {
            show({
              welcome: false,
              running: {
                tour: resume.tour,
                steps,
                index: resume.index,
                returnTo: null,
                firstRun: resume.tour === 'first_run',
                forced: resume.forced,
                completed: resume.completed,
              },
            });
            return;
          }
        }
      }
      if (pathname === '/home' && hasFirstRunReplay()) {
        offerFirstRun({ skippable: true });
        return;
      }
    }

    if (prev !== pathname) {
      const current = viewRef.current;
      if (!current) return;
      clearResume();
      closeOpenMenus();
      show(null);
      if (current.welcome || current.running.firstRun) finishFirstRun('skipped');
    }
  }, [pathname, finishFirstRun, offerFirstRun, show]);

  return <HelperContext.Provider value={{ tour, available, start, offerFirstRun }}>
    {children}
    {view && <Layer view={view} onStart={() => start('first_run', null)} onMove={move} onEnd={end} onCompleteInteraction={completeInteraction} />}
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

/** Everything outside the tour is inert while it is open (paused only during an interactive step so the user can perform the gesture). */
function useInertPage(root: React.RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const mine = root.current?.closest('[data-helper-root]');
    const changed = Array.from(document.body.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el !== mine && !el.inert);
    changed.forEach(el => { el.inert = true; });
    return () => changed.forEach(el => { el.inert = false; });
  }, [root, active]);
}

type Rect = { x: number; y: number; w: number; h: number };
const PAD = 6, GAP = 12, EDGE = 16;

type LayerProps = {
  view: View;
  onStart: () => void;
  onMove: (index: number) => void;
  onEnd: (outcome: Outcome) => void;
  onCompleteInteraction: (target: string) => void;
};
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

function Overlay({ view, onStart, onMove, onEnd, onCompleteInteraction, t, number, rtl, phone }: LayerProps
  & { t: (key: MessageKey, values?: Record<string, string | number>) => string; number: (n: number) => string; rtl: boolean; phone: boolean }) {
  const welcome = view.welcome;
  const forced = view.welcome ? view.forced : view.running.forced;
  const root = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null), spot = useRef<HTMLDivElement>(null);
  const titleId = useId(), bodyId = useId();
  const [shown, setShown] = useState(false); // the dim has faded in
  const [rect, setRect] = useState<Rect | null>(null); // the spotlight, once the page has scrolled to the target
  const [actionHole, setActionHole] = useState<Rect | null>(null); // exact interactive opening for hands-on steps
  const [place, setPlace] = useState<{ x: number; y: number; top: boolean } | null>(null);
  const previous = useRef<Rect | null>(null);

  const running = view.welcome ? null : view.running;
  const current = running ? running.steps[running.index] : null;
  const total = running?.steps.length ?? 0, index = running?.index ?? 0;
  const interaction = current?.interactive ?? null;
  const alreadyTried = Boolean(current && running?.completed.includes(current.target));
  const [menuRevealed, setMenuRevealed] = useState(false);
  const tried = alreadyTried || menuRevealed;
  const awaitingAction = Boolean(interaction && !tried);

  useInertPage(root, !awaitingAction);

  // Reset local interactive menu reveal when switching steps.
  useEffect(() => { setMenuRevealed(false); setActionHole(null); }, [index, current?.target]);

  // Watch for the user actually performing the hands-on gesture (swipe up / hold on phone, click profile card on desktop).
  useEffect(() => {
    if (!current || !interaction || tried) return;
    const verify = () => {
      if (isInteractionOpen(interaction)) {
        setMenuRevealed(true);
        onCompleteInteraction(current.target);
      }
    };
    verify();
    const observer = new MutationObserver(verify);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-open', 'class'] });
    return () => observer.disconnect();
  }, [current, interaction, tried, onCompleteInteraction]);

  const close = useCallback(() => onEnd('skipped'), [onEnd]);

  useEffect(() => { const f = requestAnimationFrame(() => setShown(true)); return () => cancelAnimationFrame(f); }, []);

  // Escape closes (it counts as Skip, ignored during forced first-run onboarding); Tab stays inside the box.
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
    const el = resolveSpotElement(current, menuRevealed);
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
    const updateHole = () => {
      if (!awaitingAction) { setActionHole(null); return; }
      const actionEl = resolveActionElement(current);
      if (!actionEl) { setActionHole(null); return; }
      const ab = actionEl.getBoundingClientRect();
      const pad = current.interactive === 'desktop-menu' ? 4 : PAD;
      setActionHole({ x: ab.left - pad, y: ab.top - pad, w: ab.width + 2 * pad, h: ab.height + 2 * pad });
    };
    // Wait until the scroll or menu spring has settled (same box two frames running), at most about 700 ms.
    let last = '', same = 0, frames = 0, frame = 0;
    const settle = () => {
      if (cancelled) return;
      const active = resolveSpotElement(current, menuRevealed);
      if (!active) return;
      const b = active.getBoundingClientRect();
      const now = `${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.width)},${Math.round(b.height)}`;
      same = now === last ? same + 1 : 0; last = now; frames++;
      if (menuRevealed || same >= 2 || frames > 42) {
        setRect({ x: b.left - PAD, y: b.top - PAD, w: b.width + 2 * PAD, h: b.height + 2 * PAD });
        updateHole();
      }
      if (same < 2 && frames <= 42) frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => { cancelled = true; cancelAnimationFrame(frame); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.target, index, phone, menuRevealed, awaitingAction]);

  // The spotlight follows the target when the page scrolls, resizes, or expands (e.g. desktop profile drawer).
  useEffect(() => {
    if (!current) return;
    const follow = () => {
      const el = resolveSpotElement(current, menuRevealed);
      if (!el) return;
      const b = el.getBoundingClientRect();
      previous.current = null;
      setRect({ x: b.left - PAD, y: b.top - PAD, w: b.width + 2 * PAD, h: b.height + 2 * PAD });
      if (awaitingAction) {
        const actionEl = resolveActionElement(current);
        if (actionEl) {
          const ab = actionEl.getBoundingClientRect();
          const pad = current.interactive === 'desktop-menu' ? 4 : PAD;
          setActionHole({ x: ab.left - pad, y: ab.top - pad, w: ab.width + 2 * pad, h: ab.height + 2 * pad });
        }
      }
    };
    const el = resolveSpotElement(current, menuRevealed);
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(follow) : null;
    if (ro && el) ro.observe(el);
    window.addEventListener('scroll', follow, { passive: true });
    window.addEventListener('resize', follow);
    return () => {
      ro?.disconnect();
      window.removeEventListener('scroll', follow);
      window.removeEventListener('resize', follow);
    };
  }, [current, menuRevealed, awaitingAction]);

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

  // The box: beside the target on a desktop (beside sidebar when targeting sidebar, else below/above; mirrored in Arabic); at the bottom of a phone screen,
  // or at the top when the target is in the lower half / covered by the box.
  useLayoutEffect(() => {
    if (!rect || !box.current) return;
    const vw = window.innerWidth, vh = window.innerHeight, bw = box.current.offsetWidth, bh = box.current.offsetHeight;
    if (phone) {
      const covered = rect.y + rect.h > vh - bh - 2 * EDGE, clearAtTop = rect.y >= 12 + bh + GAP;
      const moreRoomTop = rect.y > vh - (rect.y + rect.h);
      setPlace({ x: 0, y: 0, top: covered && (clearAtTop || moreRoomTop) }); return;
    }
    const targetEl = current ? resolveSpotElement(current, menuRevealed) : null;
    if (targetEl?.closest('aside')) {
      const beside = rtl ? rect.x - GAP - bw : rect.x + rect.w + GAP;
      if (beside >= EDGE && beside + bw <= vw - EDGE) {
        const y = Math.min(Math.max(rect.y, EDGE), vh - bh - EDGE);
        setPlace({ x: beside, y, top: false }); return;
      }
    }
    const below = rect.y + rect.h + GAP, above = rect.y - GAP - bh;
    const covers = (at: number) => Math.max(0, Math.min(at + bh, rect.y + rect.h) - Math.max(at, rect.y));
    const low = Math.max(EDGE, vh - bh - EDGE), fallback = covers(EDGE) < covers(low) ? EDGE : low;
    const y = below + bh <= vh - EDGE ? below : above >= EDGE ? above : fallback;
    const start = rtl ? rect.x + rect.w - bw : rect.x;
    setPlace({ x: Math.min(Math.max(start, EDGE), vw - bw - EDGE), y, top: false });
  }, [rect, phone, rtl, current, menuRevealed]);

  const step = (to: number) => { if (!running) return; if (to >= total) onEnd('done'); else if (to >= 0) onMove(to); };
  const last = index === total - 1;
  const tryKey: MessageKey | null = interaction
    ? interaction === 'phone-menu'
      ? (tried ? 'helper.try.done_phone' : 'helper.try.phone_menu')
      : (tried ? 'helper.try.done_desktop' : 'helper.try.desktop_menu')
    : null;

  return <div ref={root} data-helper data-shown={shown ? '' : undefined} data-helper-forced={forced ? '' : undefined}
    data-helper-interactive={awaitingAction && interaction ? interaction : undefined} className="d-helper" dir={rtl ? 'rtl' : 'ltr'}>
    {awaitingAction && actionHole ? <>
      <div className="d-helper-shield" aria-hidden onClick={e => e.preventDefault()} style={{ top: 0, left: 0, right: 0, height: `${Math.max(0, actionHole.y)}px` }} />
      <div className="d-helper-shield" aria-hidden onClick={e => e.preventDefault()} style={{ top: `${Math.max(0, actionHole.y + actionHole.h)}px`, left: 0, right: 0, bottom: 0 }} />
      <div className="d-helper-shield" aria-hidden onClick={e => e.preventDefault()} style={{ top: `${Math.max(0, actionHole.y)}px`, left: 0, width: `${Math.max(0, actionHole.x)}px`, height: `${Math.max(0, actionHole.h)}px` }} />
      <div className="d-helper-shield" aria-hidden onClick={e => e.preventDefault()} style={{ top: `${Math.max(0, actionHole.y)}px`, left: `${Math.max(0, actionHole.x + actionHole.w)}px`, right: 0, height: `${Math.max(0, actionHole.h)}px` }} />
    </> : <div className="d-helper-catch" aria-hidden onClick={e => e.preventDefault()} />}
    <div ref={spot} aria-hidden data-helper-spot data-empty={rect && !welcome ? undefined : ''} className="d-helper-spot" />
    <div ref={box} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId} tabIndex={-1} data-helper-box
      data-phone={phone ? '' : undefined} data-top={place?.top ? '' : undefined} data-placed={ready ? '' : undefined} data-glide={glide && !phone ? '' : undefined}
      className="d-helper-box" style={!phone && place && !welcome ? { transform: `translate(${place.x}px, ${place.y}px)` } : undefined}>
      <div className="d-helper-card d-card d-card--pad d-stack-sm">
        {welcome ? <>
          <h2 id={titleId} className="d-section"><L id="helper.welcome.title" /></h2>
          <p id={bodyId} className="d-body"><L id="helper.welcome.body" /></p>
          <div className="d-helper-actions">
            {!forced && <Button variant="tertiary" size="lg" data-helper-later onClick={() => onEnd('skipped')}><L id="helper.welcome.later" /></Button>}
            <Button variant="primary" size="lg" data-helper-start onClick={onStart}><L id="helper.welcome.start" /></Button>
          </div>
        </> : current && <>
          <div key={index} aria-live="polite" className="d-helper-text d-stack-xs">
            <p data-helper-count className="d-meta">{t('helper.step_of', { current: number(index + 1), total: number(total) })}</p>
            <h2 id={titleId} data-helper-title className="d-label">{t(current.titleKey as MessageKey)}</h2>
            <p id={bodyId} data-helper-body className="d-body">{t(current.bodyKey as MessageKey)}</p>
            {tryKey && <p data-helper-try={tried ? 'done' : 'wait'} className="d-helper-try">{t(tryKey)}</p>}
          </div>
          <ol aria-hidden className="d-helper-dots">{running!.steps.map((s, i) => <li key={s.target + i} data-on={i <= index ? '' : undefined} className="d-helper-dot"><span /></li>)}</ol>
          <div className="d-helper-actions">
            {!forced && <Button variant="tertiary" size="lg" data-helper-skip onClick={() => onEnd('skipped')}><L id="helper.skip" /></Button>}
            <span className="d-helper-spacer" />
            {/* Back keeps its place on the first step (hidden, disabled), so Next never moves under the finger or loses focus. */}
            <Button size="lg" data-helper-back disabled={index === 0} aria-hidden={index === 0 || undefined} className={index === 0 ? 'd-helper-hidden' : undefined} onClick={() => step(index - 1)}><L id="helper.back" /></Button>
            <Button variant="primary" size="lg" data-helper-next={last ? undefined : ''} data-helper-done={last ? '' : undefined} disabled={awaitingAction} onClick={() => step(index + 1)}><L id={last ? 'helper.done' : 'helper.next'} /></Button>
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
    const f = requestAnimationFrame(() => {
      if (offered.current) return;
      offered.current = true;
      helper.offerFirstRun();
    });
    return () => cancelAnimationFrame(f);
  }, [pending, helper]);
  return null;
}
