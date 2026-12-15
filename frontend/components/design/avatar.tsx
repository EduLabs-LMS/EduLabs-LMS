import Image from 'next/image';
import { avatarTint, initials } from '@/shared/design';
import { Icon } from './icon';

/** Initials on a tint chosen from a stable hash of the id (or an explicit palette tone). Nothing about the person is stored for it. A photo, when the account has one, takes its place. */
export function Avatar({ id, name, imageUrl, tone }: { id: string; name?: string | null; imageUrl?: string | null; tone?: 1 | 2 | 3 | 4 | 5 | 6 }) {
  const letters = initials(name);
  return <span aria-hidden data-avatar className={`d-avatar d-avatar--${tone ?? avatarTint(id)}`}>
    {imageUrl ? <Image alt="" unoptimized src={imageUrl} width={36} height={36} /> : letters ? <bdi>{letters}</bdi> : <Icon name="students" />}
  </span>;
}
