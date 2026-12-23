#!/usr/bin/env bash
# The one way the host tells a person that something needs them (A7-05). Sourced by infra/monitor.sh; can also be run by hand:
#   infra/alert.sh "subject" "text"
# Where it goes is chosen by the environment (in /etc/edulabs/monitor.env; names only here, never values):
#   a Matrix room            MATRIX_HOMESERVER_URL, MATRIX_ROOM_ID, MATRIX_ACCESS_TOKEN (a bot account's token; setup in docs/ai/MATRIX-ALERTS.md),
#                            optional ALERT_SERVER_NAME (default: the host name). With all three set, alerts go to Matrix and NOT by e-mail.
#   e-mail through Brevo     BREVO_API_KEY, ALERT_EMAIL_FROM, ALERT_EMAIL_TO (one address, or several separated by commas): used when Matrix is not set up
#   a generic webhook        ALERT_WEBHOOK_URL (https; the body is JSON with "text" and "content" (Slack, Mattermost, Discord style), "subject" and "source")
# With nothing set it only prints "alerts not configured" and nobody is told. The webhook can be set beside either.
# A secret is never put on a command line (curl reads it from a configuration given on standard input) and is never printed.
alert_matrix_ready(){ [[ -n "${MATRIX_HOMESERVER_URL:-}" && -n "${MATRIX_ROOM_ID:-}" && -n "${MATRIX_ACCESS_TOKEN:-}" ]]; }
alert_email_ready(){ [[ -n "${BREVO_API_KEY:-}" && -n "${ALERT_EMAIL_FROM:-}" && -n "${ALERT_EMAIL_TO:-}" ]]; }
alert_webhook_ready(){ [[ -n "${ALERT_WEBHOOK_URL:-}" ]]; }
alert_configured(){ alert_matrix_ready || alert_email_ready || alert_webhook_ready; }
alert_json(){ # a JSON string literal (with quotes) from the text in $1. Pure bash: no awk, because awks disagree on what "\\\\" means in a replacement.
  local s; s=$(printf '%s' "$1" | tr -d '\000-\010\013\014\016-\037'; printf x); s=${s%x}  # the x keeps every trailing newline through $( )
  s=${s%$'\n'}                                                                              # one trailing newline is dropped, as the awk version did
  s=${s//\\/\\\\}; s=${s//\"/\\\"}; s=${s//$'\t'/\\t}; s=${s//$'\n'/\\n}
  printf '"%s"' "$s"
}
alert_clean(){ [[ "$1" != *$'\n'* && "$1" != *'"'* && "$1" != *'\'* ]]; }
alert_send_email(){ # subject, text
  local key=$BREVO_API_KEY recipients='' address tmp status
  alert_clean "$key" && alert_clean "$ALERT_EMAIL_FROM" || { echo 'alert e-mail is not sent: a configured value has a quote, a backslash or a line break'; return 1; }
  local IFS=','
  for address in $ALERT_EMAIL_TO; do
    address=${address//[[:space:]]/}
    [[ "$address" =~ ^[^[:space:],\<\>\"\\]+@[^[:space:],\<\>\"\\]+$ ]] || { echo 'alert e-mail is not sent: ALERT_EMAIL_TO is not an address list'; return 1; }
    recipients+="${recipients:+,}{\"email\":\"$address\"}"
  done
  unset IFS
  tmp=$(mktemp) || return 1
  printf '{"sender":{"name":"EduLabs monitor","email":"%s"},"to":[%s],"subject":%s,"textContent":%s,"tags":["edulabs-alert"]}' "$ALERT_EMAIL_FROM" "$recipients" "$(alert_json "$1")" "$(alert_json "$2")" > "$tmp"
  printf 'url = "https://api.brevo.com/v3/smtp/email"\nheader = "api-key: %s"\nheader = "content-type: application/json"\nheader = "accept: application/json"\n' "$key" \
    | curl --silent --show-error --fail --max-time 10 --config - --request POST --data-binary @"$tmp" --output /dev/null
  status=$?; rm -f "$tmp"
  [[ $status -eq 0 ]] || echo "alert e-mail failed (curl exit $status)"
  return $status
}
alert_send_webhook(){ # subject, text
  local url=$ALERT_WEBHOOK_URL tmp status text
  alert_clean "$url" && [[ "$url" =~ ^https://[^[:space:]]+$ ]] || { echo 'alert webhook is not used: ALERT_WEBHOOK_URL must be an https URL without quotes or line breaks'; return 1; }
  text="$1"$'\n'"$2"; text=${text:0:1800}
  tmp=$(mktemp) || return 1
  printf '{"text":%s,"content":%s,"subject":%s,"source":"edulabs-monitor"}' "$(alert_json "$text")" "$(alert_json "$text")" "$(alert_json "$1")" > "$tmp"
  printf 'url = "%s"\nheader = "content-type: application/json"\n' "$url" \
    | curl --silent --show-error --fail --max-time 10 --config - --request POST --data-binary @"$tmp" --output /dev/null
  status=$?; rm -f "$tmp"
  [[ $status -eq 0 ]] || echo "alert webhook failed (curl exit $status)"
  return $status
}
alert_urlencode(){ # percent-encoding of $1, for one path segment
  local LC_ALL=C s=$1 i ch out=''
  for (( i=0; i<${#s}; i++ )); do
    ch=${s:i:1}
    if [[ "$ch" == [A-Za-z0-9._~-] ]]; then out+=$ch; else printf -v ch '%%%02X' "'$ch"; out+=$ch; fi
  done
  printf '%s' "$out"
}
# No temporary file: a full disk is one of the things this has to report. The token goes to curl on a file descriptor, the message on standard input.
alert_send_matrix(){ # subject, text
  local url=${MATRIX_HOMESERVER_URL%/} token=$MATRIX_ACCESS_TOKEN room=$MATRIX_ROOM_ID text status txn server
  alert_clean "$url" && [[ "$url" =~ ^(https://[^[:space:]]+|http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?(/[^[:space:]]*)?)$ ]] \
    || { echo 'Matrix alert is not sent: MATRIX_HOMESERVER_URL must be https (http only on this machine), without quotes or line breaks'; return 1; }
  alert_clean "$token" && [[ ! "$token" =~ [[:space:]] ]] || { echo 'Matrix alert is not sent: MATRIX_ACCESS_TOKEN has a space, a quote, a backslash or a line break'; return 1; }
  [[ "$room" == '!'* && ! "$room" =~ [[:space:]] ]] || { echo 'Matrix alert is not sent: MATRIX_ROOM_ID must be the internal room id (it starts with !), not an alias'; return 1; }
  server=${ALERT_SERVER_NAME:-$(hostname 2>/dev/null || uname -n)}
  text="$1"$'\n'"Server: $server"$'\n'"Time: $(date -u +'%Y-%m-%d %H:%M:%S UTC')"$'\n\n'"$2"; text=${text:0:4000}
  txn="edulabs-$(date +%s%N)-$$-$RANDOM"
  printf '{"msgtype":"m.text","body":%s}' "$(alert_json "$text")" \
    | curl --silent --show-error --fail --max-time 10 --config <(printf 'url = "%s"\nheader = "authorization: Bearer %s"\nheader = "content-type: application/json"\n' \
        "$url/_matrix/client/v3/rooms/$(alert_urlencode "$room")/send/m.room.message/$txn" "$token") --request PUT --data-binary @- --output /dev/null
  status=$?
  [[ $status -eq 0 ]] || echo "Matrix alert failed (curl exit $status)"
  return $status
}
# Returns 0 when at least one channel took it, 2 when no channel is configured, 1 when every configured channel failed.
alert_send(){
  local ok=1 tried=0
  if ! alert_configured; then echo "alerts not configured: $1"; return 2; fi
  if alert_matrix_ready;  then tried=1; alert_send_matrix "$1" "$2" && ok=0
  else
    [[ -z "${MATRIX_HOMESERVER_URL:-}${MATRIX_ROOM_ID:-}${MATRIX_ACCESS_TOKEN:-}" ]] || echo 'Matrix is only partly set up (all of MATRIX_HOMESERVER_URL, MATRIX_ROOM_ID and MATRIX_ACCESS_TOKEN are needed); it is not used'
    if alert_email_ready; then tried=1; alert_send_email "$1" "$2" && ok=0; fi
  fi
  if alert_webhook_ready; then tried=1; alert_send_webhook "$1" "$2" && ok=0; fi
  [[ $tried -eq 1 ]] && return $ok
  return 2
}
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  [[ $# -ge 1 ]] || { echo 'Usage: infra/alert.sh "subject" "text"'; exit 64; }
  alert_send "$1" "${2:-}"
fi
