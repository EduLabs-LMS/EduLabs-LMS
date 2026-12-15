'use client';
import { useEffect, useState } from 'react';
import { ChoiceGroup, SegmentedControl } from '@/frontend/components/design/controls';
import { useTeacherSurface } from '@/frontend/components/design/surface';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { languages } from '@/shared/language';

export function LanguageSettings() {
  const { language, setLanguage, storageError, t } = useLanguage();
  const [mounted, setMounted] = useState(false);
  const teacher = useTeacherSurface();
  useEffect(() => setMounted(true), []);

  if (teacher) {
    return <section aria-labelledby="language-title" data-tour="settings-language" className="d-card d-card--pad d-stack-sm">
      <h2 id="language-title" className="d-section"><L id="language.title" /></h2>
      <div className="d-lang-seg">
        <SegmentedControl
          label={t('language.mode')}
          value={mounted ? language : 'en'}
          onChange={setLanguage}
          options={languages.map(value => ({
            value,
            label: <span lang={value} dir={value === 'ar' ? 'rtl' : 'ltr'}>{value === 'ar' ? 'العربية' : 'English'}</span>,
          }))}
        />
      </div>
      <p id="language-scope" className="d-meta"><L id="language.scope" /></p>
      <p role="status" className="sr-only"><L id={mounted ? 'language.active' : 'language.loading'} /></p>
      {storageError && <p role="alert" className="d-field-error"><L id="language.blocked" /></p>}
    </section>;
  }

  return <section aria-labelledby="language-title" data-tour="settings-language" className="rounded-3xl border-2 border-black bg-card p-5 shadow-hard-sm sm:p-6">
    <h2 id="language-title" className="font-display text-2xl"><L id="language.title" /></h2>
    <p className="mt-3 text-sm text-muted-foreground"><L id="language.description" /></p>
    <div className="mt-5"><ChoiceGroup label={t('language.mode')} describedBy="language-scope" disabled={!mounted} columns={2} value={mounted ? language : null} onChange={setLanguage} options={languages.map(value => ({ value, name: value === 'ar' ? 'العربية' : 'English', lang: value, dir: value === 'ar' ? 'rtl' as const : 'ltr' as const, label: value === 'ar' ? 'العربية' : 'English', description: <L id={value === 'ar' ? 'language.arabicDescription' : 'language.englishDescription'} /> }))} /></div>
    <p id="language-scope" className="mt-4 text-sm text-muted-foreground"><L id="language.scope" /></p>
    <p role="status" className="sr-only"><L id={mounted ? 'language.active' : 'language.loading'} /></p>
    {storageError && <p role="alert" className="mt-3 text-sm text-amber-800"><L id="language.blocked" /></p>}
  </section>;
}
