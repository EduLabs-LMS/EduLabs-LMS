'use client';
import { TeacherSurface } from '@/frontend/components/design/surface';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { BrandLogo } from '@/frontend/components/brand-logo';
import { Avatar, Icon, type IconName } from '@/frontend/components/design';
import Footer, { FooterCredits } from '@/frontend/components/footer';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { useApplicationAuth, useWebsiteNavigation } from '@/frontend/components/providers/application-auth-provider';
import { useLoadingRouter } from '@/frontend/components/providers/use-loading-router';
import { TeacherNav } from '@/frontend/features/teacher-home/teacher-nav';
import { clearFirstRunInTab, HelperProvider, markFirstRunReplay, useHelper } from '@/frontend/features/teacher-helper/helper';
import { requestGuardedAction } from '@/frontend/lib/guarded-action';
import { notePageRender, usePageEntry } from '@/frontend/lib/page-entry';
import { noteTeacherLocation } from '@/frontend/lib/student-return';
import { attendancePathPattern } from '@/shared/teacher-attendance';
import { teacherHomeHref, teacherNav, teacherSettingsActive } from '@/shared/teacher-home';
import { useFramePrefs } from './frame-prefs';
import { UnreadProvider, useUnread } from './unread';

const SETTINGS = '/teacher/settings';
const ACCOUNT = '/teacher/settings/account';
const HELP = '/support';
const NOTIFICATIONS = '/notifications';
const HOLD_MS = 380;
const MOVE_CANCEL_PX = 10;
const SWIPE_UP_PX = 22;

/** Signing out while an attendance save is running asks first, like every other way out of that page. */
function useSignOut() {
  const { signOut } = useApplicationAuth();
  return () => requestGuardedAction(() => { void signOut(); });
}

function useTeacherIdentity() {
  const { user } = useApplicationAuth();
  const navigation = useWebsiteNavigation();
  const id = user?.id ?? navigation?.viewer.id ?? 'teacher';
  const name = user?.fullName?.trim() || navigation?.viewer.displayName?.trim() || '';
  const space = navigation?.organizations.find(o => navigation.staffOrganizationIds.includes(o.id))?.name;
  return { id, name, space, email: user?.email, imageUrl: user?.imageUrl };
}

/** Triggers the first-run walkthrough again from the phone account menu or desktop profile menu. */
function useReplayWalkthrough() {
  const router = useLoadingRouter();
  const pathname = usePathname() ?? '';
  const helper = useHelper();
  return useCallback(async () => {
    try {
      await fetch('/api/teacher/walkthrough', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ outcome: null }) });
    } catch { /* keep going so local/offline preview still opens the walkthrough */ }
    clearFirstRunInTab();
    if (pathname === teacherHomeHref || pathname === '/') {
      helper?.offerFirstRun({ skippable: true });
    } else {
      markFirstRunReplay();
      router.push(teacherHomeHref);
    }
  }, [helper, pathname, router]);
}

/**
 * Desktop profile card + M3 Expressive upward-extending pop-up menu:
 * - The profile section (avatar, name, space/role, and unread bell) sits inside its own framed backdrop card at the bottom of the sidebar.
 * - Clicking the profile section extends that exact framed backdrop smoothly straight upward (never sideways) using a CSS grid-row drawer
 *   so both opening and closing are 100% continuous, unclipped, and interruptible.
 * - Settings is a direct link that immediately opens full Settings.
 */
function DesktopProfileDock({ pathname }: { pathname: string }) {
  const { t, number } = useLanguage();
  const unread = useUnread();
  const { id, name, space, email, imageUrl } = useTeacherIdentity();
  const signOut = useSignOut();
  const replayWalkthrough = useReplayWalkthrough();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const settingsActive = teacherSettingsActive(pathname);
  const notificationsActive = pathname === NOTIFICATIONS;

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  // Close when navigating to another page or when the walkthrough moves on.
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener('edulabs:helper-close-menus', close);
    return () => window.removeEventListener('edulabs:helper-close-menus', close);
  }, []);

  // Escape closes and returns focus to the profile trigger.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeMenu, open]);

  const itemTab = open ? 0 : -1;

  return <div className="d-me" data-teacher-me>
    {open && <div className="d-desktop-scrim" aria-hidden="true" onClick={() => closeMenu(false)} />}

    <div className="d-pdock-slot">
      <div className={['d-pdock', open ? 'd-pdock--open' : '', settingsActive ? 'd-pdock--active' : ''].filter(Boolean).join(' ')}
        data-tour="nav-account-desktop"
        data-open={open ? 'true' : 'false'}>
        <div className="d-pdock-drawer" aria-hidden={!open}>
          <div className="d-pdock-drawer-clip">
            <div data-profile-menu={open ? '' : undefined} className="d-pdock-menu" role="menu" aria-label={t('th.account_menu.label')}>
              {email && <p className="d-pgrow-email" data-profile-email><bdi dir="ltr">{email}</bdi></p>}

              <Link href={ACCOUNT} role="menuitem" tabIndex={itemTab} className="d-pgrow-item" style={{ '--pm-i': 5 } as CSSProperties}
                data-teacher-account-link onClick={() => closeMenu(false)}>
                <Icon name="students" size={18} />
                <span className="d-pgrow-grow"><L id="ts.account.title" /></span>
              </Link>

              <Link href={SETTINGS} role="menuitem" tabIndex={itemTab} className="d-pgrow-item" style={{ '--pm-i': 4 } as CSSProperties}
                data-teacher-settings-link onClick={() => closeMenu(false)}>
                <Icon name="settings" size={18} />
                <span className="d-pgrow-grow"><L id="th.nav.settings" /></span>
              </Link>

              <button type="button" role="menuitem" tabIndex={itemTab} className="d-pgrow-item" style={{ '--pm-i': 3 } as CSSProperties}
                data-teacher-walkthrough onClick={() => { closeMenu(false); void replayWalkthrough(); }}>
                <Icon name="play" size={18} />
                <span className="d-pgrow-grow"><L id="th.account_menu.walkthrough" /></span>
              </button>

              <a href={HELP} role="menuitem" tabIndex={itemTab} className="d-pgrow-item" style={{ '--pm-i': 2 } as CSSProperties}
                data-teacher-support onClick={() => closeMenu(false)}>
                <Icon name="help" size={18} />
                <span className="d-pgrow-grow"><L id="th.nav.help" /></span>
              </a>

              <button type="button" role="menuitem" tabIndex={itemTab} className="d-pgrow-item d-pgrow-item--danger" style={{ '--pm-i': 1 } as CSSProperties}
                data-teacher-signout onClick={() => { closeMenu(false); signOut(); }}>
                <Icon name="logout" size={18} />
                <span className="d-pgrow-grow"><L id="navigation.sign_out" /></span>
              </button>

              <div className="d-pgrow-sep" />
            </div>
          </div>
        </div>

        <div className="d-pdock-base">
          <button ref={triggerRef} type="button" data-teacher-profile
            data-active={settingsActive ? 'true' : undefined}
            aria-label={t('th.profile.menu')}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => (open ? closeMenu(true) : setOpen(true))}
            className="d-profile">
            <Avatar id={id} name={name} imageUrl={imageUrl} tone={1} />
            <span className="d-profile-text">
              <span className="d-label" dir="auto" data-profile-name><bdi dir="auto">{name || <L id="th.profile.no_name" />}</bdi></span>
              <span className="d-meta" dir="auto" data-profile-space><bdi dir="auto">{space || <L id="th.nav.staff" />}</bdi></span>
            </span>
          </button>
          <Link href={NOTIFICATIONS} data-nav="notifications" data-teacher-bell aria-current={notificationsActive ? 'page' : undefined}
            aria-label={unread === null ? t('settings.notifications') : t('notifications.bell', { count: number(unread) })} className="d-bell-btn d-focus">
            <Icon name="bell" size={20} />
            {unread !== null && unread > 0 && <span aria-hidden data-unread-count className="d-bcount">{unread > 99 ? '99+' : number(unread)}</span>}
          </Link>
        </div>
      </div>
    </div>
  </div>;
}

/**
 * Desktop sidebar:
 * - EduLabs logo at top
 * - Main menu: Home, Groups, Students, Classwork, Courses
 * - Bottom section: framed teacher profile card that smoothly extends straight upward into the account & settings pop-up
 */
function DesktopSidebar({ pathname }: { pathname: string }) {
  return <aside data-teacher-sidebar className="d-sidebar">
    <div className="d-sidebar-logo"><BrandLogo href={teacherHomeHref} /></div>
    <div className="d-sidebar-scroll"><TeacherNav /></div>
    <div data-teacher-footer className="d-sidebar-bottom">
      <DesktopProfileDock pathname={pathname} />
    </div>
  </aside>;
}

/** Phone header: EduLabs logo only. No bell and no "?" help button (GUIDE.md). */
function PhoneHeader() {
  return <header data-teacher-phone-header className="d-phone-header">
    <BrandLogo href={teacherHomeHref} size="phone" />
  </header>;
}

const phoneTabOrder = ['groups', 'students', 'home', 'classwork', 'courses'] as const;
const tabIcon: Record<(typeof teacherNav)[number]['key'], IconName> = {
  home: 'home',
  groups: 'groups',
  students: 'students',
  classwork: 'classwork',
  courses: 'courses',
};

/**
 * Phone bottom bar (GUIDE.md): Groups, Students, [photo = Home], Classwork, Courses.
 * - Center photo is Home, with no label, red unread count badge, and ring when Home is open (photo never darkened).
 * - Pressing and holding the photo grows the account menu out of the photo: Sign out in its own top group,
 *   then teacher header, Show me around again, Settings, My account, Notifications (with unread pill).
 * - No More tab; M3 Expressive pill around selected icon only; optional "Icons only" mode.
 */
function BottomTabs({ pathname, iconsOnly }: { pathname: string; iconsOnly: boolean }) {
  const { t, number } = useLanguage();
  const unread = useUnread();
  const { id, name, space, imageUrl } = useTeacherIdentity();
  const signOut = useSignOut();
  const replayWalkthrough = useReplayWalkthrough();
  const [menuOpen, setMenuOpen] = useState(false);
  const homeRef = useRef<HTMLAnchorElement>(null);
  const firstItemRef = useRef<HTMLButtonElement>(null);
  const holdTimer = useRef<number | null>(null);
  const startPoint = useRef<{ x: number; y: number } | null>(null);
  const gestureCleanup = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);

  const byKey = Object.fromEntries(teacherNav.map(item => [item.key, item])) as Record<(typeof teacherNav)[number]['key'], (typeof teacherNav)[number]>;
  const homeItem = byKey.home;
  const homeActive = homeItem.match(pathname);

  const clearHold = useCallback(() => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
    gestureCleanup.current?.();
    gestureCleanup.current = null;
    startPoint.current = null;
  }, []);

  const closeMenu = useCallback((restoreFocus = false) => {
    setMenuOpen(false);
    if (restoreFocus) requestAnimationFrame(() => homeRef.current?.focus());
  }, []);

  // Close when navigating to another page or when the walkthrough moves on.
  useEffect(() => { setMenuOpen(false); }, [pathname]);
  useEffect(() => {
    const close = () => setMenuOpen(false);
    window.addEventListener('edulabs:helper-close-menus', close);
    return () => window.removeEventListener('edulabs:helper-close-menus', close);
  }, []);

  // Escape closes the account menu and returns focus to Home.
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen, closeMenu]);

  useEffect(() => () => clearHold(), [clearHold]);

  const onHomePointerDown = (e: PointerEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    clearHold();
    suppressClick.current = false;
    startPoint.current = { x: e.clientX, y: e.clientY };
    const onMove = (ev: globalThis.PointerEvent) => {
      if (!startPoint.current) return;
      const dx = ev.clientX - startPoint.current.x;
      const dy = ev.clientY - startPoint.current.y;
      if (dy <= -SWIPE_UP_PX && Math.abs(dy) > Math.abs(dx)) {
        clearHold();
        suppressClick.current = true;
        setMenuOpen(true);
        return;
      }
      if (holdTimer.current !== null && Math.hypot(dx, dy) > MOVE_CANCEL_PX) {
        window.clearTimeout(holdTimer.current);
        holdTimer.current = null;
      }
    };
    const onEnd = () => clearHold();
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    gestureCleanup.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
    holdTimer.current = window.setTimeout(() => {
      clearHold();
      suppressClick.current = true;
      setMenuOpen(true);
    }, HOLD_MS);
  };

  const onHomeKeyDown = (e: KeyboardEvent<HTMLAnchorElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      setMenuOpen(true);
      requestAnimationFrame(() => firstItemRef.current?.focus());
    }
  };

  const homeLabel = unread !== null && unread > 0
    ? t('th.phone_home.label_unread', { count: number(unread) })
    : t('th.phone_home.label');

  return <>
    {menuOpen && <div className="d-scrim" data-phone-menu-scrim aria-hidden onClick={() => closeMenu(true)} />}
    <nav aria-label={t('th.nav.label')} data-teacher-tabs data-tour="menu"
      className={['d-bottom-tabs', iconsOnly ? 'd-bottom-tabs--ionly' : '', menuOpen ? 'd-held-bar' : ''].filter(Boolean).join(' ')}>
      <div className="d-bpill">
        {phoneTabOrder.map(key => {
          const item = byKey[key];
          if (key === 'home') {
            return <Link key="home" ref={homeRef} href={item.href} draggable={false}
              aria-current={homeActive ? 'page' : undefined}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={homeLabel}
              data-bottom-tab="home"
              data-tour="nav-home-phone"
              className={['d-bottom-tab d-bottom-tab--me', menuOpen ? 'd-held' : ''].filter(Boolean).join(' ')}
              onPointerDown={onHomePointerDown}
              onPointerUp={clearHold}
              onPointerCancel={clearHold}
              onContextMenu={e => { e.preventDefault(); clearHold(); setMenuOpen(true); }}
              onClick={e => {
                if (suppressClick.current) {
                  e.preventDefault();
                  suppressClick.current = false;
                  return;
                }
                if (pathname === item.href) e.preventDefault();
              }}
              onKeyDown={onHomeKeyDown}>
              <span className="d-bpi">
                <span className="d-bme-c">
                  <Avatar id={id} name={name} imageUrl={imageUrl} tone={1} />
                  {unread !== null && unread > 0 && <span aria-hidden data-phone-unread className="d-nbadge">{unread > 99 ? '99+' : number(unread)}</span>}
                </span>
              </span>
            </Link>;
          }
          return <Link key={key} href={item.href}
            aria-current={item.match(pathname) ? 'page' : undefined}
            data-bottom-tab={key}
            data-tour={key === 'groups' ? 'nav-groups' : key === 'students' ? 'nav-students' : key === 'classwork' ? 'nav-classwork' : 'nav-courses'}
            className="d-bottom-tab">
            <span className="d-bpi">
              <span className="d-bottom-tab-icon"><Icon name={tabIcon[key]} size={24} /></span>
              <span className="d-bottom-tab-label"><L id={`th.nav.${key}`} /></span>
            </span>
          </Link>;
        })}
      </div>
      {menuOpen && <div className="d-hgrow" data-phone-account-menu>
        <div className="d-hm-seg d-hm-out" role="menu" aria-label={t('th.account_menu.signout_group')}>
          <button ref={firstItemRef} type="button" role="menuitem" className="d-hm-i d-hm-i--out" style={{ '--hm-i': 5 } as CSSProperties}
            data-phone-menu-item="signout" onClick={() => { closeMenu(); signOut(); }}>
            <Icon name="logout" size={20} />
            <span><L id="navigation.sign_out" /></span>
          </button>
        </div>
        <div className="d-hm-seg d-hmenu" role="menu" aria-label={t('th.account_menu.label')}>
          <div className="d-hm-me">
            <Avatar id={id} name={name} imageUrl={imageUrl} tone={1} />
            <span className="d-hm-me-text">
              <span className="d-hm-me-name"><bdi dir="auto">{name || <L id="th.profile.no_name" />}</bdi></span>
              {space && <span className="d-hm-me-space"><bdi dir="auto">{space}</bdi></span>}
            </span>
          </div>
          <button type="button" role="menuitem" className="d-hm-i" style={{ '--hm-i': 4 } as CSSProperties}
            data-phone-menu-item="walkthrough" onClick={() => { closeMenu(); void replayWalkthrough(); }}>
            <Icon name="play" size={20} />
            <span className="d-hm-grow"><L id="th.account_menu.walkthrough" /></span>
          </button>
          <Link href={SETTINGS} role="menuitem" className="d-hm-i" style={{ '--hm-i': 3 } as CSSProperties}
            data-phone-menu-item="settings" onClick={() => closeMenu()}>
            <Icon name="settings" size={20} />
            <span className="d-hm-grow"><L id="th.nav.settings" /></span>
          </Link>
          <Link href={ACCOUNT} role="menuitem" className="d-hm-i" style={{ '--hm-i': 2 } as CSSProperties}
            data-phone-menu-item="account" onClick={() => closeMenu()}>
            <Icon name="students" size={20} />
            <span className="d-hm-grow"><L id="ts.account.title" /></span>
          </Link>
          <Link href={NOTIFICATIONS} role="menuitem" className="d-hm-i" style={{ '--hm-i': 1 } as CSSProperties}
            data-phone-menu-item="notifications" onClick={() => closeMenu()}>
            <Icon name="bell" size={20} />
            <span className="d-hm-grow"><L id="settings.notifications" /></span>
            {unread !== null && unread > 0 && <span className="d-ncount">{unread > 99 ? '99+' : number(unread)}</span>}
          </Link>
        </div>
        <span className="d-hneck" aria-hidden="true" />
        <button type="button" className="d-hcap" aria-label={t('th.nav.home')} onClick={() => closeMenu(true)}>
          <Avatar id={id} name={name} imageUrl={imageUrl} tone={1} />
        </button>
      </div>}
    </nav>
  </>;
}

/**
 * Native Material You overlay scrollbar integrated into the rounded desktop tab frame (.d-panel).
 * Hidden when idle; smoothly reveals on scroll or pointer hover along the inline-end edge,
 * supports direct thumb dragging and track jumping, and never shifts page layout.
 */
function PanelScrollbar({ target, pathname }: { target: RefObject<HTMLDivElement | null>; pathname: string }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragRef = useRef<{ startY: number; startTop: number; maxScroll: number; maxThumbTop: number } | null>(null);
  const [metrics, setMetrics] = useState<{ visible: boolean; height: number; top: number }>({ visible: false, height: 0, top: 0 });
  const [scrolling, setScrolling] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);

  const measure = useCallback(() => {
    const el = target.current;
    const track = trackRef.current;
    if (!el) return;
    const { scrollHeight, clientHeight, scrollTop } = el;
    const maxScroll = scrollHeight - clientHeight;
    if (maxScroll <= 2) {
      setMetrics(prev => (prev.visible ? { visible: false, height: 0, top: 0 } : prev));
      return;
    }
    const trackH = track?.clientHeight || Math.max(1, clientHeight - 44);
    const ratio = clientHeight / scrollHeight;
    const height = Math.max(36, Math.min(trackH, Math.round(trackH * ratio)));
    const maxThumbTop = Math.max(1, trackH - height);
    const top = Math.round((scrollTop / maxScroll) * maxThumbTop);
    setMetrics(prev => (prev.visible && prev.height === height && prev.top === top ? prev : { visible: true, height, top }));
  }, [target]);

  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const scheduleMeasure = () => requestAnimationFrame(measure);
    scheduleMeasure();

    const onScroll = () => {
      measure();
      setScrolling(true);
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setScrolling(false), 900);
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', scheduleMeasure);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleMeasure) : null;
    if (ro) {
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(scheduleMeasure) : null;
    if (mo) mo.observe(el, { childList: true, subtree: true });

    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', scheduleMeasure);
      ro?.disconnect();
      mo?.disconnect();
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [measure, pathname, target]);

  const onThumbDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = target.current;
    const track = trackRef.current;
    if (!el || !track || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const maxThumbTop = Math.max(1, track.clientHeight - metrics.height);
    dragRef.current = { startY: e.clientY, startTop: el.scrollTop, maxScroll, maxThumbTop };
    setDragging(true);
  };

  const onThumbMove = (e: PointerEvent<HTMLDivElement>) => {
    const el = target.current;
    const d = dragRef.current;
    if (!el || !d) return;
    const deltaY = e.clientY - d.startY;
    el.scrollTop = Math.max(0, Math.min(d.maxScroll, d.startTop + (deltaY / d.maxThumbTop) * d.maxScroll));
  };

  const onThumbUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
  };

  const onTrackDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = target.current;
    const track = trackRef.current;
    if (!el || !track || e.target !== track || e.button !== 0) return;
    const rect = track.getBoundingClientRect();
    const clickY = e.clientY - rect.top - metrics.height / 2;
    const maxThumbTop = Math.max(1, rect.height - metrics.height);
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const nextTop = Math.max(0, Math.min(1, clickY / maxThumbTop)) * maxScroll;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: nextTop, behavior: calm ? 'auto' : 'smooth' });
  };

  const shown = metrics.visible && (scrolling || hovered || dragging);

  return <div
    aria-hidden="true"
    data-frame-scrollbar
    data-overflow={metrics.visible ? 'true' : 'false'}
    data-shown={shown ? 'true' : 'false'}
    data-hovered={hovered ? 'true' : 'false'}
    data-dragging={dragging ? 'true' : 'false'}
    className="d-fscroll"
    onPointerEnter={() => setHovered(true)}
    onPointerLeave={() => setHovered(false)}
  >
    <div ref={trackRef} className="d-fscroll-track" onPointerDown={onTrackDown}>
      {metrics.visible && <div
        className="d-fscroll-thumb"
        style={{ height: `${metrics.height}px`, transform: `translateY(${metrics.top}px)` }}
        onPointerDown={onThumbDown}
        onPointerMove={onThumbMove}
        onPointerUp={onThumbUp}
        onPointerCancel={onThumbUp}
      />}
    </div>
  </div>;
}

/**
 * The teacher app frame:
 * - Desktop: 232 px sidebar on canvas beside a rounded 28 px content panel.
 * - Phone: 64 px logo header with soft bottom fade, and a 5-slot M3 Expressive bottom bar with center photo Home + hold-for-account menu.
 * Attendance hides the bottom tabs so its own sticky buttons stay the only thing at the bottom.
 */
export function TeacherFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  const noTabs = attendancePathPattern.test(pathname);
  const main = useRef<HTMLElement>(null);
  const panelScroll = useRef<HTMLDivElement>(null);
  const prefs = useFramePrefs();
  notePageRender(pathname);
  usePageEntry(main, pathname);
  useEffect(() => {
    noteTeacherLocation(pathname, typeof window !== 'undefined' ? window.location.search : '');
  }, [pathname]);
  return <UnreadProvider><HelperProvider>
    <div data-lms-shell data-teacher-shell data-tabs={noTabs ? 'hidden' : undefined}
      data-glass={prefs.glass ? 'on' : undefined}
      data-sidebar-style={prefs.sidebarStyle}
      data-bar-labels={prefs.iconsOnly ? 'icons' : undefined}
      className="d-shell">
      <PhoneHeader />
      <DesktopSidebar pathname={pathname} />
      <div className="d-main">
        <div className="d-panel">
          <div ref={panelScroll} className="d-panel-scroll">
            <main ref={main} data-enter="" className="d-main-inner"><TeacherSurface>{children}</TeacherSurface></main>
            <div className="hidden md:block"><Footer audience="teacher" /></div>
            <p data-teacher-phone-footer className="d-phone-footer"><FooterCredits /></p>
          </div>
          <PanelScrollbar target={panelScroll} pathname={pathname} />
        </div>
      </div>
      {!noTabs && <BottomTabs pathname={pathname} iconsOnly={prefs.iconsOnly} />}
    </div>
  </HelperProvider></UnreadProvider>;
}
