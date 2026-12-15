'use client';
import { TeacherSurface } from '@/frontend/components/design/surface';
import * as Menu from '@radix-ui/react-dropdown-menu';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { BrandLogo } from '@/frontend/components/brand-logo';
import { Avatar, Icon, type IconName } from '@/frontend/components/design';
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
import { useFramePrefs } from './frame-prefs';
import { UnreadProvider, useUnread } from './unread';

const SETTINGS = '/teacher/settings';
const ACCOUNT = '/teacher/settings/account';
const HELP = '/support';
const NOTIFICATIONS = '/notifications';
const HOLD_MS = 420;
const MOVE_CANCEL_PX = 10;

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

/** Teacher photo, name and space in the desktop sidebar; opens the account menu. */
function ProfileMenu() {
  const { t } = useLanguage();
  const { id, name, space, email, imageUrl } = useTeacherIdentity();
  const signOut = useSignOut();
  const replayWalkthrough = useReplayWalkthrough();
  return <Menu.Root>
    <Menu.Trigger data-teacher-profile aria-label={t('th.profile.menu')} className="d-profile">
      <Avatar id={id} name={name} imageUrl={imageUrl} tone={1} />
      <span className="d-profile-text">
        <span className="d-label" data-profile-name><bdi dir="auto">{name || <L id="th.profile.no_name" />}</bdi></span>
        {space && <span className="d-meta" data-profile-space><bdi dir="auto">{space}</bdi></span>}
      </span>
    </Menu.Trigger>
    <Menu.Portal><Menu.Content side="top" align="start" sideOffset={8} collisionPadding={12} data-profile-menu className="d-menu">
      {email && <p className="d-menu-meta" data-profile-email><bdi dir="ltr">{email}</bdi></p>}
      <Menu.Item asChild className="d-menu-item"><Link href={ACCOUNT} data-teacher-account-link><Icon name="students" size={20} /><L id="ts.account.title" /></Link></Menu.Item>
      <Menu.Item className="d-menu-item" data-teacher-walkthrough onSelect={() => { void replayWalkthrough(); }}><Icon name="play" size={20} /><L id="th.account_menu.walkthrough" /></Menu.Item>
      <Menu.Item asChild className="d-menu-item"><Link href={SETTINGS} data-teacher-settings-link><Icon name="settings" size={20} /><L id="th.nav.settings" /></Link></Menu.Item>
      <Menu.Item asChild className="d-menu-item"><a href={HELP} data-teacher-support><Icon name="help" size={20} /><L id="th.nav.help" /></a></Menu.Item>
      <Menu.Separator className="d-menu-sep" />
      <Menu.Item className="d-menu-item d-menu-item--danger" data-teacher-signout onSelect={signOut}><Icon name="logout" size={20} /><L id="navigation.sign_out" /></Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}

/**
 * Desktop sidebar (reference PNGs & edulabs.css):
 * - EduLabs logo at top
 * - Main menu: Home, Groups, Students, Classwork, Courses
 * - Bottom section: Settings, then teacher photo/name/space with the notification bell & unread count (no separate Notifications row)
 */
function DesktopSidebar({ pathname }: { pathname: string }) {
  const { t, number } = useLanguage();
  const unread = useUnread();
  const notificationsActive = pathname === NOTIFICATIONS;
  return <aside data-teacher-sidebar className="d-sidebar">
    <div className="d-sidebar-logo"><BrandLogo href={teacherHomeHref} /></div>
    <TeacherNav />
    <div className="d-sidebar-spacer" />
    <div data-teacher-footer className="d-sidebar-bottom">
      <Link href={SETTINGS} data-nav="settings" aria-current={teacherSettingsActive(pathname) ? 'page' : undefined} className="d-nav">
        <Icon name="settings" size={24} />
        <span><L id="th.nav.settings" /></span>
      </Link>
      <div className="d-me" data-teacher-me>
        <ProfileMenu />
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
      <DesktopSidebar pathname={pathname} />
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
