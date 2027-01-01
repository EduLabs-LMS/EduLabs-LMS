# Protected videos in lessons (claude/project-thread-2p5wew)

A teacher uploads a video in the lesson editor; the separate video platform prepares it; only people who may open that lesson part
can play it, with their name over the picture. Builds on [VIDEO-PASSES.md](VIDEO-PASSES.md). Nothing is applied or deployed.

## What happens

1. **Upload.** The editor asks `POST /api/teacher/courses/{course}/lessons/{lesson}/videos {action:'start'}`. The database says whether this
   person may edit the part and whether the plan has room; then the server opens an upload on the platform and records the platform's ids.
   The browser sends the file in parts to the addresses it is given, repeats a failed part, and says `finish` (or `cancel`).
2. **Preparing.** `GET` on the same address answers each video's state. An unfinished one is asked about on the platform (at most once in
   15 s per video) and the news is recorded. The editor asks every 30 s; a student's pass request asks too, so nobody has to keep the editor open.
3. **Watching.** The lesson page shows the protected player when the part has such a video. Pass, device proof and session as before; the
   session is renewed at 55% of its life, and a refusal at a renewal ends the video.

| Part's video | The teacher sees | A student sees | Part can be published |
|---|---|---|---|
| uploading | progress, or "did not finish" in another tab | "being prepared" | no |
| processing | being prepared | "being prepared", looked at again each minute | yes |
| ready | ready, Watch, Replace, Remove | the video | yes |
| failed | the reason, choose again | "not available" | only with other content |

Replacing keeps the same video id: the old video plays until the new one is ready, and stays if the new one fails.

## Rules that keep it safe

- **Nobody names a video.** The platform makes the id. The database takes ids, states and lengths only from the `lesson_video` claim of a
  token that the server made for that one call (the boundary of `server/storage/attest.ts`), and a link also needs the caller's own right to edit.
- `LMS_API_TOKEN` is read in `server/integrations/video-platform.ts` only. The browser gets the part addresses of its own upload, never the
  platform's ids for other things, and finishing goes through the server.
- An address the page's security policy does not allow closes the upload at once, with a line in the server log.
- Videos no part uses any more are listed in `private.retired_videos`. The LMS's token cannot take a video down, so the operator disables
  them on the platform from that list and deletes the row.

## Settings (web server; `.env.example`)

| Name | Value |
|---|---|
| `VIDEO_GATEWAY_URL`, `VIDEO_PASS_ISSUER`, `VIDEO_PASS_AUDIENCE`, `VIDEO_PASS_SIGNING_JWK` | as in VIDEO-PASSES.md |
| `LMS_API_TOKEN` | the same secret as the platform's `LMS_API_TOKEN`, 32+ characters |
| `VIDEO_UPLOAD_ORIGIN` | only when the platform has its own R2 upload keys: `https://<account id>.r2.cloudflarestorage.com` |

Without them (or before the migration) the editor keeps its plain MP4 upload and nothing else changes. The platform needs the LMS's origin
in `ALLOWED_ORIGINS`, and for R2 uploads the bucket's CORS rule (PUT, ETag exposed).

**The player library.** Encrypted video needs Shaka Player. It is **not in package.json yet** (`shaka-player` 5.3.9, the version the video
platform uses). Once it is installed, `next.config.js` copies its one file to `public/vendor` at build time and the player uses it; no code
changes. Until then only a browser that plays HLS itself, and only an unencrypted video, works; others say "This browser cannot play this video".

## Decisions

- With the settings in place the protected upload takes the place of "Upload MP4". Videos uploaded before stay and play as they did.
- A part whose video is being prepared may be published: students are told to come back.
- Progress and completion follow the uploaded videos' rule: saved every 15 s and on pause, complete at the end or by the button.
- The player has its own controls: a browser's own full screen shows the bare video without the name. iPhones have no full-screen button for that reason.
- Speed goes up to 2x, the pace the platform allows.

## Not built

- The pause while developer tools are open; a quality menu (the player picks the quality); captions.
- Taking a removed video down by itself (see the list above), and stopping one that is already being prepared.
- A demo-seed video: there is no real file to point at.
- Editing the plan's words about video hours; the platform reports the length and it is recorded when the video is ready.

## Tests

`scripts/lesson-videos.test.cjs` (in `npm test`), `supabase/tests/lesson-videos.sql` (`LMS_SQL_ONLY=lesson-videos,lock-set-content,time-limits-fanout npm run test:exam-sql`).
Not tried yet: a real upload to the platform, a real player in a browser, the token exchange with Firebase.
