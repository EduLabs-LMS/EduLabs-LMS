'use client';
import { useLanguage } from '@/frontend/components/language-provider';
import { usePhone } from '@/frontend/components/design/use-phone';
import { useHelper } from './helper';

/**
 * The quiet outlined "?". On a desktop it sits at the top right of the title row (PageHeader, the attendance toolbar, the Settings title); on a
 * phone in the header bar beside the bell (TeacherFrame). Only one is rendered at a time, so `data-tour="help"` exists once, and only on a page
 * whose tour has something to show.
 */
export function HelpButton({ placement }: { placement: 'page' | 'phone' }) {
  const { t } = useLanguage();
  const helper = useHelper();
  const phone = usePhone();
  if (!helper?.tour || !helper.available || (placement === 'phone') !== phone) return null;
  const tour = helper.tour;
  return <button type="button" data-tour="help" data-help-button={placement} aria-label={t('helper.button')} title={t('helper.button')}
    onClick={e => helper.start(tour, e.currentTarget)} className="d-btn d-btn--icon d-help d-focus"><span aria-hidden>?</span></button>;
}
export const useHelpShown = (placement: 'page' | 'phone') => { const helper = useHelper(); const phone = usePhone(); return Boolean(helper?.tour && helper.available) && (placement === 'phone') === phone; };
