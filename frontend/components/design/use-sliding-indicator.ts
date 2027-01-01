'use client';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { motionOn } from '@/frontend/lib/motion';

const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const SLIDE_MS = 220;

type Box = { x: number; y: number; width: number; height: number };

/** Where the indicator sits inside the container, measured so that scrolling and a right-to-left page do not change it. */
function boxOf(element: Element, container: HTMLElement, full: boolean): Box {
  const e = element.getBoundingClientRect(), c = container.getBoundingClientRect();
  const x = e.left - c.left - container.clientLeft + container.scrollLeft;
  const top = e.top - c.top - container.clientTop + container.scrollTop;
  return full ? { x, y: top, width: e.width, height: e.height } : { x, y: top + e.height - 2, width: e.width, height: 2 };
}

/**
 * The tab indicator slides to the new tab. The menu does not: it changes in place (owner decision, DECISIONS.md, design-components.css).
 * The markup is always right by itself: the real tab paints the active state, in the server's HTML, in Classic and with reduced motion. For the moment of a slide in New, a stand-in
 * moves from the old place to the new one (transform only) and the real active paint waits; it paints again when the slide ends. CSS keeps the stand-in hidden otherwise.
 */
export function useSlidingIndicator<T extends HTMLElement>(active: string, key: string) {
  const container = useRef<T>(null);
  const slider = useRef<HTMLSpanElement>(null);
  const last = useRef<Box | null>(null);
  useBeforePaint(() => {
    const parent = container.current, moving = slider.current;
    if (!parent || !moving) return;
    const full = Boolean(parent.closest('.d-correct-rail, .d-cw-tabs'));
    const target = parent.querySelector(active);
    const to = target ? boxOf(target, parent, full) : null;
    const from = last.current;
    last.current = to;
    if (!to || !from || !to.width || !from.width || (to.x === from.x && to.y === from.y && to.width === from.width) || !motionOn()) return;
    const radius = full ? 'border-radius:999px;z-index:1;' : '';
    const ease = full ? 'cubic-bezier(0.2,0,0,1)' : 'ease-out';
    moving.style.cssText = `left:${to.x}px;top:${to.y}px;width:${to.width}px;height:${to.height}px;${radius}transform-origin:0 0;transform:translate(${from.x - to.x}px,${from.y - to.y}px) scale(${from.width / to.width},${to.height ? from.height / to.height : 1})`;
    parent.setAttribute('data-sliding', '');
    void moving.getBoundingClientRect(); // the browser has to see the start before it can animate to the end
    moving.style.transition = `transform ${SLIDE_MS}ms ${ease}`;
    moving.style.transform = 'none';
    const end = () => { window.clearTimeout(timer); moving.removeEventListener('transitionend', end); parent.removeAttribute('data-sliding'); moving.style.cssText = ''; };
    const timer = window.setTimeout(end, SLIDE_MS + 100);
    moving.addEventListener('transitionend', end);
    return end;
  }, [active, key]);
  return { container, slider };
}
