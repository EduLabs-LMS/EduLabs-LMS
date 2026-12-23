# Server alerts in Matrix

The host monitor (`infra/monitor.sh`, every five minutes) sends its alerts through `infra/alert.sh`: app or worker down, disk 85% full or more, failing
background jobs. With the three settings below they go to a room on your own Matrix server and **not** by e-mail. With none, or only some, of them set,
the Brevo e-mail settings are used as before. `ALERT_WEBHOOK_URL`, if set, is used beside either.

A message is plain text: the subject, `Server:` (the host name, or `ALERT_SERVER_NAME`), `Time:` (UTC) and the problems. One problem is in at most one
message an hour (repeats after `ALERT_REPEAT_HOURS`, default 6). Because of that limit, "recovered" can arrive up to an hour after the problem ended,
and a problem that only comes and goes is told once, not each time.

## One-time setup (MT)

The commands assume Synapse; another homeserver has its own way to make a user. Do not use your own account's token: it could read all your rooms.

1. **Bot account.** On the Matrix server, make a normal (not admin) user, for example `edulabs-alerts`, with a long random password:

   ```bash
   register_new_matrix_user -c /etc/matrix-synapse/homeserver.yaml --no-admin -u edulabs-alerts http://localhost:8008
   ```

2. **Room.** In your Matrix app (signed in as yourself), create a private room, for example "EduLabs alerts", with **encryption off** (the monitor sends
   plain events; it cannot encrypt). Invite `@edulabs-alerts:<your server>`. Copy the room's internal ID (Element: room settings, Advanced). It starts
   with `!`; an alias starting with `#` does not work.

3. **Token.** On the server, sign the bot in once. The password is read without being shown and does not go into the shell history:

   ```bash
   read -rsp 'Bot password: ' P; echo
   printf '{"type":"m.login.password","identifier":{"type":"m.id.user","user":"edulabs-alerts"},"password":"%s","initial_device_display_name":"EduLabs monitor"}' "$P" \
     | curl -sS -X POST https://<your homeserver>/_matrix/client/v3/login -H 'content-type: application/json' --data-binary @-
   unset P
   ```

   (A password with `"` or `\` needs escaping in that line; choose one without.) The answer holds `access_token`. Treat it like a password.

4. **Join the room** as the bot, with that token (`%21` is the `!` of the room ID, `%3A` its `:`):

   ```bash
   read -rsp 'Bot token: ' T; echo
   printf 'header = "authorization: Bearer %s"\n' "$T" | curl -sS --config - -X POST 'https://<your homeserver>/_matrix/client/v3/join/%21abc%3Ayour.server' -d '{}'
   unset T
   ```

5. **Settings.** In `/etc/edulabs/monitor.env` (root, `chmod 600`), never in the repository:

   ```
   MATRIX_HOMESERVER_URL=https://<your homeserver>
   MATRIX_ROOM_ID=!abc:your.server
   MATRIX_ACCESS_TOKEN=<the bot's token>
   ALERT_SERVER_NAME=edulabs-vps
   ```

   `http://` is accepted only for `127.0.0.1` or `localhost`.

6. **Install and test.** With this release in `/opt/edulabs/current`, copy the changed unit and reload, then send one test message:

   ```bash
   sudo cp /opt/edulabs/current/infra/edulabs-monitor.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemd-run --wait --pipe -p EnvironmentFile=/etc/edulabs/monitor.env /bin/bash /opt/edulabs/current/infra/alert.sh "EduLabs test" "alert test"
   ```

To revoke the token, call `POST /_matrix/client/v3/logout` with it (or remove the device in the server's admin tools), then repeat step 3.

## What this cannot tell you

The monitor and the Matrix server run on the same VPS. If the VPS, its network or the Matrix server is down, no alert arrives, and e-mail is **not** used
as a second try while Matrix is set up. A failed send is tried again every five minutes and written to `journalctl -u edulabs-monitor`. An external
uptime check is still needed (it was needed before too).
