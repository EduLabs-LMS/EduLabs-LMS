# Online class server: runbook (self-hosted Jitsi on the EduLabs VPS)

For the owner. Every command is meant to be copied as it is, as root (`sudo -i`) on the VPS, in order. Nothing here was
run by Claude: the files were written and checked on a development PC only (see "What was not verified" at the end).

- **Version:** docker-jitsi-meet **`stable-11248-3`** (released 2026-11-02). It is the third patch of the `stable-11248` line
  that has been out since 2026-09-14, so it carries two months of fixes, and its only change over `-2` is the revert of a
  prosody module that had just been switched on (`mod_filter_direct_messages`). It is the first line after the move to
  rootless containers (uid 1000, read-only root filesystems) and to images on `ghcr.io/jitsi`, which this runbook assumes.
  TURN: `coturn/coturn:4.19.0-debian`. **No Jitsi whiteboard** (owner, 2026-11-14): its backend (`whiteboard.yml`,
  excalidraw-backend) checks no token, so it is not started and switched off in the web config; teachers draw on the EduLabs
  Board page and share that tab like a PDF.
- **Its own Compose project** (`edulabs-jitsi`), never inside the EduLabs one. Hard limits so the website wins: see
  `infra/jitsi/compose.override.yml` (table in step 8).
- **Where things live on the VPS:**
  `/opt/jitsi/docker-jitsi-meet` (upstream, at the pinned tag, never edited), `/opt/jitsi/edulabs` (a copy of this repo's
  `infra/jitsi/`), `/etc/edulabs/jitsi.env` (all settings and secrets, root 0600), `/etc/edulabs/jitsi/` (coturn config and
  certificate), `/srv/jitsi/cfg` (Jitsi's generated config and state).

## Ports: every one that opens, and why. Nothing else opens.

| Port | Where | Why |
| --- | --- | --- |
| 22/tcp | public | SSH (already open; unchanged) |
| **10000/udp** | public | The video bridge: every participant's audio and the teacher's shared screen. Published by Docker. |
| **443/tcp** | public | coturn **TURN over TLS** for phones on networks that block UDP (it looks like HTTPS). Caddy is on 127.0.0.1 only, so the public 443 is free (step 1 checks it). |
| **3478/udp** | public | coturn TURN/STUN over UDP for networks that block port 10000 but allow 3478. |
| 127.0.0.1:8000/tcp | loopback | Jitsi web, reached only by the Cloudflare Tunnel (meet hostname). |
| 127.0.0.1:8444, :8090, :8888/tcp | loopback | Jitsi's own (unused HTTPS; bridge and focus health/stats). Loopback only. jicofo's REST listens on 127.0.0.1 inside its container, so 8888 reaches nothing; `./jitsi.sh health` asks jicofo from inside the container. |

EduLabs' Caddy already publishes **127.0.0.1:8080 and 127.0.0.1:8443** (the Cloudflare Tunnel uses them), so Jitsi is moved
off both on the host side: `HTTPS_PORT=127.0.0.1:8444` (web's unused HTTPS, container port 8443) and `JVB_COLIBRI_PORT=8090`
(bridge REST, container port 8080). `./jitsi.sh check` and `./jitsi.sh up` refuse to start if 8000, 8444, 8090 or 8888 is
already in use by anything but this Jitsi project, and name the process (and container) holding it.

Port 80 is **not** opened: the TURN certificate is issued through DNS (step 7).

**Not opened: coturn's relay ports 49160-49200/udp.** coturn sends a phone's media from a relay port on 51.195.252.97 to
51.195.252.97:10000. That packet never leaves the machine: Docker's NAT hands it to the bridge container (or Docker's proxy
for the published port does). The bridge's answers travel back over the same connection, which the kernel tracks, so the
firewall accepts them as replies (`ESTABLISHED`) without any rule. A packet the bridge sends first, before coturn has sent
anything, would come from the container's private address, and coturn drops it anyway (it relays only for 51.195.252.97).
So no rule is needed, and with none, nothing from outside can reach those ports. Step 9 proves both: an outside probe is
logged as `[UFW BLOCK]`, and a phone on a network that blocks UDP still gets a relayed call. (The first version of this
runbook opened the range to `172.16.0.0/12`; that rule was unnecessary and is gone. If the relayed call fails and the
kernel log shows `[UFW BLOCK] IN=br-jitsi ... DPT=4916x`, step 9 gives the one interface-bound rule to add.)

**Published by Docker** (they bypass ufw, so this list is the whole public surface of the containers). From the
stable-11248-3 `docker-compose.yml` with this override (never `whiteboard.yml`), `./jitsi.sh ports` prints:

```
coturn host-network (listeners set by its own config; see ss -tulpn)
jicofo 127.0.0.1:8888->8888/tcp
jvb 0.0.0.0:10000->10000/udp
jvb 127.0.0.1:8090->8080/tcp
web 127.0.0.1:8000->8000/tcp
web 127.0.0.1:8444->8443/tcp
```

Prosody only `expose`s 5222, 5269, 5347 and 5280 inside the Docker network (not published). There is no whiteboard container. There is no 4443/tcp in this release. `./jitsi.sh check` and
`./jitsi.sh up` refuse to start if any port other than `jvb 0.0.0.0:10000/udp` would be published on a non-loopback address.

> Docker publishes 10000/udp straight through iptables, around ufw. The ufw rule in step 2 is still added so `ufw status`
> tells the truth, but closing the port means stopping Jitsi (step 15), not deleting the rule.

> **Your server's address becomes public.** The tunnel hides the VPS address for the website, but a video call cannot: the
> bridge tells every participant its address (that is how media reaches it), and `turn.<domain>` must be a DNS-only record.
> The website itself stays reachable only through the tunnel (Caddy listens on 127.0.0.1), but expect the address to be
> scanned. OVH's anti-DDoS covers the VPS. When classes move to their own server, this exposure moves with them.

## 0. Fill these in once (in the same shell for all steps)

```bash
export DOMAIN=edulabs-eg.com              # the Cloudflare zone
export MEET_HOST=meet.edulabs-eg.com      # proxied (orange cloud), through the tunnel
export TURN_HOST=turn.edulabs-eg.com      # DNS only (grey cloud)
export PUBLIC_IP=51.195.252.97            # the VPS's public IPv4
export LE_EMAIL=you@example.com           # Let's Encrypt expiry notices for the TURN certificate
export EDULABS_SRC=/opt/edulabs/current   # an EduLabs checkout that contains infra/jitsi (this branch or later)
```

## 1. Check the box first (changes nothing)

```bash
# 4 vCPU / 8 GB, Debian 13, Docker with Compose v2
nproc; free -h; . /etc/os-release; echo "$PRETTY_NAME"; docker --version; docker compose version

# Who listens where. Caddy must show 127.0.0.1:443 (or nothing on 443), never 0.0.0.0:443 or *:443.
ss -ltnup | sort -k5
ss -Hltnp 'sport = :443'          # expected: empty, or only 127.0.0.1:443 / [::1]:443 (Caddy)
ss -Hlunp 'sport = :3478'         # expected: empty
ss -Hlunp 'sport = :10000'        # expected: empty
# Jitsi's loopback ports. Caddy holds 127.0.0.1:8080 and :8443; Jitsi uses 8000, 8444, 8090, 8888 instead.
for p in 8000 8444 8090 8888; do ss -Hltnp "sport = :$p"; done   # expected: empty (jitsi.sh check refuses otherwise)

# The address really is on this machine (no 1:1 NAT in front of it).
ip -4 addr show | grep -w "$PUBLIC_IP" || echo "WARNING: $PUBLIC_IP is not on an interface; stop and ask"

# How cloudflared runs here (needed in step 6): a systemd service, or a container?
systemctl is-active cloudflared 2>/dev/null; docker ps --format '{{.Names}} {{.Image}}' | grep -i cloudflared || true

# Current memory use of EduLabs, for comparison during the load check.
docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'
```

Stop here if anything listens on a public 443, 3478 or 10000.

## 2. Firewall

```bash
ufw status verbose                       # expect: default deny incoming; only OpenSSH allowed
ufw allow 10000/udp comment 'EduLabs class: video bridge media'
ufw allow 443/tcp   comment 'EduLabs class: TURN over TLS (coturn)'
ufw allow 3478/udp  comment 'EduLabs class: TURN/STUN (coturn)'
ufw logging low                          # blocked packets go to the kernel log (step 9 uses it as proof)
ufw status numbered                      # exactly OpenSSH + these three; nothing for 49160-49200
```

## 3. Get the pinned upstream and the EduLabs files

```bash
apt-get update && apt-get install -y git curl python3 certbot python3-certbot-dns-cloudflare vnstat
install -d -m 0755 /opt/jitsi
git clone --depth 1 --branch stable-11248-3 https://github.com/jitsi/docker-jitsi-meet.git /opt/jitsi/docker-jitsi-meet
git -C /opt/jitsi/docker-jitsi-meet describe --tags --exact-match        # must print: stable-11248-3
rm -rf /opt/jitsi/edulabs && cp -r "$EDULABS_SRC/infra/jitsi" /opt/jitsi/edulabs
chmod 0755 /opt/jitsi/edulabs/*.sh
```

## 4. Settings and secrets (`/etc/edulabs/jitsi.env`, root only, never in Git)

```bash
install -d -m 0750 /etc/edulabs
install -m 0600 -o root -g root /opt/jitsi/edulabs/jitsi.env.example /etc/edulabs/jitsi.env
grep -E '^(PUBLIC_URL|TURN_HOST|PUBLIC_IP|JVB_ADVERTISE_IPS|CSP_HEADER)=' /etc/edulabs/jitsi.env   # meet/turn.edulabs-eg.com, 51.195.252.97
# CSP_HEADER=frame-ancestors https://staging.edulabs-eg.com : the EduLabs origins that may show the meeting (a list; step 16 adds one)

# Fill every empty secret with 96 random hex characters. The values are generated inside python and written straight to the
# file: they never appear on a command line, in the shell history or on the screen.
python3 -I - <<'PY'
import os, re, secrets
p = "/etc/edulabs/jitsi.env"
keys = ("JWT_APP_SECRET","TURN_CREDENTIALS","JICOFO_AUTH_PASSWORD","JVB_AUTH_PASSWORD","JIGASI_XMPP_PASSWORD",
        "JIGASI_TRANSCRIBER_PASSWORD","JIBRI_RECORDER_PASSWORD","JIBRI_XMPP_PASSWORD")
text = open(p, encoding="utf-8").read()
for k in keys:
    text = re.sub(rf"^{k}=$", f"{k}={secrets.token_hex(48)}", text, flags=re.M)
fd = os.open(p + ".new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f: f.write(text)
os.replace(p + ".new", p)
PY
stat -c '%U:%G %a %n' /etc/edulabs/jitsi.env        # root:root 600
grep -c 'CHANGE_ME' /etc/edulabs/jitsi.env          # 0
grep -E '^(JWT_APP_SECRET|TURN_CREDENTIALS)=.{96}$' /etc/edulabs/jitsi.env | cut -d= -f1   # both names, values not shown
```

Back up `/etc/edulabs/jitsi.env` the way the other `/etc/edulabs` files are backed up (encrypted, root only). Losing it only
means generating new secrets and redeploying EduLabs with the new `LIVE_CLASS_SECRET` (step 10).

## 5. Jitsi's own directories and the EduLabs web settings

The web, prosody, jicofo and jvb images run as user `s6`, uid/gid 1000 (read from each stable-11248-3 image's
`/etc/passwd`), with read-only root filesystems. What they do with these folders (read from the pinned sources):

| Folder | Mounted as | The container | Owner, mode |
| --- | --- | --- | --- |
| `web`, `prosody/config`, `prosody/prosody-plugins-custom`, `jicofo`, `jvb` | `/config` (and plugins) | only **reads** it: copies `/config` into `/run/<service>/config` and writes its generated config there | root:root 0755 |
| `web/custom-ca`, `prosody/custom-ca`, `jicofo/custom-ca`, `jvb/custom-ca` | read-only | reads extra CA certificates into `/run/ca` (none here) | root:root 0755 |
| `storage/*`, `tmp/*` | `/storage`, `/var/lib/prosody`, ... | **writes** (prosody data, web keys) | 1000:1000 0750 |
| `/run` (tmpfs, not a folder here) | | writes everything generated | uid/gid 1000 through `compose.override.yml` |

So the config folders stay root-owned (a container cannot change its own settings), and only storage and tmp belong to uid
1000. `./jitsi.sh check` refuses to start if any of them differs. The custom-ca folders are created here so Docker does not
create them itself.

```bash
CFG=/srv/jitsi/cfg
install -d -m 0755 $CFG $CFG/web $CFG/prosody $CFG/prosody/config $CFG/prosody/prosody-plugins-custom $CFG/jicofo $CFG/jvb \
  $CFG/web/custom-ca $CFG/prosody/custom-ca $CFG/jicofo/custom-ca $CFG/jvb/custom-ca
install -d -m 0750 -o 1000 -g 1000 $CFG/storage $CFG/storage/prosody $CFG/storage/web $CFG/storage/transcripts $CFG/storage/jibri \
  $CFG/tmp $CFG/tmp/web-crontabs $CFG/tmp/web-load-test
install -m 0644 /opt/jitsi/edulabs/web/custom-config.js           $CFG/web/custom-config.js
install -m 0644 /opt/jitsi/edulabs/web/custom-interface_config.js $CFG/web/custom-interface_config.js
# The meet host's nginx: no access log, Referrer-Policy: no-referrer on every response (jitsi.sh check compares it with Git's copy).
install -d -m 0755 $CFG/web/nginx-custom
install -m 0644 /opt/jitsi/edulabs/web/nginx-custom/edulabs.conf    $CFG/web/nginx-custom/edulabs.conf
```

The web image rebuilds its own nginx files on every start; it includes `nginx-custom/*.conf` from this directory in both of
its server blocks, so these settings survive restarts and image updates. Never edit the generated files.

### 5a. Fix an existing install (only if step 5 ran before 2026-11-15 and prosody, jicofo or jvb restart in a loop)

The loop (`preinit: 57: cannot create /run/test of writability: Permission denied`) came from `/run`, not from these folders:
upstream's `/run` tmpfs is root-owned, and the new `compose.override.yml` gives it to uid 1000. The folders from the old
step 5 are already right (config root:root 0755, storage and tmp 1000:1000); only the custom-ca folders may be missing or have
been created by Docker. Nothing broader is changed:

```bash
cd /opt/jitsi/edulabs && ./jitsi.sh down
rm -rf /opt/jitsi/edulabs && cp -r "$EDULABS_SRC/infra/jitsi" /opt/jitsi/edulabs && chmod 0755 /opt/jitsi/edulabs/*.sh
CFG=/srv/jitsi/cfg
install -d -m 0755 -o root -g root $CFG/web/custom-ca $CFG/prosody/custom-ca $CFG/jicofo/custom-ca $CFG/jvb/custom-ca
stat -c '%U:%G %a %n' $CFG/web $CFG/web/nginx-custom $CFG/prosody $CFG/prosody/config $CFG/prosody/prosody-plugins-custom \
  $CFG/jicofo $CFG/jvb $CFG/*/custom-ca                  # every line: root:root 755
stat -c '%u:%g %a %n' $CFG/storage $CFG/storage/* $CFG/tmp $CFG/tmp/*   # every line: 1000:1000 750
cd /opt/jitsi/edulabs && ./jitsi.sh check && ./jitsi.sh up    # up ends by checking every container is Up after 20 s
```

If a `stat` line differs, `./jitsi.sh check` names the folder; fix only that one (`chown root:root` + `chmod 0755` for a
config folder, `chown 1000:1000` + `chmod 0750` for storage/tmp) and ask if you are unsure.

## 6. Cloudflare: DNS records, tunnel route, cache

In the Cloudflare dashboard for `$DOMAIN`:

1. **TURN record (DNS only):** DNS > Records > Add record: Type `A`, Name `turn`, IPv4 = `$PUBLIC_IP`, Proxy status **DNS only**
   (grey cloud), TTL Auto. It must be grey: Cloudflare's proxy does not carry TURN.
2. **Meet hostname through the existing tunnel** (this also creates the proxied `meet` CNAME):
   - *Tunnel managed in the dashboard:* Zero Trust > Networks > Tunnels > your tunnel > Edit > Public Hostname > Add:
     Subdomain `meet`, Domain `$DOMAIN`, Service `HTTP` `127.0.0.1:8000`. Save.
   - *Tunnel managed by a local `config.yml`* (`/etc/cloudflared/config.yml`): add, **above** the final catch-all rule,
     ```yaml
       - hostname: meet.example.com      # your $MEET_HOST
         service: http://127.0.0.1:8000
     ```
     then `cloudflared tunnel route dns <tunnel-name> "$MEET_HOST"` and `systemctl restart cloudflared`.
   - If cloudflared runs **in a container** that is not on the host network, `127.0.0.1` is the container itself: use the
     address it already uses to reach Caddy, with port 8000 instead (ask before changing how cloudflared runs).
3. **No Cloudflare Access on `meet`.** Zero Trust > Access > Applications: make sure no application covers `meet.$DOMAIN`
   (including a `*.$DOMAIN` wildcard). If a wildcard exists, add an application for `meet.$DOMAIN` with a **Bypass** policy
   for Everyone. Security comes from the EduLabs tokens; Access would block students' phones.
4. **Do not cache or rewrite the meeting app:** Rules > Cache Rules > Create: "Hostname equals `meet.$DOMAIN`" > **Bypass
   cache**. Rules > Configuration Rules > Create for the same hostname: Rocket Loader **Off**, (Auto Minify off if your plan
   still shows it). Network > **WebSockets On** (it is on by default; the class needs it).

The TURN certificate, step 7, needs a Cloudflare API token (DNS edit on this zone only):
My Profile > API Tokens > Create Token > template **Edit zone DNS** > Zone Resources: Include, Specific zone, `$DOMAIN` >
Create. Copy it once; it goes into a root-only file below and nowhere else.

## 7. TURN certificate without opening port 80 (DNS challenge, automatic renewal)

```bash
install -d -m 0700 /etc/letsencrypt
( umask 077; read -rsp 'Cloudflare API token: ' T; echo; printf 'dns_cloudflare_api_token = %s\n' "$T" > /etc/letsencrypt/cloudflare-turn.ini; unset T )
stat -c '%U:%G %a %n' /etc/letsencrypt/cloudflare-turn.ini      # root:root 600

certbot certonly --non-interactive --agree-tos -m "$LE_EMAIL" \
  --dns-cloudflare --dns-cloudflare-credentials /etc/letsencrypt/cloudflare-turn.ini --dns-cloudflare-propagation-seconds 30 \
  --key-type ecdsa -d "$TURN_HOST" \
  --deploy-hook /opt/jitsi/edulabs/certbot-deploy-hook.sh

ls -l /etc/edulabs/jitsi/turn-certs/          # fullchain.pem and privkey.pem, root:65534 0640 (the hook copied them)
systemctl list-timers | grep certbot          # Debian's certbot.timer renews twice a day when due; the hook runs on renewal
certbot renew --dry-run                       # proves renewal works without changing anything
```

How it works: Let's Encrypt asks for a TXT record under `_acme-challenge.turn.$DOMAIN`; certbot creates it through the API
token, Let's Encrypt checks it over DNS, certbot removes it. No inbound port is used. On renewal (about every 60 days) the
deploy hook copies the new files to `/etc/edulabs/jitsi/turn-certs/` and restarts only coturn.

## 8. Render coturn's config, check, start

```bash
cd /opt/jitsi/edulabs
./render-turn.sh                  # writes /etc/edulabs/jitsi/turnserver.conf (root:65534 0640)
docker run --rm --entrypoint id coturn/coturn:4.19.0-debian    # expect uid=65534(nobody) gid=65534(nogroup); else tell Claude
./jitsi.sh check                  # preflight: settings, secrets, pinned checkout, folder owners, the /run tmpfs, certificate,
                                  # ports, and the published-port list above (refuses any public port but 10000/udp)
./jitsi.sh pull
./jitsi.sh check                  # again, now that the images are here: each must run as uid=1000(s6) gid=1000(s6)
./jitsi.sh up                     # ends with: waiting 20 s, then "<service>: Up NNs" for web, prosody, jicofo, jvb, coturn;
                                  # any "NOT UP" prints that container's last 30 log lines and fails
./jitsi.sh ps                     # web, prosody, jicofo, jvb, coturn: all "Up" (never "Restarting"); no whiteboard
for s in web prosody jicofo jvb; do echo "$s $(./jitsi.sh config --format json | python3 -c "import json,sys; print(json.load(sys.stdin)['services']['$s']['tmpfs'][0])")"; done
                                  # each: /run:size=16M or 32M,mode=1770,uid=1000,gid=1000,exec (one /run per service)
for s in web prosody jicofo jvb; do docker exec "$(./jitsi.sh ps -q $s)" stat -c "$s %u:%g %a" /run; done
                                  # each: 1000:1000 1770
ip -br link show br-jitsi         # the Jitsi network's interface has its fixed name
```

Verify what actually listens, after the start:

```bash
ss -Htulpn | awk '{print $1, $5, $7}' | sort
```

The Jitsi lines must be exactly these (plus whatever EduLabs, SSH and cloudflared had in step 1, including Caddy's 127.0.0.1:8080 and :8443; ignore ephemeral
`127.0.0.1` ports of cloudflared):

```
tcp 127.0.0.1:8000  docker-proxy       (web)
tcp 127.0.0.1:8444  docker-proxy       (web, unused)
tcp 127.0.0.1:8090  docker-proxy       (bridge REST)
tcp 127.0.0.1:8888  docker-proxy       (focus REST)
udp 0.0.0.0:10000   docker-proxy       (bridge media; may also show [::]:10000)
tcp 51.195.252.97:443   turnserver     (TURN over TLS)
udp 51.195.252.97:3478  turnserver     (TURN/STUN)
```

Anything else bound to `0.0.0.0`, `[::]` or `51.195.252.97` that was not there in step 1 is a fault: run `./jitsi.sh down`
and ask. (Whether `docker-proxy` appears depends on Docker's userland proxy setting; the addresses are what matter.)

The limits now in force (`compose.override.yml`):

| Container | CPU cap | Memory cap | CPU weight | OOM order |
| --- | --- | --- | --- | --- |
| jvb (video bridge) | 2.0 | 1280 MB (Java heap 896 MB) | 512 | killed before the app |
| jicofo | 0.5 | 512 MB (heap 320 MB) | 512 | before the app |
| prosody | 0.5 | 256 MB | 512 | before the app |
| web (nginx) | 0.5 | 128 MB | 512 | before the app |
| coturn | 0.5 | 128 MB | 512 | before the app |
| **Jitsi total** | | **2.25 GB** | | |

With EduLabs at its own caps (app 3 GB, Caddy 256 MB, worker 384 MB) the worst case is 5.9 GB of 8 GB. CPU weights make the
app win under contention. Every container: restart `unless-stopped`, logs 3 x 10 MB.

## 9. Health check and smoke test (before EduLabs is connected)

```bash
cd /opt/jitsi/edulabs
./jitsi.sh health                 # one line per check, then a summary; exit 1 if any failed (format below)
curl -sI "https://$MEET_HOST/" | head -1                       # HTTP/2 200 through Cloudflare
curl -sI "https://$MEET_HOST/" | grep -i content-security       # frame-ancestors https://staging.edulabs-eg.com
curl -s  "https://$MEET_HOST/config.js" | grep -E 'disableDeepLinking|enableClosePage' | head    # true / false
curl -s  "https://$MEET_HOST/config.js" | grep -A1 'config.whiteboard'                # enabled: false (last match wins)
curl -sI "https://$MEET_HOST/" | grep -i referrer-policy                       # referrer-policy: no-referrer
curl -sI "https://$MEET_HOST/libs/edulabs-missing.js" | grep -iE '^HTTP|referrer-policy'   # 404, and still no-referrer
curl -s -o /dev/null "https://$MEET_HOST/smoketest?jwt=TEST&token=TEST"; sleep 3
./jitsi.sh logs web --since 5m | grep -c TEST                                   # 0: no address with a token is logged

./test-token.sh moderator         # open the printed address on the teacher's laptop (Chrome or Edge)
./test-token.sh member <room>     # same room name as the line above; open on an Android phone ON MOBILE DATA (Wi-Fi off)
```

`./jitsi.sh health` prints one line per check, `<name> <what was checked> -> <result>`, and never stops early (a refused or reset
connection is `-> 000` on that line, not the end of the script). Healthy:

```
web      http://127.0.0.1:8000/ -> 200
web      Referrer-Policy on / -> no-referrer
web      Referrer-Policy on /libs/edulabs-missing.js -> no-referrer
web      query strings are not logged
web      build served -> upstream (no EduLabs stamp)
bridge   http://127.0.0.1:8090/about/health -> 200
focus    jicofo 127.0.0.1:8888/about/health (inside its container) -> 200
turn     udp 51.195.252.97:3478 -> listening
turns    tls 51.195.252.97:443 (turn.edulabs-eg.com) -> subject=CN = turn.edulabs-eg.com notAfter=...
health: OK, 9 of 9 checks passed
```

A failed check says what it got (`-> 000 (expected 200)`, `-> NOT listening`, ...), and the last line becomes
`health: FAILED <n> of 9 checks: <names>` with exit code 1. The focus line asks jicofo from inside its container
(`docker compose exec -T jicofo curl http://127.0.0.1:8888/about/health`, as upstream's own `healthcheck.sh` does). It needs
`JICOFO_ENABLE_HEALTH_CHECKS=1` in `/etc/edulabs/jitsi.env` (in `jitsi.env.example` since 2026-11-28); without it jicofo has no health
page and the line reads `-> 404 (its health check is off: ...)`. Step 9a adds it to an existing server.

Expected, and what each line proves:

| Check | Expected | Enforced by |
| --- | --- | --- |
| Open `https://$MEET_HOST/anything` with no token | refused (authentication required) | server (prosody, token auth, no guests) |
| Phone joins | stays in the browser (no "get the app" page), muted, camera off, name from the token and not editable | config |
| Phone's toolbar | no Share screen, no Record button, no Whiteboard | display only (see the limits below) |
| Laptop (moderator) | Share screen and Record are there, **no Whiteboard**; sharing a PDF, or the EduLabs Board tab, works | token = moderator |
| A member turns the whiteboard on by hand: on a laptop, open the member address with `#config.whiteboard.enabled=true&config.toolbarButtons=["whiteboard"]` added | no board anyone else sees: there is no whiteboard server to share it, and only moderators may create one | no whiteboard backend runs; server rule for creating it |
| Teacher presses Record > local recording | every participant, the phone included, sees a "recording started" notice; the file is saved on the teacher's laptop | config (notify all) |
| Phone tries to record | not possible (phone browsers lack the recording API) | the browser |
| Teacher mutes the phone, or lowers its hand, from the participants list | works; the phone cannot make itself moderator | server (token affiliation, no auto-owner, no grant) |
| No whiteboard backend | `curl -s "https://$MEET_HOST/socket.io/?EIO=4&transport=polling" \| head -c 40` prints NO socket.io handshake (no `0{"sid":`; an HTML page or 404 instead); `./jitsi.sh ps` lists no whiteboard | not started at all |

**Known limits, accepted by design** (details in `ONLINE_CLASS_AUDIT.md`, "Known limits"): a student on a **desktop or
laptop** browser who adds buttons to the page address (as in the row above) can share a screen or start Jitsi's local
recording; Jitsi stable-11248-3 has no server rule against either. Everyone is notified when local recording starts, the
teacher can stop a share (mute the student's video, or remove them), and nobody can prevent anyone from recording their own
screen with their device's own tools. Phones, which most students use, can do neither.

Both addresses expire after 10 minutes; do not paste them anywhere.

**TURN and the relay ports (proof for the "Not opened" note above):**

```bash
# 1. Nothing outside reaches the relay ports. From ANOTHER machine (your laptop, not the VPS):
#      echo probe | nc -u -w1 51.195.252.97 49170
#    then on the VPS:
journalctl -k --since -5min | grep 'DPT=49170'      # a "[UFW BLOCK] IN=<public interface> ... DPT=49170" line
iptables -S ufw-user-input | grep -c 4916            # 0: no rule mentions the relay range
```

2. A relayed call works: put the phone on a network that blocks UDP (or a laptop with outgoing UDP blocked), join the test
room, and in Chrome on the laptop open `chrome://webrtc-internals`: the phone's selected candidate pair is `relay`
(`$TURN_HOST`, TLS). `./jitsi.sh logs coturn --since 5m` shows the allocation.
3. Only if step 2 fails **and** `journalctl -k --since -5min | grep 'IN=br-jitsi.*DPT=491[6-9]'` shows blocked lines, add
this one rule (it matches only packets arriving on the Jitsi Docker interface, which no outside host can send on) and
retry: `ufw allow in on br-jitsi to 51.195.252.97 port 49160:49200 proto udp comment 'EduLabs class: relay, Jitsi network only'`.

## 9a. Change an `infra/jitsi` file on the running server

The server's copy of this repo's `infra/jitsi/` is `/opt/jitsi/edulabs`; the web files Jitsi reads are installed from it into
`/srv/jitsi/cfg/web` (step 5). The web container copies that folder into `/run/web/config/` when it starts and **generates** the
running `config.js` (upstream's defaults + `custom-config.js`) and `interface_config.js` (upstream's + `custom-interface_config.js`)
there; nginx serves those two generated files. Never edit `/run/web/config` by hand except as below. After any change, check that the
server copy is the Git copy: `sha256sum /opt/jitsi/edulabs/web/*.js /srv/jitsi/cfg/web/custom-*.js` against `sha256sum infra/jitsi/web/*.js`
in the deployed commit. The first line below replaces `/opt/jitsi/edulabs` entirely: move any backup kept inside it first (the
2026-11-28 live edits kept backups on the server), e.g. to `/root/`.

```bash
cd /opt/jitsi && rm -rf /opt/jitsi/edulabs && cp -r "$EDULABS_SRC/infra/jitsi" /opt/jitsi/edulabs && chmod 0755 /opt/jitsi/edulabs/*.sh && cd /opt/jitsi/edulabs
CFG=/srv/jitsi/cfg
install -m 0644 web/custom-config.js           $CFG/web/custom-config.js
install -m 0644 web/custom-interface_config.js $CFG/web/custom-interface_config.js
```

**With a restart** (simplest; outside class hours: everyone in a class reconnects): `./jitsi.sh restart web`, then
`curl -s http://127.0.0.1:8000/config.js | tail -n 2` and `curl -s http://127.0.0.1:8000/interface_config.js | tail -n 2` show the new last
lines. **Without a restart** (nobody is disconnected; people get the change the next time they open the class): regenerate the two files
inside the running container the way its start script does (read from the stable-11248-3 image's `/etc/s6-overlay/scripts/config`; not yet
run on the VPS), then check the same two `curl` lines:

```bash
docker exec "$(./jitsi.sh ps -q web)" bash -c 'set -e; cd /run/web/config
  cp /config/custom-config.js /config/custom-interface_config.js .
  : "${XMPP_HIDDEN_DOMAIN:=$XMPP_RECORDER_DOMAIN}"; export XMPP_HIDDEN_DOMAIN
  { tpl /defaults/system-config.js; tpl /defaults/settings-config.js; cat custom-config.js; } > config.js.new
  cat /defaults/interface_config.js custom-interface_config.js > interface_config.js.new
  mv config.js.new config.js; mv interface_config.js.new interface_config.js'
```

A change to `jitsi.env` or `compose.override.yml` always needs `./jitsi.sh check && ./jitsi.sh up` (it re-creates the containers whose
settings changed).

**Applying live class track 1 (2026-11-28, `claude/fix-live-class-01`)** on a server that already has the two web lines:

```bash
# copy infra/jitsi and the two web files as above (their sha256 must equal the Git copies), then the two env changes:
grep -q '^JICOFO_ENABLE_HEALTH_CHECKS=' /etc/edulabs/jitsi.env || echo 'JICOFO_ENABLE_HEALTH_CHECKS=1' >> /etc/edulabs/jitsi.env
sed -i 's/^TOOLBAR_BUTTONS=.*/TOOLBAR_BUTTONS=microphone,camera,chat,raisehand,participants-pane,fullscreen,settings,hangup/' /etc/edulabs/jitsi.env
stat -c '%U:%G %a' /etc/edulabs/jitsi.env           # root:root 600
grep -E '^(JICOFO_ENABLE_HEALTH_CHECKS|TOOLBAR_BUTTONS)=' /etc/edulabs/jitsi.env
./jitsi.sh check && ./jitsi.sh up                    # outside class hours: re-creates jicofo and web
./jitsi.sh health                                    # 9 lines, then "health: OK, 9 of 9 checks passed"
```

## 10. Connect EduLabs (only after the EduLabs part is approved and deployed)

EduLabs needs four settings in its own protected web env (`/etc/edulabs/web.env`, root 0600). With any of them missing,
"Start class" and "Join" are hidden and "Own link" Groups keep working.

```bash
python3 -I - <<'PY'
import os
src = dict(l.rstrip("\n").split("=", 1) for l in open("/etc/edulabs/jitsi.env", encoding="utf-8") if "=" in l and not l.startswith("#"))
add = {"LIVE_CLASS_PROVIDER": "jitsi", "LIVE_CLASS_URL": src["PUBLIC_URL"],
       "LIVE_CLASS_APP_ID": src["JWT_APP_ID"], "LIVE_CLASS_SECRET": src["JWT_APP_SECRET"]}
p = "/etc/edulabs/web.env"
lines = [l for l in open(p, encoding="utf-8").read().splitlines() if l.split("=", 1)[0] not in add]
lines += [f"{k}={v}" for k, v in add.items()]
fd = os.open(p + ".new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f: f.write("\n".join(lines) + "\n")
os.replace(p + ".new", p)
print("LIVE_CLASS_* written to", p)
PY
grep -E '^LIVE_CLASS_(PROVIDER|URL|APP_ID)=' /etc/edulabs/web.env      # the secret is not printed
```

Then redeploy EduLabs the usual way (`infra/deploy.sh`). EduLabs sends no Content-Security-Policy or Permissions-Policy on
its pages today, so its class page can frame `$MEET_HOST` (the frame asks for camera, microphone, screen sharing and
fullscreen); if either header is added later, it must allow that.

**Class audio and video quality** (owner, 2026-11-28: "the best stream quality and audio quality possible"; set in
`infra/jitsi/web/custom-config.js`, the same bytes as the server file). Simulcast/SVC stays on: a weak connection gets a **smaller picture,
never none**. (Single stream, `config.disableSimulcast`, was tried in a real class and reverted: with no smaller copy to send, students on a
weak link got "video turned off to save bandwidth".)

- **Audio:** `config.enableOpusRed = true` sends each voice packet twice (Opus RED, in browsers that support it), and
  `audioQuality.opusMaxAverageBitrate = 48000` gives a clearer mono voice (upstream keeps `stereo: false`). Robotic or choppy voice is packet
  loss. A duplicate packet covers a lost one.
- **Video:** only the 720p ("high") layer gets more bits: VP8 2.5, VP9 2.0, AV1 1.8 Mbit/s (upstream 1.5, 1.2, 1.0). A picture that blurs when
  the teacher moves is too few bits for 720p. The lower layers (180p/360p) and every other tier keep upstream's values, so weak connections
  still get a smaller picture.
- **The cost:** a student watching the teacher's 720p downloads up to about **2 Mbit/s (~0.9 GB per hour on mobile data)** when their
  connection allows it. On a slower link the bridge sends a lower layer.

What still matters most is the teacher. **Teach from Chrome or Edge, with about 3 Mbit/s of free upload** (the first class used 2.7 Mbit/s).
Sharing a screen (slides, a PDF, the EduLabs Board) needs far less, because a still page compresses to almost nothing. Chrome and Edge send
the camera as one layered stream (AV1/VP9 SVC; the pinned lib-jitsi-meet does this only for Chromium-based browsers newer than 112), and the
bridge gives every student the best layer their connection takes. Firefox and Safari send **three separate VP8 copies** (180p, 360p, 720p)
out of the same upload: in the first class from Firefox the 720p copy carried only ~0.5 Mbit/s. The class page tells staff on Firefox or
Safari "For the sharpest video when you teach, use Chrome or Edge." (it never blocks anyone). Staff whose upload stays weak for about
20 seconds are told that turning the camera off and sharing the screen stays sharp.

**The Board** (no server part): staff see "Open board" on the class page. It opens `/class/<session>/board`, an EduLabs page
with a white drawing area (pen, eraser, colours, pages, undo, save as picture), kept only in that browser. The teacher shares
that tab with Share screen, like a PDF; students only ever see it as video. The page answers 404 to anyone who cannot manage
the Group (the same check as the attendance list), and it never talks to Jitsi.

## 11. Logs

```bash
cd /opt/jitsi/edulabs
./jitsi.sh logs jvb --since 30m          # media: ICE failures, "stress"
./jitsi.sh logs prosody --since 30m      # tokens: "Token ... not allowed", "Error verifying token" = a bad or expired token
./jitsi.sh logs jicofo --since 30m       # who joined which room, bridge selection
./jitsi.sh logs web --since 30m
./jitsi.sh logs coturn --since 30m       # TURN allocations; "401" lines before success are normal (nonce)
./jitsi.sh logs -f jvb                    # follow live (Ctrl+C to stop)
```

The web container keeps no access log (`web/nginx-custom/edulabs.conf`), because meeting addresses carry the short-lived
token (`?jwt=` in the frame's address, `token=` on `/xmpp-websocket`), and its error log keeps only critical lines (a failed
proxied request is logged with its full address). Who joined which room is in the jicofo and bridge logs. Logs rotate at
3 x 10 MB per container; do not copy log lines into tickets or chats.

## 12. Load check during a class

```bash
cd /opt/jitsi/edulabs
watch -n 5 ./jitsi.sh stats              # CPU %, memory, network per container (Jitsi and EduLabs), and the bridge's
                                         # participants, bit rates (kbit/s) and stress level (keep it below 0.8)
vnstat -l -i "$(ip -4 route show default | awk '{print $5; exit}')"     # live bandwidth of the public interface (Ctrl+C)
uptime                                   # load average; above 4 means the CPUs are saturated
docker inspect -f '{{.Name}} restarts={{.RestartCount}} oom={{.State.OOMKilled}}' $(docker ps -aq)
```

**The first class's numbers** (2026-11-28, staging, measured on the bridge with `/debug?full=true`): the teacher on a PC, students on
Android phones (Firefox and Chrome); 3 people, one camera (the teacher's). Roles were right (teacher OWNER, students PARTICIPANT).

| | Measured |
| --- | --- |
| Whole VPS | ~2.5% CPU |
| Bridge (jvb), one camera on | ~5% of one core, 300 MB; stress level 0.03; ~0.55 Mbit/s out per viewer of the teacher's 720p |
| Bridge, cameras off | ~3% of one core, ~0.01 Mbit/s out |
| Teacher's PC upload (Firefox) | ~2.7 Mbit/s; VP8 simulcast 180p/360p/720p, the 720p layer ~0.5 Mbit/s, the 360p ~0.08 Mbit/s |
| Before the fix | with 3 people Jitsi switched to tile view by itself and each viewer asked for the teacher at 180p or 360p although the bridge estimated 4-6 Mbit/s to them; the phone cropped the 16:9 camera to a near-square (`VIDEO_LAYOUT_FIT` 'both') |
| After `disableTileView` + `VIDEO_LAYOUT_FIT = "nocrop"` | one large video; the phone received the teacher's camera at 720p30, ~540 kbit/s ("way better") |

**Student cameras are allowed** (owner, 2026-11-28): students still arrive with the camera and microphone off and may turn the camera on.
Each person receives at most 4 videos at a time (`config.channelLastN = 4`), so many cameras on do not mean many streams to each phone; a
student's large video stays the teacher (or what the teacher shares).

**Planned limits on this VPS until a load test proves otherwise** (owner, 2026-11-28; documented, not enforced by EduLabs):

- about **30 students per class with student cameras on**;
- about **50 students per class with only the teacher's camera** (note: `MAX_PARTICIPANTS=40` in `jitsi.env` still refuses the 41st
  person; raising it is a separate, reviewed change);
- **at most 2 classes at the same time**.

If the bridge's stress level stays above 0.8, or EduLabs pages slow down while a class runs, that is the signal to stop growing and move
classes to their own server. Write the next real classes' numbers (people, cameras on, bridge CPU, stress, Mbit/s) under this table.

## 13. Update safely (outside class hours)

```bash
cd /opt/jitsi/edulabs
OLD=$(git -C /opt/jitsi/docker-jitsi-meet describe --tags --exact-match); echo "now on $OLD"
tar -C /srv/jitsi -czf /root/jitsi-cfg-$(date +%F)-$OLD.tgz cfg       # back up generated config and state
cp -a /etc/edulabs/jitsi.env /root/jitsi.env.$OLD                        # back up settings (root only)
```

Then, for a new upstream tag `NEW` that has been out at least two weeks: read its release notes and the diff of
`env.example` and `docker-compose.yml` against `OLD` (and check the new release still lets the whiteboard be off); an update is a reviewed EduLabs change (new `PINNED`
in `jitsi.sh`, `JITSI_IMAGE_VERSION` in `jitsi.env.example`, this runbook). **If EduLabs' own web image is in use
(`JITSI_WEB_IMAGE` set), the new jitsi-meet tag moves with it in the same change** (`web-build/pin.env`, a new release and image: section
17). Until that image exists, comment out `JITSI_WEB_IMAGE` (upstream's web image of the new tag); `./jitsi.sh check` refuses an EduLabs image
whose stamp is not this folder's.
Then:

```bash
NEW=stable-XXXXX                                     # the reviewed tag
git -C /opt/jitsi/docker-jitsi-meet fetch --depth 1 origin tag "$NEW"
git -C /opt/jitsi/docker-jitsi-meet checkout -q "$NEW"
rm -rf /opt/jitsi/edulabs && cp -r "$EDULABS_SRC/infra/jitsi" /opt/jitsi/edulabs && chmod 0755 /opt/jitsi/edulabs/*.sh
sed -i "s/^JITSI_IMAGE_VERSION=.*/JITSI_IMAGE_VERSION=$NEW/" /etc/edulabs/jitsi.env
cd /opt/jitsi/edulabs && ./jitsi.sh check && ./jitsi.sh pull && ./jitsi.sh up && ./jitsi.sh health
./test-token.sh moderator                            # repeat the step 9 smoke test
```

## 14. Roll back

```bash
OLD=stable-11248-3                                   # the version that worked
git -C /opt/jitsi/docker-jitsi-meet fetch --depth 1 origin tag "$OLD"; git -C /opt/jitsi/docker-jitsi-meet checkout -q "$OLD"
cp -a /root/jitsi.env.$OLD /etc/edulabs/jitsi.env && chmod 0600 /etc/edulabs/jitsi.env
# restore the EduLabs infra/jitsi copy of that version (the EduLabs commit you deployed before), then:
cd /opt/jitsi/edulabs && ./jitsi.sh down
rm -rf /srv/jitsi/cfg && tar -C /srv/jitsi -xzf /root/jitsi-cfg-<date>-$OLD.tgz
./jitsi.sh up && ./jitsi.sh health
```

Jitsi keeps no class data (no recordings on the server, no accounts), so a rollback loses nothing but in-progress calls.

## 15. Stop Jitsi completely

```bash
cd /opt/jitsi/edulabs && ./jitsi.sh down                 # all Jitsi containers gone; EduLabs untouched
ufw delete allow 10000/udp; ufw delete allow 443/tcp; ufw delete allow 3478/udp
ufw status numbered        # if step 9.3's br-jitsi rule was added, delete it too (ufw delete <number>)
```

EduLabs side: remove the four `LIVE_CLASS_*` lines from `/etc/edulabs/web.env` and redeploy; Start class and Join disappear,
Own link Groups keep working. To remove everything: delete the `meet` public hostname from the tunnel and the `turn` DNS
record in Cloudflare, revoke the Cloudflare API token, `certbot delete --cert-name $TURN_HOST`, then
`rm -rf /opt/jitsi /srv/jitsi /etc/edulabs/jitsi /etc/edulabs/jitsi.env /etc/letsencrypt/cloudflare-turn.ini`.

## 16. Allow another EduLabs origin (production, later)

The meeting page may be framed only by the origins in `CSP_HEADER` (a space-separated list). To add production, append its
exact origin (https, host only, no path, no trailing slash) to that one line, check, and restart the web container. Nothing
else changes: the class tokens are not tied to an origin, and the new EduLabs deployment gets the same four `LIVE_CLASS_*`
settings as step 10.

```bash
NEW_ORIGIN=https://edulabs-eg.com                 # the production origin, exactly as students open it
python3 -I - "$NEW_ORIGIN" <<'PY'
import os, re, sys
new = sys.argv[1]
assert re.fullmatch(r"https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+", new), "not an exact https origin"
p = "/etc/edulabs/jitsi.env"
lines = open(p, encoding="utf-8").read().splitlines()
csp = [i for i, l in enumerate(lines) if l.startswith("CSP_HEADER=")]
assert len(csp) == 1, "expected exactly one CSP_HEADER line"
origins = lines[csp[0]].split("=", 1)[1].split()[1:]
if new not in origins: origins.append(new)
lines[csp[0]] = "CSP_HEADER=frame-ancestors " + " ".join(origins)
fd = os.open(p + ".new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as f: f.write("\n".join(lines) + "\n")
os.replace(p + ".new", p)
print(lines[csp[0]])
PY
cd /opt/jitsi/edulabs && ./jitsi.sh check && ./jitsi.sh up         # up re-creates the web container with the new header
curl -sI "https://$MEET_HOST/" | grep -i content-security            # both origins listed
```

To remove an origin, edit the same line by hand (keep `frame-ancestors` and at least one origin), then `./jitsi.sh check && ./jitsi.sh up`.

## 17. EduLabs' own web build (owner, 2026-11-28)

EduLabs keeps its changes to Jitsi's web app as **patch files on a pinned upstream** (`infra/jitsi/web-build/`; how it works, how to add a
patch: its README.md). They are built on a development PC into one release tarball, and on the VPS into a thin image. Patch 0001 is only a
build stamp. The EduLabs look (re-skin) comes later as further patches. **Nothing is built on the VPS but the image** (a `docker build` that
lays the tarball over the pinned base image already on the host; it downloads nothing).

**Switch the web container to EduLabs' image** (outside class hours; the release tarball and its `.sha256` come from the PC, built from the
same commit as this `/opt/jitsi/edulabs`):

```bash
cd /opt/jitsi/edulabs
S=$(./jitsi.sh web-stamp); echo "$S"                                   # must equal the stamp printed by the PC's build
cp /root/edulabs-jitsi-web-${S:0:12}.tar.gz /root/edulabs-jitsi-web-${S:0:12}.tar.gz.sha256 web-build/
(cd web-build && sha256sum -c edulabs-jitsi-web-${S:0:12}.tar.gz.sha256)
docker image inspect --format '{{.RepoDigests}}' ghcr.io/jitsi/web:stable-11248-3   # lists the pinned digest (pin.env BASE_IMAGE)
docker build --pull=false --build-arg RELEASE=edulabs-jitsi-web-${S:0:12}.tar.gz --build-arg EDULABS_WEB_STAMP=$S \
  -t localhost/edulabs-jitsi-web:${S:0:12} web-build
echo "JITSI_WEB_IMAGE=localhost/edulabs-jitsi-web:${S:0:12}" >> /etc/edulabs/jitsi.env
./jitsi.sh check && ./jitsi.sh up && ./jitsi.sh health                 # "web      build served -> EduLabs <S> (?v=9442-<S:0:12>)"
./test-token.sh moderator                                              # repeat the step 9 smoke test
```

`./jitsi.sh check` refuses an image that is not built on this host, has another name, or whose label stamp differs from this folder's,
and a patched image whose `index.html` does not load the app under the stamped version (`?v=<n>-<stamp12>`). A new build reaches every
browser at once, including those that opened a class before: the Dockerfile versions the app's URLs with the stamp (`web-build/version-urls.sh`;
JITSI-PATCHES-FIX-2, 2026-12-12), so nothing cached for a year under an older version is used. After a Dockerfile change, rebuild the image
with the same command even when the stamp is unchanged (the tag is the same; `docker build` replaces it).
The `localhost/` name means Docker can never pull it from a registry. `./jitsi.sh pull` skips it.

**Roll back to upstream's web image:** delete (or comment out) the `JITSI_WEB_IMAGE=` line in `/etc/edulabs/jitsi.env`, then
`./jitsi.sh check && ./jitsi.sh up && ./jitsi.sh health` (the health line says `upstream (no EduLabs stamp)`). Nothing else changes: the web
settings in `/srv/jitsi/cfg/web` are the same for both images.

**A new upstream tag:** the docker-jitsi-meet tag (section 13) and the jitsi-meet tag in `web-build/pin.env` always move together, in one
reviewed change. On the PC: change the pin, run the build, refresh any patch it names, and run the slow browser test. Then the steps
above with the new tarball. The full procedure: `infra/jitsi/web-build/README.md`, "Moving to a new upstream tag".

## What was not verified

Written on a development PC; nothing was run on the VPS or against Cloudflare. The /run fix (2026-11-15): the images' uid/gid
1000 was read from their own `/etc/passwd` and `/etc/group` on ghcr.io, and `docker compose config` (Compose v5.6.0) was run
on the PC against the pinned upstream file and this override; Docker Engine (29.x) accepting `uid=`/`gid=` on the tmpfs and the
containers then starting were not run there (step 8 checks both). Read from the sources of the pinned release
and of jitsi-meet / jicofo / excalidraw-backend master (2026-11-14): the published ports, the whiteboard backend's lack of token
checks (why it is not run), who may create a whiteboard, what the local-recording settings do, and that jicofo does not refuse
a screen share at source-add. Not verified: that the coturn image runs as uid 65534 (step 8 checks it), that
`token_affiliation` loads in this prosody image and makes only `moderator: true` tokens moderators (step 9 checks it), the relay
path's conntrack behaviour on this kernel and Docker (step 9 proves it), Cloudflare WebSocket behaviour for `/xmpp-websocket`,
and `/colibri-ws`, real bandwidth and CPU of a class, and phone behaviour on Egyptian mobile networks.
