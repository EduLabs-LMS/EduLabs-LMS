'use client';
import { useEffect, useState } from 'react';
import { communicate } from '@/frontend/lib/communications';
import { notificationEvents, type NotificationEvent, type NotificationOffer } from '@/shared/contracts/communications';

/** What everybody is offered. The ticket switch is not in it: only the server knows who can answer tickets. */
export const baseEvents: readonly NotificationEvent[] = notificationEvents.filter(e => e !== 'support_ticket');

/** The notification switches the server offers this person (the `events` action). Until it answers, or if it cannot, the ticket switch stays away. */
export function useOfferedEvents(): readonly NotificationEvent[] {
  const [offered, setOffered] = useState<readonly NotificationEvent[]>(baseEvents);
  useEffect(() => { void communicate<NotificationOffer>('notifications', 'events').then(v => setOffered(v.events)).catch(() => { /* the base switches stay */ }); }, []);
  return offered;
}
