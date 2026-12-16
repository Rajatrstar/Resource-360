#!/bin/bash
# Auto-sync: commit local changes and push them to the developer branch on GitHub.
# Run every 2 minutes by the launchd agent ~/Library/LaunchAgents/com.resource360.autosync.plist.
# It does nothing unless the developer branch is checked out and there are changes, and it never commits
# during a merge, rebase or conflict. Files ignored by .gitignore (backend/.env with the database password,
# node_modules, dist) are never committed.
#   Pause:  launchctl unload ~/Library/LaunchAgents/com.resource360.autosync.plist
#   Resume: launchctl load   ~/Library/LaunchAgents/com.resource360.autosync.plist
#   Log:    ~/Library/Logs/resource360-autosync.log

BRANCH="harjot-rstar"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO" || exit 0
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

[ "$(git branch --show-current)" = "$BRANCH" ] || exit 0
GITDIR="$(git rev-parse --git-dir)"
for f in MERGE_HEAD REBASE_HEAD CHERRY_PICK_HEAD rebase-merge rebase-apply index.lock; do
  [ -e "$GITDIR/$f" ] && { log "skipped: merge/rebase in progress ($f)"; exit 0; }
done
git diff --name-only --diff-filter=U | grep -q . && { log "skipped: unresolved conflicts"; exit 0; }

if [ -n "$(git status --porcelain)" ]; then
  git add -A
  # Never commit secrets, even if .gitignore were changed.
  git diff --cached --name-only | grep -E '(^|/)\.env($|\.)|\.pem$|\.key$|credentials' | grep -v '\.env\.example$' | while read -r f; do
    git reset -q -- "$f"; log "not committed (looks like a secret): $f"
  done
  if ! git diff --cached --quiet; then
    files="$(git diff --cached --name-only | head -5 | tr '\n' ' ')"
    git commit -q -m "Auto-save: $files" && log "committed: $files"
  fi
fi

# Push any local commits that are not on GitHub yet (auto-saves and manual commits alike).
if [ -n "$(git log --oneline "origin/$BRANCH..HEAD" 2>/dev/null)" ] || ! git rev-parse -q --verify "origin/$BRANCH" >/dev/null; then
  if git push -q origin "$BRANCH" 2>&1; then log "pushed to origin/$BRANCH"; else log "push failed (will retry)"; fi
fi
