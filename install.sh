#!/usr/bin/env bash
# Install the ho-ag Claude Code baseline into a target repository.
#
#   ./install.sh [--dry-run] [-y] [--sandbox] <target-repo>
#
# Copies src/ into the target as CLAUDE.md, AGENTS.md and .claude/, adds the ho-ag lines to
# .gitignore and stamps .claude/ho-ag-version. An existing file that differs is backed up to
# <file>.bak before it is overwritten; identical files are left alone, so re-running is safe.
# Files of your own under .claude/ (other skills, agents, rules) are never touched.
# Written for bash 3.2 (macOS default): no associative arrays, no GNU-only flags.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/src"
VERSION="$(cat "$HERE/VERSION" 2>/dev/null || echo unknown)"

DRY_RUN=0
YES=0
SANDBOX=0
TARGET=""

usage() {
  echo "Usage: $0 [--dry-run] [-y] [--sandbox] <target-repo>"
  echo "  --dry-run  show what would change, write nothing"
  echo "  -y         do not ask for confirmation"
  echo "  --sandbox  also turn on Claude Code's Bash sandbox for this project, with the guard layer"
  echo "             read-only (.claude/settings.local.json, this machine only)"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    -y|--yes) YES=1 ;;
    --sandbox) SANDBOX=1 ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
    *) [ -z "$TARGET" ] || { echo "Only one target allowed." >&2; exit 1; }; TARGET="$1" ;;
  esac
  shift
done

[ -n "$TARGET" ] || { usage >&2; exit 1; }
[ -d "$TARGET" ] || { echo "Target is not a directory: $TARGET" >&2; exit 1; }
TARGET="$(cd "$TARGET" && pwd)"
[ -f "$SRC/CLAUDE.md" ] || { echo "Cannot find $SRC/CLAUDE.md — run install.sh from the ho-ag folder." >&2; exit 1; }

say()  { printf '%s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }

# --- Preflight -------------------------------------------------------------------------------
if ! git -C "$TARGET" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  warn "$TARGET is not a git repository. The files are meant to be committed; run 'git init' first if you want that."
fi
if ! command -v node >/dev/null 2>&1; then
  warn "Node.js not found. The guard hooks need it: without node, Claude Code will block every Bash and file tool call in this repo until you install it."
fi

say "ho-ag $VERSION → $TARGET"
[ $DRY_RUN -eq 1 ] && say "(dry run: nothing will be written)"
# --sandbox merges into .claude/settings.local.json: refuse before copying anything if that file
# cannot be read, so the install does not stop half way.
if [ $SANDBOX -eq 1 ]; then
  node "$HERE/scripts/merge-sandbox.mjs" --dry-run "$TARGET" >/dev/null || exit 1
fi

if [ $DRY_RUN -eq 0 ] && [ $YES -eq 0 ]; then
  if [ -t 0 ]; then
    printf 'Install? Existing files that differ are backed up to .bak first. [y/N] '
    read -r answer
    case "$answer" in y|Y|yes|YES) ;; *) say "Aborted."; exit 1 ;; esac
  else
    echo "No terminal to confirm in. Re-run with -y to install without asking." >&2
    exit 1
  fi
fi

# --- Copy files ------------------------------------------------------------------------------
added=0; updated=0; same=0

# install_file <source> <relative destination>
MANAGED=""   # every path ho-ag owns in the target, written to .claude/ho-ag-manifest

install_file() {
  local src="$1" rel="$2" dest="$TARGET/$2"
  MANAGED="$MANAGED$rel
"
  if [ -f "$dest" ] && cmp -s "$src" "$dest"; then
    same=$((same + 1)); return
  fi
  if [ -f "$dest" ]; then
    say "  update  $rel   (old copy → $rel.bak)"
    updated=$((updated + 1))
    if [ $DRY_RUN -eq 0 ]; then cp -p "$dest" "$dest.bak"; fi
  else
    say "  add     $rel"
    added=$((added + 1))
  fi
  if [ $DRY_RUN -eq 0 ]; then
    mkdir -p "$(dirname "$dest")"
    cp "$src" "$dest"
  fi
}

install_file "$SRC/CLAUDE.md" "CLAUDE.md"
# AGENTS.md is shared with other tools (e.g. `next dev` adds its own blocks), so ho-ag owns
# only the part between its markers; the rest of the file is kept.
if command -v node >/dev/null 2>&1; then
  merge_args=""
  [ $DRY_RUN -eq 1 ] && merge_args="--dry-run"
  result=$(node "$HERE/scripts/merge-block.mjs" $merge_args "$TARGET/AGENTS.md" "$SRC/AGENTS.md" "$HERE"/legacy/AGENTS-*.md 2>&1) || true
  case "$result" in
    added)     say "  add     AGENTS.md (ho-ag block)"; added=$((added + 1)) ;;
    updated)   say "  update  AGENTS.md (ho-ag block only; the rest of the file is kept)"; updated=$((updated + 1)) ;;
    migrated)  say "  update  AGENTS.md (old ho-ag text → marked block; other content kept; old copy → AGENTS.md.bak)"; updated=$((updated + 1)) ;;
    prepended) say "  update  AGENTS.md (ho-ag block added on top; existing content kept; old copy → AGENTS.md.bak)"; updated=$((updated + 1)) ;;
    unchanged) same=$((same + 1)) ;;
    *) warn "AGENTS.md merge failed: $result" ;;
  esac
else
  warn "Node.js not found: AGENTS.md is copied whole instead of merged between markers."
  install_file "$SRC/AGENTS.md" "AGENTS.md"
fi
install_file "$SRC/settings.json" ".claude/settings.json"
install_file "$SRC/verify-commands.example" ".claude/verify-commands.example"

for dir in rules skills agents hooks scripts; do
  [ -d "$SRC/$dir" ] || continue
  # -print0 / read -d '' keeps file names with spaces intact.
  while IFS= read -r -d '' f; do
    rel="${f#"$SRC/$dir/"}"
    install_file "$f" ".claude/$dir/$rel"
  done < <(find "$SRC/$dir" -type f ! -name '.gitkeep' ! -name '.DS_Store' -print0 | sort -z)
done

# Files older ho-ag versions installed and this one no longer ships.
if command -v node >/dev/null 2>&1 && [ -f "$HERE/legacy/obsolete.json" ]; then
  obsolete_args=""
  [ $DRY_RUN -eq 1 ] && obsolete_args="--dry-run"
  obsolete=$(node "$HERE/scripts/remove-obsolete.mjs" $obsolete_args "$TARGET" "$HERE/legacy/obsolete.json" 2>&1) || true
  if [ -n "$obsolete" ]; then printf '%s\n' "$obsolete" | sed 's/^/  /'; fi
fi

if [ $DRY_RUN -eq 0 ] && [ -d "$TARGET/.claude/hooks" ]; then
  chmod +x "$TARGET"/.claude/hooks/*.mjs "$TARGET"/.claude/scripts/*.mjs 2>/dev/null || true
fi

# --- .gitignore ------------------------------------------------------------------------------
GITIGNORE="$TARGET/.gitignore"
IGNORE_LINES="CLAUDE.local.md
.claude/settings.local.json
CLAUDE.md.bak
AGENTS.md.bak
.claude/**/*.bak"

missing=""
while IFS= read -r line; do
  if [ ! -f "$GITIGNORE" ] || ! grep -qxF "$line" "$GITIGNORE"; then
    missing="$missing$line
"
  fi
done <<< "$IGNORE_LINES"

if [ -n "$missing" ]; then
  say "  gitignore  add: $(printf '%s' "$missing" | tr '\n' ' ')"
  if [ $DRY_RUN -eq 0 ]; then
    # Add a newline first if the file does not end with one, so lines are not glued together.
    if [ -s "$GITIGNORE" ] && [ -n "$(tail -c 1 "$GITIGNORE")" ]; then echo >> "$GITIGNORE"; fi
    { echo "# ho-ag (Claude Code baseline)"; printf '%s' "$missing"; } >> "$GITIGNORE"
  fi
fi

# --- .prettierignore ------------------------------------------------------------------------
# Prettier reformats markdown and would rewrite CLAUDE.md / AGENTS.md (it broke the report
# template once). Only when the project uses Prettier.
uses_prettier=0
for f in .prettierrc .prettierrc.json .prettierrc.yml .prettierrc.yaml .prettierrc.json5 \
         .prettierrc.js .prettierrc.cjs .prettierrc.mjs .prettierrc.toml \
         prettier.config.js prettier.config.cjs prettier.config.mjs prettier.config.ts; do
  [ -f "$TARGET/$f" ] && uses_prettier=1
done
if [ -f "$TARGET/package.json" ] && grep -q '"prettier"' "$TARGET/package.json"; then uses_prettier=1; fi

if [ $uses_prettier -eq 1 ]; then
  PRETTIERIGNORE="$TARGET/.prettierignore"
  pmissing=""
  for line in CLAUDE.md AGENTS.md .claude/; do
    if [ ! -f "$PRETTIERIGNORE" ] || ! grep -qxF "$line" "$PRETTIERIGNORE"; then
      pmissing="$pmissing$line
"
    fi
  done
  if [ -n "$pmissing" ]; then
    say "  prettierignore  add: $(printf '%s' "$pmissing" | tr '\n' ' ')"
    if [ $DRY_RUN -eq 0 ]; then
      if [ -s "$PRETTIERIGNORE" ] && [ -n "$(tail -c 1 "$PRETTIERIGNORE")" ]; then echo >> "$PRETTIERIGNORE"; fi
      { echo "# ho-ag (Claude Code baseline): keep agent instructions exactly as written"; printf '%s' "$pmissing"; } >> "$PRETTIERIGNORE"
    fi
  fi
fi

# --- Sandbox (opt-in) -------------------------------------------------------------------------
if [ $SANDBOX -eq 1 ]; then
  sandbox_args=""
  [ $DRY_RUN -eq 1 ] && sandbox_args="--dry-run"
  result="$(node "$HERE/scripts/merge-sandbox.mjs" $sandbox_args "$TARGET")" || exit 1
  say "  sandbox    .claude/settings.local.json: $result"
fi

# --- Version stamp and manifest -----------------------------------------------------------
# The manifest tells /ho-review which files are ho-ag's own tooling (reviewed separately and
# reported back to ho-ag, never fixed in the project). AGENTS.md: only the ho-ag block.
if [ $DRY_RUN -eq 0 ]; then
  mkdir -p "$TARGET/.claude"
  printf 'version=%s\n' "$VERSION" > "$TARGET/.claude/ho-ag-version"
  {
    echo "# Files managed by ho-ag $VERSION. Do not edit them here: fix ho-ag and reinstall."
    echo "# AGENTS.md: only the part between <!-- ho-ag:begin --> and <!-- ho-ag:end -->."
    { echo "AGENTS.md"; echo ".claude/ho-ag-version"; echo ".claude/ho-ag-manifest"; printf '%s' "$MANAGED"; } | sort -u
  } > "$TARGET/.claude/ho-ag-manifest"
fi

say ""
say "Done: $added added, $updated updated (backed up), $same unchanged."
if [ $DRY_RUN -eq 0 ]; then
  say "Next:"
  say "  - Review the changes:  git -C \"$TARGET\" status"
  [ $updated -gt 0 ] && say "  - Merge anything you still need from the .bak files, then delete them."
  say "  - Commit CLAUDE.md, AGENTS.md and .claude/ so every machine gets the same rules."
  say "  - Inside Claude Code, run /permissions and /hooks to confirm they loaded."
  if [ $SANDBOX -eq 1 ]; then
    say "  - Sandbox: run /sandbox in Claude Code and check the 'Writes denied' row. Builds that write"
    say "    outside the project (pnpm store, caches) or reach the network may need allowWrite or a"
    say "    domain approval; see https://code.claude.com/docs/en/sandbox-setup"
  fi
  if [ ! -f "$TARGET/.claude/verify-commands" ]; then
    say "  - Optional: turn on the verify-gate (Claude cannot finish while checks fail):"
    say "      cp .claude/verify-commands.example .claude/verify-commands   # then uncomment the checks"
  fi
fi
