import { staffContext } from '@/app/(dashboard)/_components/teacher-home-pages';
import { FrameSettings } from '@/frontend/features/teacher-settings/frame-settings';
import { AppearanceSettings } from '@/frontend/features/personalization/appearance-settings';
import { LanguageSettings } from '@/frontend/features/personalization/language-settings';

/** Language/RTL, appearance, and frame/glass personalization. */
export default async function Page() {
  await staffContext();
  return <div data-settings-language className="d-stack-lg"><LanguageSettings /><AppearanceSettings /><FrameSettings /></div>;
}
