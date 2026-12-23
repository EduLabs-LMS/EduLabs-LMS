#!/usr/bin/env bash
# Run every five minutes by edulabs-monitor.timer. Looks at the app, the disk and (when it is expected) the notification worker; restarts the worker when Docker
# marks it unhealthy or its heartbeat is stale; tells a person through infra/alert.sh. It does not prove e-mail, remote TLS or database availability.
# Settings (names only; the values go in /etc/edulabs/monitor.env, read by the service):
#   EDULABS_WORKER_EXPECTED=true   set once the worker is installed: a missing or stopped worker is then a problem (default false: it is only reported as "not installed")
#   MATRIX_*, ALERT_*, BREVO_API_KEY  where alerts go (see infra/alert.sh); with none set the monitor says "alerts not configured"
#   ALERT_REPEAT_HOURS (6)         how long a problem that is still there waits before it is told again
#   WORKER_ALERT_PENDING_OLD (20)  push jobs that have waited over an hour before it counts as a backlog
set -uo pipefail
root=${EDULABS_ROOT:-/opt/edulabs/current}
deploy_env=${EDULABS_DEPLOY_ENV:-/etc/edulabs/deployment.env}
state_dir=${STATE_DIRECTORY:-${EDULABS_MONITOR_STATE:-/var/lib/edulabs-monitor}}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
cd "$root" || { echo "EduLabs directory $root is absent"; exit 1; }
# shellcheck source=infra/alert.sh
. "$here/alert.sh"
now=$(date +%s)
problems=()   # "key<TAB>text"
add(){ problems+=("$1"$'\t'"$2"); }
dk(){ if command -v timeout >/dev/null 2>&1; then timeout 30 docker "$@"; else docker "$@"; fi; }
compose(){ dk compose --env-file "$deploy_env" "$@"; }

# ---- the app and the disk (as before) ----
container=$(compose ps -q app 2>/dev/null | head -n1)
if [[ -z "$container" ]]; then add app-absent 'EduLabs app is absent'
elif [[ "$(dk inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null)" != healthy ]]; then add app-unhealthy 'EduLabs app is unhealthy'; fi
used=$(df -P "$root" | awk 'NR==2 {gsub(/%/,"",$5);print $5}')
[[ "${used:-100}" -lt 85 ]] || add disk "EduLabs disk usage is ${used}% (85% is the limit)"

# ---- the notification worker (A7-05) ----
worker=$(compose --profile notifications ps -q notification-worker 2>/dev/null | head -n1)
summary='worker: not installed (EDULABS_WORKER_EXPECTED is not true)'
if [[ -z "$worker" ]]; then
  if [[ "${EDULABS_WORKER_EXPECTED:-false}" == true ]]; then add worker-absent 'The notification worker container does not exist, and it is expected. Start it with the worker steps in docs/ai/fixes/TRACK-08a-worker-retention.md.'; summary='worker: MISSING'; fi
else
  wstate=$(dk inspect --format '{{.State.Status}}' "$worker" 2>/dev/null)
  whealth=$(dk inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$worker" 2>/dev/null)
  restarted=no
  if [[ "$wstate" != running ]]; then
    add worker-down "The notification worker is $wstate. The monitor started it again."
    dk start "$worker" >/dev/null 2>&1 && restarted=yes
  elif [[ "$whealth" == unhealthy ]]; then
    add worker-unhealthy 'The notification worker was unhealthy (no finished pass for three minutes). The monitor restarted it.'
    dk restart --time 30 "$worker" >/dev/null 2>&1 && restarted=yes
  fi
  beat=$(dk exec "$worker" cat /tmp/worker-heartbeat 2>/dev/null)
  age=-1
  if [[ "$beat" =~ ^[0-9]+$ ]]; then age=$(( now - beat / 1000 )); fi
  # A worker that started less than five minutes ago has had no time to finish a pass yet; it is not called stalled.
  started=$(dk inspect --format '{{.State.StartedAt}}' "$worker" 2>/dev/null); up=$(( now - $(date -d "$started" +%s 2>/dev/null || echo "$now") ))
  if [[ "$restarted" == no && "$wstate" == running && "$up" -gt 300 && ( "$age" -lt 0 || "$age" -gt 300 ) ]]; then
    add worker-stalled "The notification worker has not finished a pass for $([[ $age -lt 0 ]] && echo 'a long time' || echo "$age seconds"). The monitor restarted it."
    dk restart --time 30 "$worker" >/dev/null 2>&1 && restarted=yes
  fi
  statuses=$(dk exec "$worker" cat /tmp/worker-status.txt 2>/dev/null)
  stat(){ printf '%s\n' "$statuses" | awk -F= -v k="$1" '$1==k {print substr($0,length(k)+2); exit}'; }
  num(){ local v; v=$(stat "$1"); [[ "$v" =~ ^[0-9]+$ ]] && echo "$v" || echo 0; }
  if [[ -n "$statuses" ]]; then
    updated=$(num updated_at)
    if [[ "$updated" -gt 0 && $(( now - updated )) -gt 900 && "$restarted" == no ]]; then add worker-status-stale "The worker's status file is $(( now - updated )) seconds old."; fi
    if [[ "$(stat push_halted)" == 1 ]]; then add push-halted "The push provider refused the keys (HTTP $(stat push_halt_status)); push is paused until $(date -u -d "@$(num push_halt_until)" +%FT%TZ 2>/dev/null || stat push_halt_until). Check the VAPID keys and subject."; fi
    [[ "$(num consecutive_failures)" -lt 5 ]] || add worker-failing "The worker's last $(num consecutive_failures) passes failed (database unreachable, a lock, or a changed key)."
    [[ "$(num deliveries_pending_old)" -le "${WORKER_ALERT_PENDING_OLD:-20}" ]] || add deliveries-backlog "$(num deliveries_pending_old) push jobs have waited over an hour."
    [[ "$(num fanout_oldest_seconds)" -le 900 ]] || add fanout-stuck "A notification fan-out job has waited $(num fanout_oldest_seconds) seconds (the worker drains them every pass)."
    [[ "$(num retention_failures)" -lt 3 ]] || add retention-failing 'The weekly retention job failed three times in a row.'
    [[ "$(num storage_failures)" -lt 3 ]] || add storage-failing 'The Storage cleanup list or removal failed three times in a row.'
    summary="worker: $wstate${whealth:+, $whealth}, heartbeat ${age}s ago, mode $(stat mode), push jobs pending $(num deliveries_pending) (older than 1 h: $(num deliveries_pending_old)), failed $(num deliveries_failed), fan-out waiting $(num fanout_pending), retention last finished $(stat retention_last_finished), storage ($(stat storage_mode)) last finished $(stat storage_last_finished), storage orphans $(num storage_orphans), restarted by monitor: $restarted"
  else
    summary="worker: $wstate${whealth:+, $whealth}, heartbeat ${age}s ago, no status file yet, restarted by monitor: $restarted"
  fi
fi
echo "$summary"

# ---- tell a person once, then again only after ALERT_REPEAT_HOURS, and say when it is over; never more than one message per problem per hour ----
# The state file has one line per problem: key, when it was last in a message, and "open" (told, not yet said to be over) or "over".
mkdir -p "$state_dir" 2>/dev/null
state_file="$state_dir/alerts"
# The second place (memory, not disk) is used when the state directory cannot be written: a full disk must not mean a message every five minutes.
spare_file=${RUNTIME_DIRECTORY:+$RUNTIME_DIRECTORY/alerts}
read_file=$state_file
if [[ -n "$spare_file" && -f "$spare_file" ]]; then read_file=$spare_file; fi
hour=3600
repeat=$(( ${ALERT_REPEAT_HOURS:-6} * 3600 )); (( repeat >= hour )) || repeat=$hour
declare -A told=() flag=()
if [[ -f "$read_file" ]]; then
  while IFS=$'\t' read -r key last state; do
    [[ -n "$key" && "$last" =~ ^[0-9]+$ ]] || continue
    told[$key]=$last; flag[$key]=${state:-open}
  done < "$read_file"
fi
body=''; current=' '; due=()
for p in "${problems[@]+"${problems[@]}"}"; do
  key=${p%%$'\t'*}; text=${p#*$'\t'}
  current+="$key "
  echo "PROBLEM $key: $text"
  wait=$repeat; [[ "${flag[$key]:-}" != over ]] || wait=$hour
  if [[ -z "${told[$key]:-}" || $(( now - told[$key] )) -ge $wait ]]; then due+=("$key"); body+="- $key: $text"$'\n'; fi
done
if (( ${#due[@]} )); then
  alert_send "EduLabs needs attention (${#problems[@]} problem(s))" "$body$summary"; rc=$?
  # Told (or nobody is configured to be told): the time is written now. Every channel failed: nothing changes, so the next run tries again.
  if [[ $rc -ne 1 ]]; then for key in "${due[@]}"; do told[$key]=$now; flag[$key]=open; done; fi
fi
recovered=()
for key in "${!told[@]}"; do
  [[ "$current" != *" $key "* ]] || continue
  (( now - told[$key] >= hour )) || continue        # too soon after the last message about it: kept for a later run
  if [[ "${flag[$key]}" == over ]]; then unset "told[$key]" "flag[$key]"; else recovered+=("$key"); fi
done
if (( ${#recovered[@]} )); then
  alert_send "EduLabs recovered: ${recovered[*]}" "$summary"; rc=$?
  if [[ $rc -ne 1 ]]; then for key in "${recovered[@]}"; do told[$key]=$now; flag[$key]=over; done; fi
fi
keep=''
for key in "${!told[@]}"; do keep+="$key"$'\t'"${told[$key]}"$'\t'"${flag[$key]}"$'\n'; done
if { printf '%s' "$keep" > "$state_file.new" && mv -f "$state_file.new" "$state_file"; } 2>/dev/null; then
  [[ -z "$spare_file" ]] || rm -f "$spare_file"
else
  rm -f "$state_file.new" 2>/dev/null
  echo "the alert state could not be written to $state_dir"
  [[ -z "$spare_file" ]] || printf '%s' "$keep" > "$spare_file" 2>/dev/null
fi
if [[ ${#problems[@]} -gt 0 ]]; then exit 1; fi
echo 'EduLabs internal health and disk checks passed; this does not prove email, remote TLS or database availability.'
