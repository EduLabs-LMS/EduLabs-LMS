'use client';

/**
 * No "?" help button on any screen (GUIDE.md): the walkthrough is reached from Settings ("Show me around again")
 * and from the phone account menu (press-and-hold on the Home photo). Kept as a no-op export so pages keep compiling cleanly.
 */
export function HelpButton(_props: { placement: 'page' | 'phone' }) {
  return null;
}

export const useHelpShown = (_placement: 'page' | 'phone') => false;
