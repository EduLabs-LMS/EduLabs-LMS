'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Globe } from 'lucide-react';
import { Icon, type IconName } from '@/frontend/components/design';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { HelpButton } from '@/frontend/features/teacher-helper/help-button';
import { coursePagePattern, lessonEditorPattern } from '@/shared/teacher-course-page';
import { settingsSectionFor, teacherSettingsRoot, teacherSettingsSections, type TeacherSettingsSection } from '@/shared/teacher-settings';

const sectionIcons: Record<TeacherSettingsSection['key'], IconName | 'globe'> = { account: 'students', language: 'globe', notifications: 'bell' };

/**
 * Settings inside the main teacher frame (matches reference/settings/*.png):
 * - Desktop: page title, then two-column layout with a 200 px vertical pill rail on the start side and boxless content column beside it.
 * - Phone: a back arrow and the title; the root is a grouped M3E list of sections, each section its own page.
 * Course and lesson editor routes keep their address under Settings but render without this sub-navigation.
 */
export function TeacherSettingsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  const { t } = useLanguage();
  if (coursePagePattern.test(pathname)) return <>{children}</>;
  if (lessonEditorPattern.test(pathname)) return <>{children}</>;
  const section = settingsSectionFor(pathname);
  return <div data-teacher-settings className="d-settings">
    <header className="d-settings-head d-settings-head--wide"><h1 className="d-title"><L id="ts.title" /></h1><HelpButton placement="page" /></header>
    <header className="d-settings-head d-settings-head--phone">
      <Link href={section ? teacherSettingsRoot : '/home'} data-settings-phone-back aria-label={section ? t('ts.back_to_settings') : t('ts.back')} className="d-btn d-btn--icon d-btn--tertiary d-focus"><Icon name="back" /></Link>
      <h1 className="d-title">{section ? <L id={`ts.${section.key}.title`} /> : <L id="ts.title" />}</h1>
    </header>
    <div className="d-settings-layout">
      <nav aria-label={t('ts.nav.label')} data-settings-sidebar data-tour="settings-sections" className="d-settings-rail">
        {teacherSettingsSections.map(s => {
          const icon = sectionIcons[s.key];
          const active = section?.key === s.key;
          return <Link key={s.key} href={s.href} data-settings-section={s.key} aria-current={active ? 'page' : undefined} className="d-settings-nav d-focus">
            {icon === 'globe' ? <Globe aria-hidden className="d-icon h-5 w-5" /> : <Icon name={icon} size={20} />}
            <span><L id={`ts.${s.key}.title`} /></span>
          </Link>;
        })}
      </nav>
      <div className="d-settings-body d-stack-lg">{children}</div>
    </div>
  </div>;
}

/** Phone: the list of sections. On a desktop width the first section is shown instead (see SettingsIndex). */
export function SettingsList() {
  return <ul data-settings-list className="d-list md:hidden" data-tour="settings-sections">
    {teacherSettingsSections.map(s => {
      const icon = sectionIcons[s.key];
      return <li key={s.key} className="d-row"><Link href={s.href} data-settings-section={s.key} className="d-row-link d-focus">
        <span aria-hidden className="d-badge d-badge--info">{icon === 'globe' ? <Globe className="h-5 w-5" /> : <Icon name={icon} />}</span>
        <span className="d-row-body"><span className="d-label"><L id={`ts.${s.key}.title`} /></span><span className="d-meta"><L id={`ts.${s.key}.hint`} /></span></span>
        <Icon name="chevron" className="d-chevron" />
      </Link></li>;
    })}
  </ul>;
}
