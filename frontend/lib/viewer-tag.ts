// The viewer's name and id over the picture of a protected video, moved every few seconds so it cannot be cropped out. Plain functions;
// frontend/features/courses/lesson/protected-video.tsx owns the element. (Ad blockers hide elements named "watermark", hence the name.)

type Size = { width: number; height: number };
export type Viewer = { code: string; name?: string; userId?: string };

export const viewerText = (viewer: Viewer) => [viewer.name, viewer.userId ?? viewer.code].filter(Boolean).join(' · ');
/** 4 to 7 seconds. */
export const nextMove = (random: number) => 4000 + random * 3000;

/** Where the picture is inside its box: the black bars around it can be cut off, so the tag never sits on them. */
export function pictureIn(box: Size, video: Size) {
  if (!video.width || !video.height) return { left: 0, top: 0, ...box };
  const scale = Math.min(box.width / video.width, box.height / video.height), width = video.width * scale, height = video.height * scale;
  return { left: (box.width - width) / 2, top: (box.height - height) / 2, width, height };
}
export const tagFont = (pictureHeight: number, heavy: boolean) => Math.round(Math.min(40, Math.max(12, pictureHeight * 0.04)) * (heavy ? 1.4 : 1));

/** A new ninth of the picture each time, and a random place in it. */
export function nextNinth(current: number | null, random: number) {
  if (current === null) return Math.floor(random * 9);
  const n = Math.floor(random * 8);
  return n >= current ? n + 1 : n;
}
export function tagPlace(box: Size, video: Size, tag: Size, ninth: number, x: number, y: number) {
  const picture = pictureIn(box, video);
  const along = (start: number, length: number, size: number, cell: number, r: number) => Math.max(start, Math.min(start + ((cell + r) * length) / 3 - size / 2, start + length - size));
  return { left: along(picture.left, picture.width, tag.width, ninth % 3, x), top: along(picture.top, picture.height, tag.height, Math.floor(ninth / 3), y) };
}

/** Keys that take a picture of the screen, when the browser gets to see them. */
export const isCaptureKey = (e: { key: string; code?: string; metaKey: boolean; shiftKey: boolean }) => e.key === 'PrintScreen' || (e.metaKey && e.shiftKey && /^(Digit[345]|KeyS)$/.test(e.code ?? ''));
