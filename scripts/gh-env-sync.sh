#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 ]]; then
  echo "Usage: $0 <staging|production> <path-to-env-file> [owner/repo]" >&2
  exit 1
fi

ENV_NAME="$1"
ENV_FILE="$2"
REPO_ARG="${3:-}"

if [[ "$ENV_NAME" != "staging" && "$ENV_NAME" != "production" ]]; then
  echo "Error: environment must be 'staging' or 'production' (got '$ENV_NAME')." >&2
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Error: env file not found: $ENV_FILE" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SCHEMA_FILE="$ROOT_DIR/env.schema.json"

if [[ ! -f "$SCHEMA_FILE" ]]; then
  echo "Error: missing schema file at $SCHEMA_FILE" >&2
  exit 1
fi

for cmd in gh jq; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required command '$cmd' is not installed." >&2
    exit 1
  fi
done

gh auth status >/dev/null

if [[ -n "$REPO_ARG" ]]; then
  REPO="$REPO_ARG"
else
  REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
fi

echo "==> Provisioning GitHub Environment '$ENV_NAME' on $REPO..."
if [[ "$ENV_NAME" == "production" ]]; then
  gh api -X PUT "repos/${REPO}/environments/${ENV_NAME}" \
    -H "Accept: application/vnd.github+json" \
    --input - >/dev/null <<'JSON'
{
  "deployment_branch_policy": {
    "protected_branches": false,
    "custom_branch_policies": true
  }
}
JSON

  EXISTING_MAIN="$(gh api "repos/${REPO}/environments/${ENV_NAME}/deployment-branch-policies" \
    --jq '.branch_policies[]? | select(.name == "main") | .name' || true)"
  if [[ "$EXISTING_MAIN" != "main" ]]; then
    gh api -X POST "repos/${REPO}/environments/${ENV_NAME}/deployment-branch-policies" \
      -H "Accept: application/vnd.github+json" \
      -f name="main" >/dev/null
  fi
else
  gh api -X PUT "repos/${REPO}/environments/${ENV_NAME}" \
    -H "Accept: application/vnd.github+json" >/dev/null
fi

mapfile -t SECRET_KEYS < <(jq -r '(.deploySecrets + .runtimeSecrets)[]' "$SCHEMA_FILE")
mapfile -t VAR_KEYS < <(jq -r '.environmentVariables[]' "$SCHEMA_FILE")

is_in_list() {
  local needle="$1"
  shift
  local item
  for item in "$@"; do
    if [[ "$item" == "$needle" ]]; then
      return 0
    fi
  done
  return 1
}

trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

SYNCED_SECRETS=()
SYNCED_VARS=()
SKIPPED_EMPTY=()

while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
  line="$(trim "$raw_line")"
  [[ -z "$line" || "$line" == \#* ]] && continue

  if [[ "$line" == export\ * ]]; then
    line="$(trim "${line#export }")"
  fi

  if [[ "$line" != *=* ]]; then
    continue
  fi

  key="$(trim "${line%%=*}")"
  val="$(trim "${line#*=}")"

  # Strip matching surrounding single or double quotes.
  if [[ "$val" =~ ^\"(.*)\"$ ]]; then
    val="${BASH_REMATCH[1]}"
  elif [[ "$val" =~ ^\'(.*)\'$ ]]; then
    val="${BASH_REMATCH[1]}"
  fi

  if [[ -z "$val" ]]; then
    SKIPPED_EMPTY+=("$key")
    continue
  fi

  if is_in_list "$key" "${SECRET_KEYS[@]}"; then
    printf '%s' "$val" | gh secret set "$key" --env "$ENV_NAME" -R "$REPO"
    SYNCED_SECRETS+=("$key")
  elif is_in_list "$key" "${VAR_KEYS[@]}" || [[ "$key" == PUBLIC_* ]]; then
    gh variable set "$key" --env "$ENV_NAME" -R "$REPO" --body "$val"
    SYNCED_VARS+=("$key")
  else
    echo "Warning: skipping unrecognized key '$key' (add it to env.schema.json or prefix with PUBLIC_)." >&2
  fi
done < "$ENV_FILE"

echo ""
echo "Sync complete for $REPO ($ENV_NAME):"
echo "  Secrets set (${#SYNCED_SECRETS[@]}): ${SYNCED_SECRETS[*]:-none}"
echo "  Variables set (${#SYNCED_VARS[@]}): ${SYNCED_VARS[*]:-none}"
if [[ ${#SKIPPED_EMPTY[@]} -gt 0 ]]; then
  echo "  Skipped empty keys (${#SKIPPED_EMPTY[@]}): ${SKIPPED_EMPTY[*]}"
fi
