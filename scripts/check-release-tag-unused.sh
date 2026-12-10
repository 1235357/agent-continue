#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${GH_TOKEN:-${GITHUB_TOKEN:-}}" ]]; then
  printf '%s\n' 'Authenticated release lookup is required to see draft releases.' >&2
  exit 1
fi

# Tag-specific lookups omit drafts. List all pages under the release job token.
if ! existing="$(gh api --paginate "repos/${GH_REPO:?}/releases?per_page=100" --jq '.[].tag_name')"; then
  printf '%s\n' 'Could not verify that this release tag is unused; no release was created.' >&2
  exit 1
fi

while IFS= read -r tag; do
  if [[ "$tag" == "${RELEASE_TAG:?}" ]]; then
    printf '%s\n' 'Existing release or draft must be reconciled without replacing its assets.' >&2
    exit 1
  fi
done <<< "$existing"
