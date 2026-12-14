// Teacher websites are OFF in V1 (owner, 2026-11-16; FIX_LIST A2b-10): this route answers 404 for every method and no longer imports its handler.
// middleware.ts answers the same before any sign-in check; scripts/website-off.test.cjs keeps both. The handler stays in the repository: app/t/_render.tsx.
const closed = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Type': 'text/plain; charset=utf-8' } });
export { closed as GET, closed as POST, closed as PUT, closed as PATCH, closed as DELETE, closed as HEAD, closed as OPTIONS };
export const dynamic='force-dynamic';
export const runtime='nodejs';
