#!/bin/zsh
# TabbyCats sign-in funnel: anonymous counts per step and reason, from Analytics Engine (see src/funnel.ts).
# Usage: zsh scripts/funnel.sh [days]   (default 7). Uses the wrangler login on this machine.
TOKEN=$(grep -E '^oauth_token' ~/Library/Preferences/.wrangler/config/default.toml | sed -E 's/.*"(.*)".*/\1/')
DAYS=${1:-7}
curl -s "https://api.cloudflare.com/client/v4/accounts/70232bca15be556c80997d39d49a5afc/analytics_engine/sql" -H "Authorization: Bearer $TOKEN" \
  --data "SELECT blob1 AS step, blob2 AS why, SUM(_sample_interval) AS n FROM tabbycats_funnel WHERE timestamp > NOW() - INTERVAL '$DAYS' DAY GROUP BY step, why ORDER BY step, n DESC FORMAT TabSeparated"
