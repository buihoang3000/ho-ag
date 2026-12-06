// Shared helpers for the ho-ag guard hooks.
// Hook contract (Claude Code PreToolUse): the hook reads JSON on stdin;
// exit 0 = allow, exit 2 = block (stderr is shown to Claude as the reason).
import { readFileSync } from 'node:fs';

export const HANDOFF =
  'Do not rewrite the command to get around this guard. If it is really needed, ' +
  'show the user the exact command and what it does, and ask them to run it themselves.';

export function block(reason, { handoff = true } = {}) {
  process.stderr.write(`BLOCKED by ho-ag guard: ${reason}${handoff ? ' ' + HANDOFF : ''}\n`);
  process.exit(2);
}

// Fail closed: input we cannot parse is blocked, never silently allowed.
export function readInput() {
  try {
    return JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    block('the guard hook could not parse its input.', { handoff: false });
  }
}

// Placeholder templates stay readable and editable; they must hold fake values only.
const DOTENV_TEMPLATE = /^\.env\.(example|sample|template|dist)$/;

// Returns a reason string when the path looks like secret material, else null.
export function secretReason(rawPath) {
  const p = String(rawPath).replace(/^['"]+|['"),;]+$/g, '');
  const base = p.split('/').pop();
  if (/^\.env/.test(base) && !DOTENV_TEMPLATE.test(base)) {
    return `"${p}" is a dotenv file (only .env.example/.sample/.template/.dist are allowed).`;
  }
  if (/\.(pem|key|p12|pfx|jks|keystore)$/i.test(base)) return `"${p}" looks like a key or certificate file.`;
  if (/^id_(rsa|ecdsa|ed25519|dsa)(\.pub)?$/.test(base)) return `"${p}" is an SSH key.`;
  if (base === 'credentials.json' || base === '.npmrc' || base === '.pgpass' || base === '.netrc') {
    return `"${p}" usually holds credentials.`;
  }
  if (/(^|\/)\.(ssh|aws|kube|gnupg)(\/|$)/.test(p)) return `"${p}" is inside a credentials folder.`;
  if (/(^|\/)secrets(\/|$)/.test(p)) return `"${p}" is inside a secrets folder.`;
  return null;
}

// The guard layer itself: the agent must not be able to switch it off.
export function isGuardFile(rawPath) {
  return /(^|\/)\.claude\/(hooks\/|settings(\.local)?\.json$)/.test(String(rawPath));
}
