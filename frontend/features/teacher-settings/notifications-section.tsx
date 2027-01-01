'use client';
import { useCallback, useEffect, useState } from 'react';
import { Switch } from '@/frontend/components/design/controls';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { communicate } from '@/frontend/lib/communications';
import { eventLabels, type NotificationEvent, type NotificationPreference } from '@/shared/contracts/communications';
import { useOfferedEvents } from './offered-events';

/**
 * Settings > Notifications (matches reference/settings-notifications/Desktop-EN-Light.png):
 * Manage per-event In-app & Push switches and browser push registration directly inside Settings.
 */
export function TeacherNotificationsSection() {
  const { t, ui } = useLanguage();
  const events = useOfferedEvents();
  const [prefs, setPrefs] = useState<NotificationPreference[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pushStatus, setPushStatus] = useState('');
  const [publicKey, setPublicKey] = useState('');
  const [pushOn, setPushOn] = useState<boolean | null>(null);
  const [pushSupported, setPushSupported] = useState(true);

  useEffect(() => {
    void communicate<NotificationPreference[]>('notifications', 'preferences').then(setPrefs).catch(e => setError((e as Error).message));
    void communicate<{ publicKey: string | null }>('notifications', 'push-config').then(v => setPublicKey(v.publicKey ?? '')).catch(() => setPushStatus(''));
  }, []);

  const readPush = useCallback(
    () => Promise.resolve()
      .then(() => navigator.serviceWorker.getRegistration())
      .then(r => (r ? r.pushManager.getSubscription() : null))
      .then(s => setPushOn(Boolean(s)))
      .catch(() => setPushOn(false)),
    [],
  );

  useEffect(() => {
    const supported = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    setPushSupported(supported);
    if (supported) void readPush();
    else setPushOn(false);
  }, [readPush]);

  async function preference(event: NotificationEvent, inApp: boolean, push: boolean) {
    setBusy(true);
    setError('');
    try {
      await communicate('notifications', 'preference', { event, inApp, push });
      setPrefs(await communicate<NotificationPreference[]>('notifications', 'preferences'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function togglePush(enable: boolean) {
    setBusy(true);
    setPushStatus('');
    try {
      if (!window.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        throw Error('Browser push is unsupported here. Use a supported browser over HTTPS.');
      }
      if (enable && !publicKey) throw Error('Browser push is not configured. In-app notifications remain available.');
      const registration = await navigator.serviceWorker.register('/edulabs-push-sw.js');
      let sub = await registration.pushManager.getSubscription();
      if (enable) {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw Error('Browser notification permission was not granted.');
        if (!sub) {
          const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'));
          sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, c => c.charCodeAt(0)) });
        }
        const value = sub.toJSON();
        try {
          await communicate('notifications', 'subscribe', { endpoint: value.endpoint, p256dh: value.keys?.p256dh, auth: value.keys?.auth });
        } catch (e) {
          await sub.unsubscribe();
          throw e;
        }
      } else if (sub) {
        await communicate('notifications', 'unsubscribe', { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
    } catch (e) {
      setPushStatus((e as Error).message);
    } finally {
      setBusy(false);
      void readPush();
    }
  }

  return <section aria-labelledby="ts-notifications-h" data-settings-notifications data-tour="settings-notifications" className="d-stack d-stretch">
    <h2 id="ts-notifications-h" className="d-section"><L id="settings.notifications" /></h2>
    {error && <div role="alert" data-state="error" className="d-alert"><p className="d-alert-text"><L text={error} /></p></div>}

    <div className="d-stack-xs d-stretch">
      <div className="d-notif-cols" aria-hidden="true">
        <span className="d-meta"><L id="notifications.in_app" /></span>
        <span className="d-meta"><L id="notifications.push" /></span>
      </div>
      <ul className="d-list">
        {events.map(event => {
          const p = prefs.find(v => v.event_type === event);
          return <li key={event} className="d-row d-row--action d-notif-pref-row">
            <span className="d-row-body"><span className="d-label"><L text={eventLabels[event]} /></span></span>
            <span className="d-notif-toggles">
              <Switch
                data-pref-event={event}
                data-pref-kind="in-app"
                aria-label={`${ui(eventLabels[event])}: ${t('notifications.in_app')}`}
                checked={p?.in_app ?? true}
                disabled={busy}
                onChange={next => void preference(event, next, p?.push ?? false)}
                label={<span className="sr-only"><L id="notifications.in_app" /></span>}
              />
              <Switch
                data-pref-event={event}
                data-pref-kind="push"
                aria-label={`${ui(eventLabels[event])}: ${t('notifications.push')}`}
                checked={p?.push ?? false}
                disabled={busy || !publicKey}
                onChange={next => void preference(event, p?.in_app ?? true, next)}
                label={<span className="sr-only"><L id="notifications.push" /></span>}
              />
            </span>
          </li>;
        })}
      </ul>
    </div>

    <div className="d-notif-browser">
      <div className="d-row-body">
        <span className="d-label"><L id="notifications.browser_push" /></span>
        {pushStatus && <p id="browser-push-status" role="status" data-browser-push-status className="d-meta"><L text={pushStatus} /></p>}
      </div>
      <Switch
        data-browser-push
        aria-label={t('notifications.browser_push')}
        checked={pushOn === true}
        disabled={busy || pushOn === null || !pushSupported || (pushOn !== true && !publicKey)}
        onChange={next => void togglePush(next)}
        label={<span className="sr-only"><L id="notifications.browser_push" /></span>}
      />
    </div>
  </section>;
}
