#!/usr/bin/env bash
# Two checks the deploy runs before it starts anything (A7-06). Sourced by infra/deploy.sh; can also be run by hand:
#   infra/deploy-check.sh /etc/edulabs/deployment.env
# 1. The password-reset limit needs the real client address, and behind the Cloudflare Tunnel only one header carries it: cf-connecting-ip. Empty or missing means ONE shared
#    bucket for everybody (200 requests lock every user out), and x-forwarded-for would be worse (the tunnel's own address, the same for every visitor). So the deploy FAILS unless
#    PASSWORD_RESET_CLIENT_IP_HEADER is exactly cf-connecting-ip in the web environment file.
# 2. That header can be trusted only because the origin is reachable through the tunnel alone. Docker port publishing bypasses ufw, so a `ports:` line that listens on a public
#    address would let anyone forge the header. The deploy FAILS unless every published port of the rendered compose file is bound to 127.0.0.1 (HTTPS_BIND defaults to it).
# Names only: no value is printed except the header's name.
deploy_check_value(){ # file, name -> the last value of name in the env file (no export, no quotes handling beyond one pair)
  local line value=''
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line%$'\r'}
    [[ "$line" =~ ^[[:space:]]*"$2"[[:space:]]*=(.*)$ ]] || continue
    value=${BASH_REMATCH[1]}
  done < "$1"
  value=${value#"${value%%[![:space:]]*}"}; value=${value%"${value##*[![:space:]]}"}
  if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value=${BASH_REMATCH[1]}; fi
  printf '%s' "$value"
}
deploy_check_reset_header(){ # the deployment env file
  local web header
  web=$(deploy_check_value "$1" WEB_ENV_FILE)
  [[ -n "$web" ]] || web=${WEB_ENV_FILE:-}
  [[ -n "$web" && -r "$web" ]] || { echo "deploy check FAILED: the web environment file (WEB_ENV_FILE) is missing or unreadable"; return 1; }
  header=$(deploy_check_value "$web" PASSWORD_RESET_CLIENT_IP_HEADER | tr '[:upper:]' '[:lower:]')
  if [[ -z "$header" ]]; then echo 'deploy check FAILED: PASSWORD_RESET_CLIENT_IP_HEADER is empty or missing in the web environment file; set it to cf-connecting-ip (A7-06)'; return 1; fi
  if [[ "$header" != cf-connecting-ip ]]; then echo "deploy check FAILED: PASSWORD_RESET_CLIENT_IP_HEADER must be cf-connecting-ip behind the Cloudflare Tunnel (it is '$header'; x-forwarded-for would be the tunnel's own address for every visitor)"; return 1; fi
  echo 'deploy check ok: PASSWORD_RESET_CLIENT_IP_HEADER is cf-connecting-ip'
}
deploy_check_loopback_ports(){ # the deployment env file; reads the rendered compose file
  local rendered bad
  rendered=$(docker compose --env-file "$1" config) || { echo 'deploy check FAILED: the compose file does not render'; return 1; }
  bad=$(printf '%s\n' "$rendered" | awk '
    /^[[:space:]]*- mode:/ { host = "" }
    /^[[:space:]]*host_ip:/ { v = $2; gsub(/["\047]/, "", v); host = v }
    /^[[:space:]]*published:/ { seen++; if (host != "127.0.0.1") { n++ } host = "" }
    END { if (seen == 0) n++; print n + 0 }') # no published port found at all is read as "not understood": fail closed
  if [[ "$bad" != 0 ]]; then echo "deploy check FAILED: $bad published port(s) are not bound to 127.0.0.1 (HTTPS_BIND must stay 127.0.0.1; the origin is reachable through the Cloudflare Tunnel only)"; return 1; fi
  echo 'deploy check ok: every published port is bound to 127.0.0.1'
}
deploy_check_all(){ local status=0; deploy_check_reset_header "$1" || status=1; deploy_check_loopback_ports "$1" || status=1; return $status; }
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then set -uo pipefail; deploy_check_all "${1:?Usage: infra/deploy-check.sh /etc/edulabs/deployment.env}"; fi
