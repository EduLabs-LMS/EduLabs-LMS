'use client';
import { TeacherSurface } from '@/frontend/components/design/surface';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTheme } from 'next-themes';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { BrandLogo } from '@/frontend/components/brand-logo';
import { Avatar, Icon, Switch, type IconName } from '@/frontend/components/design';
import Footer, { FooterCredits } from '@/frontend/components/footer';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { useApplicationAuth, useWebsiteNavigation } from '@/frontend/components/providers/application-auth-provider';
import { useLoadingRouter } from '@/frontend/components/providers/use-loading-router';
import { TeacherNav } from '@/frontend/features/teacher-home/teacher-nav';
import { clearFirstRunInTab, HelperProvider, useHelper } from '@/frontend/features/teacher-helper/helper';
import { requestGuardedAction } from '@/frontend/lib/guarded-action';
import { notePageRender, usePageEntry } from '@/frontend/lib/page-entry';
import { attendancePathPattern } from '@/shared/teacher-attendance';
import { teacherHomeHref, teacherNav, teacherSettingsActive } from '@/shared/teacher-home';
import { setGlassPref, useFramePrefs } from './frame-prefs';
import { UnreadProvider, useUnread } from './unread';

const SETTINGS = '/teacher/settings';
const ACCOUNT = '/teacher/settings/account';
const LANGUAGE_SETTINGS = '/teacher/settings/language';
const NOTIFICATION_SETTINGS = '/teacher/settings/notifications';
const HELP = '/support';
const NOTIFICATIONS = '/notifications';
const HOLD_MS = 420;
const MOVE_CANCEL_PX = 10;
const CLOSE_MS = 220;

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
      helper?.offerFirstRun();
    } else {
      router.push(teacherHomeHref);
    }
  }, [helper, pathname, router]);
}

/**
 * Desktop profile button + M3 Expressive growing collected pop-up menu:
 * - Clicking the profile pill smoothly extends a unified pop-up directly upward out of the pill itself.
 * - Settings lives solely inside this pop-up (no duplicate sidebar Settings button) and smoothly expands
 *   its collected sub-menu (Language & appearance, Notifications, live Dark mode & See-through toggles) inside the same container.
 */
function ProfileMenu({ pathname, glass, onOpenChange }: { pathname: string; glass: boolean; onOpenChange?: (open: boolean) => void }) {
  const { t } = useLanguage();
  const { id, name, space, email, imageUrl } = useTeacherIdentity();
  const signOut = useSignOut();
  const replayWalkthrough = useReplayWalkthrough();
  const { resolvedTheme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | null>(null);
  const settingsActive = teacherSettingsActive(pathname);
  const isDark = resolvedTheme === 'dark';

  const clearTimer = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const closeMenu = useCallback((restoreFocus = false) => {
    if (!open || closing) return;
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      clearTimer();
      setOpen(false);
      setClosing(false);
      setSubOpen(false);
      if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
      return;
    }
    setClosing(true);
    clearTimer();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setOpen(false);
      setClosing(false);
      setSubOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    }, CLOSE_MS);
  }, [clearTimer, closing, open]);

  const openMenu = useCallback(() => {
    clearTimer();
    setClosing(false);
    setOpen(true);
  }, [clearTimer]);

  // Close when navigating to another page.
  useEffect(() => {
    clearTimer();
    setOpen(false);
    setClosing(false);
    setSubOpen(false);
  }, [clearTimer, pathname]);

  // Escape closes and returns focus to the profile pill.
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

  useEffect(() => () => clearTimer(), [clearTimer]);

  const toggleDark = (next: boolean) => {
    setTheme(next ? 'dark' : 'light');
    try { window.localStorage.setItem('edulabs-lms-appearance', next ? 'dark' : 'light'); } catch { /* ignore */ }
  };

  const shown = open || closing;

  useEffect(() => {
    onOpenChange?.(shown);
  }, [onOpenChange, shown]);

  return <div className="d-me-anchor">
    <button ref={triggerRef} type="button" data-teacher-profile
      data-active={settingsActive ? 'true' : undefined}
      aria-label={t('th.profile.menu')}
      aria-haspopup="menu"
      aria-expanded={open && !closing}
      onClick={() => (open && !closing ? closeMenu(true) : openMenu())}
      className={['d-profile', shown ? 'd-profile--hidden' : ''].filter(Boolean).join(' ')}>
      <Avatar id={id} name={name} imageUrl={imageUrl} tone={1} />
      <span className="d-profile-text">
        <span className="d-label" data-profile-name><bdi dir="auto">{name || <L id="th.profile.no_name" />}</bdi></span>
        {space && <span className="d-meta" data-profile-space><bdi dir="auto">{space}</bdi></span>}
      </span>
    </button>

    {shown && <>
      <div className="d-desktop-scrim" aria-hidden="true" onClick={() => closeMenu(false)} />
      <div data-profile-menu data-state={closing ? 'closing' : 'open'} className="d-pgrow" role="menu" aria-label={t('th.account_menu.label')}>
        <div className="d-pgrow-seg d-pgrow-out">
          <button type="button" role="menuitem" className="d-pgrow-item d-pgrow-item--danger" style={{ '--pm-i': 5 } as CSSProperties}
            data-teacher-signout onClick={() => { closeMenu(false); signOut(); }}>
            <Icon name="logout" size={20} />
            <span className="d-pgrow-grow"><L id="navigation.sign_out" /></span>
          </button>
        </div>

        <div className="d-pgrow-seg d-pgrow-card">
          {email && <p className="d-pgrow-email" data-profile-email><bdi dir="ltr">{email}</bdi></p>}

          <Link href={ACCOUNT} role="menuitem" className="d-pgrow-item" style={{ '--pm-i': 4 } as CSSProperties}
            data-teacher-account-link onClick={() => closeMenu(false)}>
            <Icon name="students" size={20} />
            <span className="d-pgrow-grow"><L id="ts.account.title" /></span>
          </Link>

          <div className={['d-pgrow-split', subOpen ? 'd-pgrow-split--open' : ''].filter(Boolean).join(' ')} style={{ '--pm-i': 3 } as CSSProperties}>
            <Link href={SETTINGS} role="menuitem" className="d-pgrow-item d-pgrow-split-main"
              data-teacher-settings-link onClick={() => closeMenu(false)}>
              <Icon name="settings" size={20} />
              <span className="d-pgrow-grow"><L id="th.nav.settings" /></span>
            </Link>
            <button type="button" className="d-pgrow-subbtn" data-settings-sub-toggle
              aria-expanded={subOpen} aria-label={t('th.account_menu.settings_more')}
              onClick={() => setSubOpen(v => !v)}>
              <Icon name="chevron" size={18} className="d-pgrow-chev" />
            </button>
          </div>

          <div className="d-psub" data-open={subOpen ? 'true' : 'false'} aria-hidden={!subOpen}>
            <div className="d-psub-clip">
              <div className="d-psub-inner" data-settings-submenu>
                <Link href={LANGUAGE_SETTINGS} tabIndex={subOpen ? 0 : -1} className="d-psub-item" onClick={() => closeMenu(false)}>
                  <Icon name="settings" size={18} />
                  <span><L id="ts.language.title" /></span>
                </Link>
                <Link href={NOTIFICATION_SETTINGS} tabIndex={subOpen ? 0 : -1} className="d-psub-item" onClick={() => closeMenu(false)}>
                  <Icon name="bell" size={18} />
                  <span><L id="ts.notifications.title" /></span>
                </Link>
                <div className="d-psub-toggle">
                  <span className="d-psub-toggle-label"><L id="th.account_menu.dark_mode" /></span>
                  <Switch checked={isDark} onChange={toggleDark} tabIndex={subOpen ? 0 : -1} aria-label={t('th.account_menu.dark_mode')} />
                </div>
                <div className="d-psub-toggle">
                  <span className="d-psub-toggle-label"><L id="th.account_menu.glass" /></span>
                  <Switch checked={glass} onChange={setGlassPref} tabIndex={subOpen ? 0 : -1} aria-label={t('th.account_menu.glass')} />
                </div>
              </div>
            </div>
          </div>

          <button type="button" role="menuitem" className="d-pgrow-item" style={{ '--pm-i': 2 } as CSSProperties}
            data-teacher-walkthrough onClick={() => { closeMenu(false); void replayWalkthrough(); }}>
            <Icon name="play" size={20} />
            <span className="d-pgrow-grow"><L id="th.account_menu.walkthrough" /></span>
          </button>

          <a href={HELP} role="menuitem" className="d-pgrow-item" style={{ '--pm-i': 1 } as CSSProperties}
            data-teacher-support onClick={() => closeMenu(false)}>
            <Icon name="help" size={20} />
            <span className="d-pgrow-grow"><L id="th.nav.help" /></span>
          </a>

          <div className="d-pgrow-sep" />

          <button type="button" className="d-pgrow-base" onClick={() => closeMenu(true)} aria-label={t('ds.close')}>
            <Avatar id={id} name={name} imageUrl={imageUrl} tone={1} />
            <span className="d-profile-text">
              <span className="d-label"><bdi dir="auto">{name || <L id="th.profile.no_name" />}</bdi></span>
              {space && <span className="d-meta"><bdi dir="auto">{space}</bdi></span>}
            </span>
            <Icon name="close" size={18} className="d-pgrow-close-ic" />
          </button>
        </div>
      </div>
    </>}
  </div>;
}

/**
 * Desktop sidebar:
 * - EduLabs logo at top
 * - Main menu: Home, Groups, Students, Classwork, Courses
 * - Bottom section: teacher photo/name/space (extends into the collected profile & settings pop-up) + notification bell with unread count
 */
function DesktopSidebar({ pathname, glass }: { pathname: string; glass: boolean }) {
  const { t, number } = useLanguage();
  const unread = useUnread();
  const [profileOpen, setProfileOpen] = useState(false);
  const notificationsActive = pathname === NOTIFICATIONS;
  return <aside data-teacher-sidebar className="d-sidebar">
    <div className="d-sidebar-logo"><BrandLogo href={teacherHomeHref} /></div>
    <div className="d-sidebar-scroll"><TeacherNav /></div>
    <div data-teacher-footer className="d-sidebar-bottom">
      <div className="d-me" data-teacher-me data-profile-open={profileOpen ? 'true' : undefined}>
        <ProfileMenu pathname={pathname} glass={glass} onOpenChange={setProfileOpen} />
        <Link href={NOTIFICATIONS} data-nav="notifications" data-teacher-bell aria-current={notificationsActive ? 'page' : undefined}
          aria-label={unread === null ? t('settings.notifications') : t('notifications.bell', { count: number(unread) })} className="d-bell-btn d-focus">
          <Icon name="bell" size={20} />
          {unread !== null && unread > 0 && <span aria-hidden data-unread-count className="d-bcount">{unread > 99 ? '99+' : number(unread)}</span>}
        </Link>
      </div>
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
  const suppressClick = useRef(false);

  const byKey = Object.fromEntries(teacherNav.map(item => [item.key, item])) as Record<(typeof teacherNav)[number]['key'], (typeof teacherNav)[number]>;
  const homeItem = byKey.home;
  const homeActive = homeItem.match(pathname);

  const clearHold = useCallback(() => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
    startPoint.current = null;
  }, []);

  const closeMenu = useCallback((restoreFocus = false) => {
    setMenuOpen(false);
    if (restoreFocus) requestAnimationFrame(() => homeRef.current?.focus());
  }, []);

  // Close when navigating to another page.
  useEffect(() => { setMenuOpen(false); }, [pathname]);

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
    suppressClick.current = false;
    startPoint.current = { x: e.clientX, y: e.clientY };
    clearHold();
    holdTimer.current = window.setTimeout(() => {
      holdTimer.current = null;
      suppressClick.current = true;
      setMenuOpen(true);
    }, HOLD_MS);
  };

  const onHomePointerMove = (e: PointerEvent<HTMLAnchorElement>) => {
    if (!startPoint.current || holdTimer.current === null) return;
    if (Math.hypot(e.clientX - startPoint.current.x, e.clientY - startPoint.current.y) > MOVE_CANCEL_PX) {
      clearHold();
    }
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
            return <Link key="home" ref={homeRef} href={item.href}
              aria-current={homeActive ? 'page' : undefined}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={homeLabel}
              data-bottom-tab="home"
              className={['d-bottom-tab d-bottom-tab--me', menuOpen ? 'd-held' : ''].filter(Boolean).join(' ')}
              onPointerDown={onHomePointerDown}
              onPointerMove={onHomePointerMove}
              onPointerUp={clearHold}
              onPointerCancel={clearHold}
              onContextMenu={e => { e.preventDefault(); clearHold(); setMenuOpen(true); }}
              onClick={e => {
                if (suppressClick.current) {
                  e.preventDefault();
                  suppressClick.current = false;
                }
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
 * The teacher app frame:
 * - Desktop: 232 px sidebar on canvas beside a rounded 28 px content panel.
 * - Phone: 64 px logo header with soft bottom fade, and a 5-slot M3 Expressive bottom bar with center photo Home + hold-for-account menu.
 * Attendance hides the bottom tabs so its own sticky buttons stay the only thing at the bottom.
 */
export function TeacherFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  const noTabs = attendancePathPattern.test(pathname);
  const main = useRef<HTMLElement>(null);
  const prefs = useFramePrefs();
  notePageRender(pathname);
  usePageEntry(main, pathname);
  return <UnreadProvider><HelperProvider>
    <div data-lms-shell data-teacher-shell data-tabs={noTabs ? 'hidden' : undefined}
      data-glass={prefs.glass ? 'on' : undefined}
      data-bar-labels={prefs.iconsOnly ? 'icons' : undefined}
      className="d-shell">
      <PhoneHeader />
      <DesktopSidebar pathname={pathname} glass={prefs.glass} />
      <div className="d-main">
        <div className="d-panel">
          <main ref={main} data-enter="" className="d-main-inner"><TeacherSurface>{children}</TeacherSurface></main>
          <div className="hidden md:block"><Footer audience="teacher" /></div>
          <p data-teacher-phone-footer className="d-phone-footer"><FooterCredits /></p>
        </div>
      </div>
      {!noTabs && <BottomTabs pathname={pathname} iconsOnly={prefs.iconsOnly} />}
    </div>
  </HelperProvider></UnreadProvider>;
}
