'use client';
import { ChoiceGroup } from '@/frontend/components/design';
import { L, useLanguage } from '@/frontend/components/language-provider';
import {
  setGlassPref,
  setIconsOnlyPref,
  setSidebarStylePref,
  useFramePrefs,
  type SidebarStyle,
} from '@/frontend/features/teacher-frame/frame-prefs';
import { PhoneBarPreview, SidebarStylePreview, SurfaceEffectPreview } from './setting-previews';

/**
 * Personalization controls for the teacher frame (styled 1-to-1 with reference/settings-language/*.png):
 * - Desktop only: Sidebar style (Docked vs Floating rounded card)
 * - Desktop & Mobile: Surface effect (Solid vs Frosted glass, with responsive desktop/phone previews)
 * - Mobile only: Bottom bar (Icons and labels vs Icons only)
 */
export function FrameSettings() {
  const { t } = useLanguage();
  const prefs = useFramePrefs();

  return <div data-frame-settings data-tour="settings-look" className="d-stack-lg">
    <section aria-labelledby="frame-sidebar-h" className="d-card d-card--pad d-stack-sm d-desktop-only" data-desktop-settings>
      <h2 id="frame-sidebar-h" className="d-section"><L id="ts.frame.sidebar.label" /></h2>
      <ChoiceGroup
        label={t('ts.frame.sidebar.label')}
        columns={2}
        value={prefs.sidebarStyle}
        onChange={(next: SidebarStyle) => setSidebarStylePref(next)}
        options={[
          {
            value: 'docked',
            name: t('ts.frame.sidebar.docked'),
            label: <L id="ts.frame.sidebar.docked" />,
            preview: <SidebarStylePreview style="docked" glass={prefs.glass} />,
          },
          {
            value: 'floating',
            name: t('ts.frame.sidebar.floating'),
            label: <L id="ts.frame.sidebar.floating" />,
            preview: <SidebarStylePreview style="floating" glass={prefs.glass} />,
          },
        ]}
      />
      <p className="d-meta"><L id={prefs.sidebarStyle === 'floating' ? 'ts.frame.sidebar.floating_desc' : 'ts.frame.sidebar.docked_desc'} /></p>
    </section>

    <section aria-labelledby="frame-bar-h" className="d-card d-card--pad d-stack-sm d-mobile-only" data-mobile-settings>
      <h2 id="frame-bar-h" className="d-section"><L id="ts.frame.bar.label" /></h2>
      <ChoiceGroup
        label={t('ts.frame.bar.label')}
        columns={2}
        value={prefs.iconsOnly ? 'icons' : 'labels'}
        onChange={next => setIconsOnlyPref(next === 'icons')}
        options={[
          {
            value: 'labels',
            name: t('ts.frame.bar.labels'),
            label: <L id="ts.frame.bar.labels" />,
            preview: <PhoneBarPreview iconsOnly={false} />,
          },
          {
            value: 'icons',
            name: t('ts.frame.bar.icons'),
            label: <L id="ts.frame.bar.icons" />,
            preview: <PhoneBarPreview iconsOnly={true} />,
          },
        ]}
      />
      <p className="d-meta"><L id={prefs.iconsOnly ? 'ts.frame.bar.icons_desc' : 'ts.frame.bar.labels_desc'} /></p>
    </section>

    <section aria-labelledby="frame-surface-h" className="d-card d-card--pad d-stack-sm" data-surface-settings>
      <h2 id="frame-surface-h" className="d-section"><L id="ts.frame.glass.title" /></h2>
      <ChoiceGroup
        label={t('ts.frame.glass.title')}
        columns={2}
        value={prefs.glass ? 'glass' : 'solid'}
        onChange={next => setGlassPref(next === 'glass')}
        options={[
          {
            value: 'solid',
            name: t('ts.frame.glass.solid'),
            label: <L id="ts.frame.glass.solid" />,
            preview: <SurfaceEffectPreview glass={false} sidebarStyle={prefs.sidebarStyle} />,
          },
          {
            value: 'glass',
            name: t('ts.frame.glass.label'),
            label: <L id="ts.frame.glass.label" />,
            preview: <SurfaceEffectPreview glass={true} sidebarStyle={prefs.sidebarStyle} />,
          },
        ]}
      />
      <p className="d-meta"><L id="ts.frame.glass.help" /></p>
    </section>
  </div>;
}
