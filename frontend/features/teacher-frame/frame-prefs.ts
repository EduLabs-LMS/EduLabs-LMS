'use client';
import { useEffect, useState } from 'react';

export const GLASS_PREF_KEY = 'edulabs_glass';
export const SIDEBAR_STYLE_PREF_KEY = 'edulabs_sidebar_style';
export const ICONS_ONLY_PREF_KEY = 'edulabs_bar_icons_only';
const EVENT = 'edulabs:frame-prefs';

export type SidebarStyle = 'docked' | 'floating';

export type FramePrefs = {
  /** Frosted glass blur and translucency across bars, menus, and pop-ups (off by default = solid). */
  glass: boolean;
  /** Desktop sidebar layout: docked into the outer frame (default) or a separate floating rounded card. */
  sidebarStyle: SidebarStyle;
  /** Phone-only bottom bar style: icons only vs icons with labels (default off = icons with labels). */
  iconsOnly: boolean;
};

const overrides: Partial<FramePrefs> = {};

function readBool(key: string, queryName: string, field: 'glass' | 'iconsOnly'): boolean {
  const ov = overrides[field];
  if (typeof ov === 'boolean') return ov;
  if (typeof window === 'undefined') return false;
  try {
    const q = new URLSearchParams(window.location.search).get(queryName);
    if (q === '1' || q === 'on' || q === 'true') return true;
    if (q === '0' || q === 'off' || q === 'false') return false;
  } catch { /* ignore malformed URL */ }
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function readSidebarStyle(): SidebarStyle {
  if (overrides.sidebarStyle === 'docked' || overrides.sidebarStyle === 'floating') return overrides.sidebarStyle;
  if (typeof window === 'undefined') return 'docked';
  try {
    const q = new URLSearchParams(window.location.search).get('sidebar');
    if (q === 'floating' || q === 'docked') return q;
  } catch { /* ignore malformed URL */ }
  try {
    const stored = window.localStorage.getItem(SIDEBAR_STYLE_PREF_KEY);
    if (stored === 'floating' || stored === 'docked') return stored;
  } catch { /* ignore */ }
  return 'docked';
}

export function readFramePrefs(): FramePrefs {
  return {
    glass: readBool(GLASS_PREF_KEY, 'glass', 'glass'),
    sidebarStyle: readSidebarStyle(),
    iconsOnly: readBool(ICONS_ONLY_PREF_KEY, 'ionly', 'iconsOnly'),
  };
}

export function setGlassPref(on: boolean) {
  overrides.glass = on;
  try { window.localStorage.setItem(GLASS_PREF_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

export function setSidebarStylePref(style: SidebarStyle) {
  overrides.sidebarStyle = style;
  try { window.localStorage.setItem(SIDEBAR_STYLE_PREF_KEY, style); } catch { /* ignore */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

export function setIconsOnlyPref(on: boolean) {
  overrides.iconsOnly = on;
  try { window.localStorage.setItem(ICONS_ONLY_PREF_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

export function useFramePrefs(): FramePrefs {
  const [prefs, setPrefs] = useState<FramePrefs>({ glass: false, sidebarStyle: 'docked', iconsOnly: false });
  useEffect(() => {
    const sync = () => setPrefs(readFramePrefs());
    sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return prefs;
}
