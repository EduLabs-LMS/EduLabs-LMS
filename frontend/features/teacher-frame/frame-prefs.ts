'use client';
import { useEffect, useState } from 'react';

export const GLASS_PREF_KEY = 'edulabs_glass';
export const ICONS_ONLY_PREF_KEY = 'edulabs_bar_icons_only';
const EVENT = 'edulabs:frame-prefs';

export type FramePrefs = {
  /** See-through bars and menus (off by default = solid). */
  glass: boolean;
  /** Phone-only bottom bar style: icons only vs icons with labels (default off = icons with labels). */
  iconsOnly: boolean;
};

const overrides: Partial<FramePrefs> = {};

function readBool(key: string, queryName: string, field: keyof FramePrefs): boolean {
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

export function readFramePrefs(): FramePrefs {
  return {
    glass: readBool(GLASS_PREF_KEY, 'glass', 'glass'),
    iconsOnly: readBool(ICONS_ONLY_PREF_KEY, 'ionly', 'iconsOnly'),
  };
}

export function setGlassPref(on: boolean) {
  overrides.glass = on;
  try { window.localStorage.setItem(GLASS_PREF_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

export function setIconsOnlyPref(on: boolean) {
  overrides.iconsOnly = on;
  try { window.localStorage.setItem(ICONS_ONLY_PREF_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

export function useFramePrefs(): FramePrefs {
  const [prefs, setPrefs] = useState<FramePrefs>({ glass: false, iconsOnly: false });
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
