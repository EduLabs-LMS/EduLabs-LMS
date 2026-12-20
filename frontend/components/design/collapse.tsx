'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { motionOn } from '@/frontend/lib/motion';

/** Smooth grid-row expand/collapse that keeps closed content out of the DOM (clean tab order and light DOM). */
export function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      if (!motionOn()) { setExpanded(true); return; }
      let f2 = 0;
      const f1 = requestAnimationFrame(() => { f2 = requestAnimationFrame(() => setExpanded(true)); });
      return () => { cancelAnimationFrame(f1); cancelAnimationFrame(f2); };
    }
    if (!motionOn()) { setExpanded(false); setMounted(false); return; }
    setExpanded(false);
    const t = window.setTimeout(() => setMounted(false), 240);
    return () => window.clearTimeout(t);
  }, [open]);

  if (!mounted) return null;
  return (
    <div
      className="d-collapse"
      data-open={expanded ? 'true' : 'false'}
      onTransitionEnd={e => {
        if (e.target === e.currentTarget && !open) setMounted(false);
      }}
    >
      <div className="d-collapse-inner">{children}</div>
    </div>
  );
}
