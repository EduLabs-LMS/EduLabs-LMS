import { cookies } from 'next/headers';
import { staffContext } from '@/app/(dashboard)/_components/teacher-home-pages';
import { DesignSettings } from '@/frontend/features/teacher-settings/design-settings';
import { FrameSettings } from '@/frontend/features/teacher-settings/frame-settings';
import { designCookieKey, designFromCookie } from '@/shared/design';
import { AppearanceSettings } from '@/frontend/features/personalization/appearance-settings';
import { LanguageSettings } from '@/frontend/features/personalization/language-settings';

/** Language/RTL, appearance, frame/glass personalization, and the Classic / New switch. */
export default async function Page() {
  await staffContext();
  const cookieStore = await cookies();
  return <div data-settings-language className="d-stack-lg"><LanguageSettings /><AppearanceSettings /><FrameSettings /><DesignSettings initial={designFromCookie(cookieStore.get(designCookieKey)?.value)} /></div>;
}
