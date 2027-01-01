'use client';
import type { AppearanceMode } from '@/shared/appearance';
import type { SidebarStyle } from '@/frontend/features/teacher-frame/frame-prefs';

/**
 * Pure miniature UI preview thumbnails for customization settings.
 * All previews mirror automatically in Arabic RTL via logical CSS properties,
 * adapt to the active theme where appropriate, and require zero external images.
 */
function MiniWindow({ tone }: { tone: 'light' | 'dark' }) {
  return <span className={`d-prev-win d-prev-win--${tone}`}>
    <span className="d-prev-side">
      <span className="d-prev-logo" />
      <span className="d-prev-pill d-prev-pill--on" />
      <span className="d-prev-pill" />
      <span className="d-prev-pill" />
      <span className="d-prev-me" />
    </span>
    <span className="d-prev-canvas">
      <span className="d-prev-hero">
        <span className="d-prev-hero-lines">
          <span className="d-prev-line d-prev-line--w60" />
          <span className="d-prev-line d-prev-line--w40" />
        </span>
        <span className="d-prev-cta" />
      </span>
      <span className="d-prev-rows">
        <span className="d-prev-row"><span className="d-prev-dot" /><span className="d-prev-line d-prev-line--w65" /></span>
        <span className="d-prev-row"><span className="d-prev-dot d-prev-dot--alt" /><span className="d-prev-line d-prev-line--w50" /></span>
      </span>
    </span>
  </span>;
}

export function AppearancePreview({ mode }: { mode: AppearanceMode }) {
  if (mode === 'system') {
    return <span className="d-prev d-prev--split">
      <span className="d-prev-half d-prev-half--start"><MiniWindow tone="light" /></span>
      <span className="d-prev-half d-prev-half--end"><MiniWindow tone="dark" /></span>
      <span className="d-prev-split-line" />
    </span>;
  }
  return <span className="d-prev"><MiniWindow tone={mode} /></span>;
}

export function SidebarStylePreview({ style, glass }: { style: SidebarStyle; glass: boolean }) {
  return <span className={['d-prev d-prev--frame', style === 'floating' ? 'd-prev--floating' : 'd-prev--docked', glass ? 'd-prev--glass' : ''].filter(Boolean).join(' ')}>
    <span className="d-prev-win d-prev-win--theme">
      <span className="d-prev-side">
        <span className="d-prev-logo" />
        <span className="d-prev-pill d-prev-pill--on" />
        <span className="d-prev-pill" />
        <span className="d-prev-pill" />
        <span className="d-prev-me" />
      </span>
      <span className="d-prev-canvas">
        <span className="d-prev-hero">
          <span className="d-prev-hero-lines">
            <span className="d-prev-line d-prev-line--w60" />
            <span className="d-prev-line d-prev-line--w40" />
          </span>
          <span className="d-prev-cta" />
        </span>
        <span className="d-prev-rows">
          <span className="d-prev-row"><span className="d-prev-dot" /><span className="d-prev-line d-prev-line--w65" /></span>
          <span className="d-prev-row"><span className="d-prev-dot d-prev-dot--alt" /><span className="d-prev-line d-prev-line--w50" /></span>
        </span>
      </span>
    </span>
  </span>;
}

export function SurfaceEffectPreview({ glass, sidebarStyle }: { glass: boolean; sidebarStyle: SidebarStyle }) {
  return <>
    {/* Desktop preview: sidebar + upward profile pop-up over solid vs frosted ambient canvas */}
    <span className={['d-prev d-prev--surface d-desktop-only', glass ? 'd-prev--glass' : 'd-prev--solid', sidebarStyle === 'floating' ? 'd-prev--floating' : 'd-prev--docked'].join(' ')}>
      <span className="d-prev-win d-prev-win--theme">
        <span className="d-prev-side">
          <span className="d-prev-logo" />
          <span className="d-prev-pill d-prev-pill--on" />
          <span className="d-prev-popup">
            <span className="d-prev-line d-prev-line--w65" />
            <span className="d-prev-line d-prev-line--w50" />
            <span className="d-prev-me-inline" />
          </span>
        </span>
        <span className="d-prev-canvas">
          <span className="d-prev-hero">
            <span className="d-prev-hero-lines">
              <span className="d-prev-line d-prev-line--w60" />
              <span className="d-prev-line d-prev-line--w40" />
            </span>
            <span className="d-prev-cta" />
          </span>
          <span className="d-prev-rows">
            <span className="d-prev-row"><span className="d-prev-dot" /><span className="d-prev-line d-prev-line--w65" /></span>
            <span className="d-prev-row"><span className="d-prev-dot d-prev-dot--alt" /><span className="d-prev-line d-prev-line--w50" /></span>
          </span>
        </span>
      </span>
    </span>
    {/* Mobile preview: phone header & bottom bar over scrolling lime/teal content */}
    <span className={['d-prev d-prev--phone-glass d-mobile-only', glass ? 'd-prev--glass' : 'd-prev--solid'].join(' ')}>
      <span className="d-prev-phone">
        <span className="d-prev-phone-top"><span className="d-prev-logo" /></span>
        <span className="d-prev-phone-body">
          <span className="d-prev-hero" />
          <span className="d-prev-row"><span className="d-prev-dot" /><span className="d-prev-line d-prev-line--w65" /></span>
          <span className="d-prev-row"><span className="d-prev-dot d-prev-dot--alt" /><span className="d-prev-line d-prev-line--w50" /></span>
        </span>
        <span className="d-prev-phone-bar">
          <span className="d-prev-pbar-ic" />
          <span className="d-prev-pbar-ic d-prev-pbar-ic--on" />
          <span className="d-prev-pbar-av" />
          <span className="d-prev-pbar-ic" />
          <span className="d-prev-pbar-ic" />
        </span>
      </span>
    </span>
  </>;
}

export function PhoneBarPreview({ iconsOnly }: { iconsOnly: boolean }) {
  return <span className={['d-prev d-prev--bar', iconsOnly ? 'd-prev--ionly' : 'd-prev--labels'].join(' ')}>
    <span className="d-prev-bar-stage">
      <span className="d-prev-bar-content">
        <span className="d-prev-row"><span className="d-prev-dot" /><span className="d-prev-line d-prev-line--w65" /></span>
      </span>
      <span className="d-prev-bar-dock">
        <span className="d-prev-bslot">
          <span className="d-prev-bic" />
          {!iconsOnly && <span className="d-prev-blbl" />}
        </span>
        <span className="d-prev-bslot d-prev-bslot--on">
          <span className="d-prev-bic" />
          {!iconsOnly && <span className="d-prev-blbl" />}
        </span>
        <span className="d-prev-bslot d-prev-bslot--me">
          <span className="d-prev-bav"><span className="d-prev-bdot" /></span>
        </span>
        <span className="d-prev-bslot">
          <span className="d-prev-bic" />
          {!iconsOnly && <span className="d-prev-blbl" />}
        </span>
        <span className="d-prev-bslot">
          <span className="d-prev-bic" />
          {!iconsOnly && <span className="d-prev-blbl" />}
        </span>
      </span>
    </span>
  </span>;
}
