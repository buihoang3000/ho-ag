#!/usr/bin/env node
// PreToolUse hook for the file tools (Read, Edit, MultiEdit, Write, NotebookEdit, Grep).
// 1. Blocks secret files (dotenv except templates, keys, credential folders).
//    settings.json deny globs cannot say ".env.* except .env.example", so that rule lives here.
// 2. Blocks the write tools on the guard layer (GUARD_SCOPE in guard-lib.mjs: hooks, scripts,
//    settings and the verify-gate's command list).
import { block, readInput, secretReason, isGuardFile, GUARD_SCOPE } from './guard-lib.mjs';

const input = readInput();
const tool = input?.tool_name ?? '';
const ti = input?.tool_input ?? {};

const paths = [ti.file_path, ti.path, ti.notebook_path, ti.glob].filter(
  (v) => typeof v === 'string' && v !== '',
);

for (const p of paths) {
  const reason = secretReason(p);
  if (reason) {
    block(`${tool} on secret material: ${reason} Refer to secrets by variable name only.`, { handoff: false });
  }
}

const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
if (WRITE_TOOLS.has(tool)) {
  for (const p of paths) {
    if (isGuardFile(p)) {
      block(`${tool} on the guard layer ("${p}"; protected: ${GUARD_SCOPE}). The user changes these: ` +
        'ho-ag files by editing ho-ag and reinstalling, .claude/verify-commands by hand.');
    }
  }
}

process.exit(0);
