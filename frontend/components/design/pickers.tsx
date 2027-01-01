'use client';
import * as Popover from '@radix-ui/react-popover';
import { useId, useMemo, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useLanguage } from '@/frontend/components/language-provider';
import { cn } from '@/shared/utils';
import { SegmentedControl } from './controls';
import { Icon } from './icon';

const pad2 = (n: number) => String(n).padStart(2, '0');
const parseIsoDate = (v: string): { y: number; m: number; d: number } | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) };
};
const parseIsoMonth = (v: string): { y: number; m: number } | null => {
  const m = /^(\d{4})-(\d{2})$/.exec(v.trim());
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]) - 1 };
};
const parseTime = (v: string): { h: number; min: number } | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return { h, min };
};

/**
 * Custom in-app M3 Expressive DatePicker (YYYY-MM-DD).
 * Never uses the browser's native date pop-out; adapts to English/Arabic, light/dark, and Android 17 blur.
 */
export function DatePicker({
  value, onChange, placeholder, disabled = false, allowClear = false, className, id, ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'value' | 'disabled' | 'children'> & {
  value: string;
  onChange: (next: string) => void;
  placeholder?: ReactNode;
  disabled?: boolean;
  allowClear?: boolean;
}) {
  const { language, number } = useLanguage();
  const locale = language === 'ar' ? 'ar-EG' : 'en-GB';
  const today = useMemo(() => {
    const d = new Date();
    return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() };
  }, []);
  const selected = parseIsoDate(value);
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<{ y: number; m: number }>(() => (
    selected ? { y: selected.y, m: selected.m } : { y: today.y, m: today.m }
  ));
  const popId = useId();

  const weekdayLabels = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { weekday: 'narrow' });
    // Start week on Saturday (common in Egypt/Cairo)
    return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(Date.UTC(2024, 0, 6 + i))));
  }, [locale]);

  const monthTitle = useMemo(() => (
    new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(new Date(cursor.y, cursor.m, 1))
  ), [cursor.m, cursor.y, locale]);

  const display = useMemo(() => {
    if (!selected) return null;
    return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' })
      .format(new Date(selected.y, selected.m, selected.d));
  }, [locale, selected]);

  const cells = useMemo(() => {
    const first = new Date(cursor.y, cursor.m, 1);
    const startOffset = (first.getDay() + 1) % 7; // Saturday = 0
    const daysInMonth = new Date(cursor.y, cursor.m + 1, 0).getDate();
    const prevDays = new Date(cursor.y, cursor.m, 0).getDate();
    const list: { y: number; m: number; d: number; outside: boolean }[] = [];
    for (let i = startOffset - 1; i >= 0; i--) {
      const prev = new Date(cursor.y, cursor.m - 1, prevDays - i);
      list.push({ y: prev.getFullYear(), m: prev.getMonth(), d: prev.getDate(), outside: true });
    }
    for (let d = 1; d <= daysInMonth; d++) list.push({ y: cursor.y, m: cursor.m, d, outside: false });
    while (list.length % 7 !== 0) {
      const next = new Date(cursor.y, cursor.m + 1, list.length - startOffset - daysInMonth + 1);
      list.push({ y: next.getFullYear(), m: next.getMonth(), d: next.getDate(), outside: true });
    }
    return list;
  }, [cursor.m, cursor.y]);

  const stepMonth = (delta: number) => {
    const next = new Date(cursor.y, cursor.m + delta, 1);
    setCursor({ y: next.getFullYear(), m: next.getMonth() });
  };
  const pick = (c: { y: number; m: number; d: number }) => {
    onChange(`${c.y}-${pad2(c.m + 1)}-${pad2(c.d)}`);
    setOpen(false);
  };

  return <Popover.Root open={open} onOpenChange={next => {
    if (disabled) return;
    if (next) setCursor(selected ? { y: selected.y, m: selected.m } : { y: today.y, m: today.m });
    setOpen(next);
  }}>
    <Popover.Trigger asChild>
      <button type="button" id={id} aria-haspopup="dialog" aria-expanded={open} aria-controls={popId}
        aria-disabled={disabled || undefined} data-value={value} className={cn('d-picker-trigger', className)} {...rest}>
        <span className={cn('d-picker-val', !display && 'd-picker-ph')}>{display ?? placeholder ?? (language === 'ar' ? 'اختر تاريخًا' : 'Pick a date')}</span>
        <Icon name="calendar" size={18} />
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content id={popId} role="dialog" aria-label={monthTitle} align="start" sideOffset={-1} collisionPadding={12} className="d-picker-pop">
        <div className="d-picker-head">
          <button type="button" className="d-picker-nav" aria-label={language === 'ar' ? 'الشهر السابق' : 'Previous month'} onClick={() => stepMonth(-1)}>
            <Icon name="back" size={18} />
          </button>
          <span className="d-picker-title">{monthTitle}</span>
          <button type="button" className="d-picker-nav" aria-label={language === 'ar' ? 'الشهر التالي' : 'Next month'} onClick={() => stepMonth(1)}>
            <Icon name="chevron" size={18} />
          </button>
        </div>
        <div className="d-picker-weekdays" aria-hidden="true">
          {weekdayLabels.map((w, i) => <span key={i}>{w}</span>)}
        </div>
        <div className="d-picker-days" role="grid">
          {cells.map(c => {
            const iso = `${c.y}-${pad2(c.m + 1)}-${pad2(c.d)}`;
            const isSel = selected !== null && selected.y === c.y && selected.m === c.m && selected.d === c.d;
            const isToday = today.y === c.y && today.m === c.m && today.d === c.d;
            return <button key={iso} type="button" className="d-picker-day"
              aria-pressed={isSel} data-outside={c.outside ? 'true' : undefined} data-today={isToday ? 'true' : undefined}
              onClick={() => pick(c)}>
              {number(c.d)}
            </button>;
          })}
        </div>
        <div className="d-picker-foot">
          <button type="button" className="d-btn d-btn--tertiary" onClick={() => pick(today)}>
            {language === 'ar' ? 'اليوم' : 'Today'}
          </button>
          {allowClear && value && <button type="button" className="d-btn d-btn--tertiary" onClick={() => { onChange(''); setOpen(false); }}>
            {language === 'ar' ? 'مسح' : 'Clear'}
          </button>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/**
 * Custom in-app M3 Expressive TimePicker (canonical 24h HH:MM string, 12h UI with AM/PM connected segment).
 * Never uses the browser's native time pop-out.
 */
export function TimePicker({
  value, onChange, placeholder, disabled = false, className, id, ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'value' | 'disabled' | 'children'> & {
  value: string;
  onChange: (next: string) => void;
  placeholder?: ReactNode;
  disabled?: boolean;
}) {
  const { language, number } = useLanguage();
  const parsed = parseTime(value) ?? { h: 16, min: 0 };
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState<'am' | 'pm'>(parsed.h >= 12 ? 'pm' : 'am');
  const [hour12, setHour12] = useState<number>(() => (parsed.h % 12 === 0 ? 12 : parsed.h % 12));
  const [minute, setMinute] = useState<number>(parsed.min);
  const popId = useId();

  const commit = (h12: number, min: number, per: 'am' | 'pm', close = false) => {
    const h24 = (h12 % 12) + (per === 'pm' ? 12 : 0);
    onChange(`${pad2(h24)}:${pad2(min)}`);
    if (close) setOpen(false);
  };

  const display = useMemo(() => {
    const t = parseTime(value);
    if (!t) return null;
    const h = t.h % 12 === 0 ? 12 : t.h % 12;
    const suffix = t.h >= 12 ? (language === 'ar' ? 'م' : 'PM') : (language === 'ar' ? 'ص' : 'AM');
    return `${number(h)}:${pad2(t.min)} ${suffix}`;
  }, [language, number, value]);

  const hours = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const minutes = [0, 15, 30, 45];

  return <Popover.Root open={open} onOpenChange={next => {
    if (disabled) return;
    if (next) {
      const p = parseTime(value) ?? { h: 16, min: 0 };
      setPeriod(p.h >= 12 ? 'pm' : 'am');
      setHour12(p.h % 12 === 0 ? 12 : p.h % 12);
      setMinute(p.min);
    }
    setOpen(next);
  }}>
    <Popover.Trigger asChild>
      <button type="button" id={id} aria-haspopup="dialog" aria-expanded={open} aria-controls={popId}
        aria-disabled={disabled || undefined} data-value={value} className={cn('d-picker-trigger', className)} {...rest}>
        <span className={cn('d-picker-val', !display && 'd-picker-ph')}>{display ?? placeholder ?? (language === 'ar' ? 'اختر الوقت' : 'Pick a time')}</span>
        <Icon name="clock" size={18} />
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content id={popId} role="dialog" aria-label={language === 'ar' ? 'اختيار الوقت' : 'Choose time'} align="start" sideOffset={-1} collisionPadding={12} className="d-picker-pop">
        <div className="d-picker-time-row">
          <span className="d-picker-title">{number(hour12)}:{pad2(minute)}</span>
          <SegmentedControl
            label={language === 'ar' ? 'صباحًا أو مساءً' : 'AM or PM'}
            value={period}
            onChange={p => { setPeriod(p); commit(hour12, minute, p); }}
            options={[
              { value: 'am', label: language === 'ar' ? 'ص' : 'AM' },
              { value: 'pm', label: language === 'ar' ? 'م' : 'PM' },
            ]}
          />
        </div>
        <p className="d-meta">{language === 'ar' ? 'الساعة' : 'Hour'}</p>
        <div className="d-picker-time-grid">
          {hours.map(h => <button key={h} type="button" className="d-picker-time-chip" aria-pressed={h === hour12}
            onClick={() => { setHour12(h); commit(h, minute, period); }}>
            {number(h)}
          </button>)}
        </div>
        <p className="d-meta mt-3">{language === 'ar' ? 'الدقائق' : 'Minutes'}</p>
        <div className="d-picker-time-grid">
          {minutes.map(m => <button key={m} type="button" className="d-picker-time-chip" aria-pressed={m === minute}
            onClick={() => { setMinute(m); commit(hour12, m, period, true); }}>
            :{pad2(m)}
          </button>)}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

/**
 * Custom in-app M3 Expressive MonthPicker (YYYY-MM).
 * Never uses the browser's native month pop-out.
 */
export function MonthPicker({
  value, onChange, disabled = false, className, id, ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'value' | 'disabled' | 'children'> & {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const { language, number } = useLanguage();
  const locale = language === 'ar' ? 'ar-EG' : 'en-GB';
  const now = useMemo(() => ({ y: new Date().getFullYear(), m: new Date().getMonth() }), []);
  const selected = parseIsoMonth(value) ?? now;
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(selected.y);
  const popId = useId();

  const months = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { month: 'short' });
    return Array.from({ length: 12 }, (_, m) => ({ m, label: fmt.format(new Date(year, m, 1)) }));
  }, [locale, year]);

  const display = useMemo(() => (
    new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(new Date(selected.y, selected.m, 1))
  ), [locale, selected.m, selected.y]);

  return <Popover.Root open={open} onOpenChange={next => {
    if (disabled) return;
    if (next) setYear(selected.y);
    setOpen(next);
  }}>
    <Popover.Trigger asChild>
      <button type="button" id={id} aria-haspopup="dialog" aria-expanded={open} aria-controls={popId}
        aria-disabled={disabled || undefined} data-value={value} className={cn('d-picker-trigger', className)} {...rest}>
        <span className="d-picker-val">{display}</span>
        <Icon name="calendar" size={18} />
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content id={popId} role="dialog" aria-label={display} align="start" sideOffset={-1} collisionPadding={12} className="d-picker-pop">
        <div className="d-picker-head">
          <button type="button" className="d-picker-nav" aria-label={language === 'ar' ? 'السنة السابقة' : 'Previous year'} onClick={() => setYear(y => y - 1)}>
            <Icon name="back" size={18} />
          </button>
          <span className="d-picker-title">{number(year)}</span>
          <button type="button" className="d-picker-nav" aria-label={language === 'ar' ? 'السنة التالية' : 'Next year'} onClick={() => setYear(y => y + 1)}>
            <Icon name="chevron" size={18} />
          </button>
        </div>
        <div className="d-picker-months">
          {months.map(item => <button key={item.m} type="button" className="d-picker-month"
            aria-pressed={selected.y === year && selected.m === item.m}
            onClick={() => { onChange(`${year}-${pad2(item.m + 1)}`); setOpen(false); }}>
            {item.label}
          </button>)}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
