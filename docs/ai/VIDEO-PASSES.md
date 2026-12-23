# Video playback passes (claude/video-passes-v2)

The LMS issues the short-lived playback passes of the video platform (repository EduLabs-Video-Infrastructure,
`docs/INTEGRATION_CONTRACT.md` section 3). Built and tested locally; nothing is applied or deployed.

## How a playback starts

1. Browser: `POST /api/learning/{courseId}/video-pass {segmentId}` (same origin, signed in).
2. The database (`public.video_pass_subject`) decides: whoever `private.can_view_segment` lets see the lesson part (an active,
   unexpired enrollment in a running course for a published part; or the course's staff), and nobody else. It answers the
   caller's own profile id, display name and the part's video id.
3. The LMS signs a pass (`server/services/video-pass.ts`) and answers `{videoId, grant, expiresAt, gatewayUrl}`.
4. Browser: signs a device proof and calls the gateway's `POST /session {videoId, grant, device}`
   (`frontend/lib/video-session.ts`, `video-device.ts`). The gateway applies the two-devices and one-stream rules.

## What the pass says

| Claim | Value |
|---|---|
| header | `alg: EdDSA`, `typ: edulabs-playback+jwt`, `kid` |
| `iss`, `aud` | `VIDEO_PASS_ISSUER`, `VIDEO_PASS_AUDIENCE` |
| `sub` | the viewer's LMS profile id (never an e-mail or the Firebase uid); the watermark's user id and the trace log's account |
| `name` | profile display name, at most 64 characters; left out if it looks like an e-mail |
| `sid` | 32 random hex characters, new for every pass |
| `vid` | the part's video |
| `scp` | `["play"]` only; never `source` |
| `iat`, `nbf`, `exp` | 300 seconds |

The trace log's other fields (version, key id, device, address, country, browser, times) are recorded by the gateway itself.

## What the owner has to do (none of it done)

1. Apply `supabase/migrations/20261231170000_video_passes.sql` on development (after the earlier drafts).
2. Create an Ed25519 key (`node scripts/keys.mjs new` in the video repository). Put the private JWK, as one line, in the LMS
   server's `VIDEO_PASS_SIGNING_JWK`; only the public half goes into the gateway's `src/playback-jwks.json`.
3. Gateway: set `PLAYBACK_ISSUER` to the value of `VIDEO_PASS_ISSUER`, add the LMS origin to `ALLOWED_ORIGINS`, deploy.
   It accepts one issuer, so this ends the staging issuer's passes there.
4. Host the gateway on a subdomain of the LMS's domain (its cookie is `SameSite=Strict`), and set `VIDEO_GATEWAY_URL` for the
   build and the server.
5. Link a video to a lesson part with the service role: `select public.set_segment_video('<segment id>', 'v-xxxxxxxxxx');`
   (`null` unlinks). Deliberately not open to teachers: an id typed by a teacher could be another teacher's video.

## Not built

- The player in the lesson page (hls.js or Shaka, renewal, watermark drawing, developer-tools pause). The pieces above are
  what it calls.
- Screens for teachers: linking or uploading videos, approving a third device, flags.

## Tests

`scripts/video-passes.test.cjs` (in `npm test`; its last two tests run the video repository's gateway code and are skipped if
that repository is not beside this one, or set `VIDEO_REPO`). Who is allowed: `supabase/tests/video-passes.sql`
(`LMS_SQL_ONLY=video-passes npm run test:exam-sql`).
