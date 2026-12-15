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
 * Personalization controls for the teacher frame with live visual preview examples:
 * - Desktop only: Sidebar style (Docked vs Floating rounded card)
 * - Desktop & Mobile: Surface effect (Solid vs Frosted glass, with responsive desktop/phone previews)
 * - Mobile only: Bottom bar (Icons and labels vs Icons only)
 */
export function FrameSettings() {
  const { t } = useLanguage();
  const prefs = useFramePrefs();

  return <section aria-labelledby="frame-prefs-title" data-frame-settings data-tour="settings-look" className="d-card d-card--pad d-stack-lg">
    <div className="d-stack-xs">
      <h2 id="frame-prefs-title" className="d-section"><L id="ts.frame.title" /></h2>
      <p className="d-meta"><L id="ts.frame.help" /></p>
    </div>

    <div className="d-stack-sm d-desktop-only" data-desktop-settings>
      <h3 className="d-label"><L id="ts.frame.sidebar.label" /></h3>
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
            description: <L id="ts.frame.sidebar.docked_desc" />,
            preview: <SidebarStylePreview style="docked" glass={prefs.glass} />,
          },
          {
            value: 'floating',
            name: t('ts.frame.sidebar.floating'),
            label: <L id="ts.frame.sidebar.floating" />,
            description: <L id="ts.frame.sidebar.floating_desc" />,
            preview: <SidebarStylePreview style="floating" glass={prefs.glass} />,
          },
        ]}
      />
    </div>

    <div className="d-stack-sm" data-surface-settings>
      <h3 className="d-label"><L id="ts.frame.glass.title" /></h3>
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
            description: <L id="ts.frame.glass.solid_desc" />,
            preview: <SurfaceEffectPreview glass={false} sidebarStyle={prefs.sidebarStyle} />,
          },
          {
            value: 'glass',
            name: t('ts.frame.glass.label'),
            label: <L id="ts.frame.glass.label" />,
            description: <L id="ts.frame.glass.help" />,
            preview: <SurfaceEffectPreview glass={true} sidebarStyle={prefs.sidebarStyle} />,
          },
        ]}
      />
    </div>

    <div className="d-stack-sm d-mobile-only" data-mobile-settings>
      <h3 className="d-label"><L id="ts.frame.bar.label" /></h3>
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
            description: <L id="ts.frame.bar.labels_desc" />,
            preview: <PhoneBarPreview iconsOnly={false} />,
          },
          {
            value: 'icons',
            name: t('ts.frame.bar.icons'),
            label: <L id="ts.frame.bar.icons" />,
            description: <L id="ts.frame.bar.icons_desc" />,
            preview: <PhoneBarPreview iconsOnly={true} />,
          },
        ]}
      />
    </div>
  </section>;
}
