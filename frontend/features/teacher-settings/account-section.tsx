'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Lock } from 'lucide-react';
import { Avatar, Button, buttonClass, Icon } from '@/frontend/components/design';
import { L, useLanguage } from '@/frontend/components/language-provider';
import { useApplicationAuth } from '@/frontend/components/providers/application-auth-provider';
import { SpaceNames, type SpaceRow } from './space-names';
import { WalkthroughAgain } from '@/frontend/features/teacher-helper/walkthrough-again';

/**
 * My account (matches reference/settings/Desktop-EN-Light.png):
 * - Boxless identity header: 64 px green avatar, bold name + Teacher role, tonal Manage account pill button.
 * - Filled 16 px read-only fields for Your name and locked Email.
 * - Teaching space name, Show me around again, and white rounded Sign out row with red outlined pill button.
 */
export function TeacherAccountSection({ spaces = [] }: { spaces?: SpaceRow[] }) {
  const { ui } = useLanguage();
  const { user, openUserProfile, signOut, accountStatus } = useApplicationAuth();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function logout() {
    if (busy) return;
    setBusy(true); setError('');
    try { await signOut(); } catch { setError('Sign-out could not be confirmed. Retry, or sign in again if you were signed out locally.'); } finally { setBusy(false); }
  }
  const fullName = user?.fullName?.trim() || ui('Name not set');
  return <div data-settings-account className="d-stack-lg">
    <section aria-labelledby="ts-account-h" className="d-card d-card--pad d-stack">
      <h2 id="ts-account-h" className="sr-only"><L id="settings.account_profile" /></h2>
      {accountStatus?.loading && !user ? <p role="status" className="d-body"><L id="settings.loading_your_account" /></p>
        : !user ? <><p className="d-body"><L id="settings.your_account_could_not_be" /></p><Link className={buttonClass('secondary')} href="/sign-in"><L id="settings.sign_in_again" /></Link></>
        : <>
          <div className="d-account-hero">
            <Avatar id={user.id} name={fullName} imageUrl={user.imageUrl} tone={1} />
            <div className="d-account-id">
              <p className="d-account-name d-wrap"><bdi dir="auto">{fullName}</bdi></p>
              <p className="d-meta"><L id="th.nav.staff" /></p>
            </div>
            <Button type="button" variant="secondary" onClick={openUserProfile} disabled={busy}><L id="settings.manage_account" /></Button>
          </div>

          <div className="d-account-fields">
            <div className="d-filled-box">
              <span className="d-filled-label"><L id="settings.display_name" /></span>
              <span className="d-filled-val d-wrap"><bdi dir="auto">{fullName}</bdi></span>
            </div>
            <div className="d-filled-box d-filled-box--locked">
              <Lock aria-hidden className="h-4 w-4 shrink-0 text-[var(--d-meta)]" />
              <div className="min-w-0 flex-1">
                <span className="d-filled-label"><L id="settings.email_address" /></span>
                <span className="d-filled-val d-wrap-all"><bdi dir="ltr">{user.email || ui('Email not available')}</bdi></span>
              </div>
            </div>
            <p className="d-meta"><L id="settings.manage_your_name_photo_and" /></p>
          </div>
          {accountStatus?.loading && <p role="status" className="d-meta"><L id="settings.refreshing_your_profile" /></p>}
        </>}
      {accountStatus?.error && <div role="alert" className="d-alert"><p className="d-alert-text"><L id="settings.your_profile_details_could_not" /></p><div className="d-actions">{accountStatus.reload && <Button type="button" onClick={() => void accountStatus.reload?.()}><L id="settings.retry_profile" /></Button>}<Link href="/sign-in" className={buttonClass('secondary')}><L id="settings.sign_in_again" /></Link></div></div>}
    </section>
    <SpaceNames spaces={spaces} />
    <WalkthroughAgain />
    {user && <section aria-labelledby="ts-session-h" className="d-signout-row">
      <div className="d-row-body">
        <h2 id="ts-session-h" className="d-label"><L id="navigation.sign_out" /></h2>
        <p className="d-meta"><L id="settings.sign_out_of_edulabs_on" /></p>
      </div>
      <Button type="button" variant="destructive" onClick={() => void logout()} disabled={busy}><Icon name="logout" size={18} />{busy ? <L id="account.signingOut" /> : <L id="navigation.sign_out" />}</Button>
      {error && <p role="alert" className="d-field-error d-row-note">{error}</p>}
    </section>}
  </div>;
}
