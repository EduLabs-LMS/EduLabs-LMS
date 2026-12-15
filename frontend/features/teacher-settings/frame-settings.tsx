'use client';
import { ChoiceGroup, SegmentedControl, Switch } from '@/frontend/components/design';
import { L, useLanguage } from '@/frontend/components/language-provider';
import {
  setGlassPref,
  setIconsOnlyPref,
  setSidebarStylePref,
  useFramePrefs,
  type SidebarStyle,
} from '@/frontend/features/teacher-frame/frame-prefs';

/**
 * Personalization controls for the teacher frame:
 * - Frosted glass (transparency & blur, independent of sidebar geometry)
 * - Sidebar style (Docked into the outer frame vs Floating rounded card)
 * - Phone bottom bar labels (Icons & labels vs Icons only)
 */
export function FrameSettings() {
  const { t } = useLanguage();
  const prefs = useFramePrefs();

  return <section aria-labelledby="frame-prefs-title" data-frame-settings className="d-card d-card--pad d-stack-lg">
    <div className="d-stack-xs">
      <h2 id="frame-prefs-title" className="d-section"><L id="ts.frame.title" /></h2>
      <p className="d-meta"><L id="ts.frame.help" /></p>
    </div>

    <div className="d-stack-sm">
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
          },
          {
            value: 'floating',
            name: t('ts.frame.sidebar.floating'),
            label: <L id="ts.frame.sidebar.floating" />,
            description: <L id="ts.frame.sidebar.floating_desc" />,
          },
        ]}
      />
    </div>

    <div className="d-stack-xs">
      <Switch
        checked={prefs.glass}
        onChange={setGlassPref}
        label={<L id="ts.frame.glass.label" />}
      />
      <p className="d-meta"><L id="ts.frame.glass.help" /></p>
    </div>

    <div className="d-stack-sm">
      <h3 className="d-label"><L id="ts.frame.bar.label" /></h3>
      <div>
        <SegmentedControl
          label={t('ts.frame.bar.label')}
          value={prefs.iconsOnly ? 'icons' : 'labels'}
          onChange={v => setIconsOnlyPref(v === 'icons')}
          options={[
            { value: 'labels', label: <L id="ts.frame.bar.labels" /> },
            { value: 'icons', label: <L id="ts.frame.bar.icons" /> },
          ]}
        />
      </div>
    </div>
  </section>;
}
