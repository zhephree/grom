// Pluggable AI agent/harness — the command autofix spawns in a worktree.
// Config value is either a preset key / bare command string, or an object:
//   { command: "claude", args: ["-p", "{prompt}"], cwd: "{worktree}" }

import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

export const AGENT_PRESETS = {
  opencode: {
    label: 'opencode',
    command: 'opencode',
    args: ['run', '--auto', '--title', '{title}', '{prompt}', '{worktree}'],
    // worktree is passed as a positional arg, so no cwd — keeps legacy behavior
    cwd: '',
  },
  claude: {
    label: 'Claude Code',
    command: 'claude',
    args: ['-p', '--dangerously-skip-permissions', '{prompt}'],
    cwd: '{worktree}',
  },
  codex: {
    label: 'Codex CLI',
    command: 'codex',
    args: ['exec', '--sandbox', 'workspace-write', '{prompt}'],
    cwd: '{worktree}',
  },
  aider: {
    label: 'Aider',
    command: 'aider',
    args: ['--message', '{prompt}', '--yes'],
    cwd: '{worktree}',
  },
  gemini: {
    label: 'Gemini CLI',
    command: 'gemini',
    args: ['-p', '--yolo', '{prompt}'],
    cwd: '{worktree}',
  },
  cursor: {
    label: 'Cursor Agent',
    command: 'cursor-agent',
    args: ['-p', '--force', '{prompt}'],
    cwd: '{worktree}',
  },
};

export const AGENT_PLACEHOLDERS = ['{title}', '{prompt}', '{worktree}', '{bugId}', '{repo}', '{issueId}', '{model}'];

// short human descriptions, shown next to each placeholder in the config UI
export const AGENT_PLACEHOLDER_HELP = {
  '{prompt}': 'the fix instructions (big — contains the bug report)',
  '{title}': 'job title, shown in logs',
  '{worktree}': 'absolute path to the worktree',
  '{bugId}': 'bug id',
  '{repo}': 'owner/repo',
  '{issueId}': 'linked issue id, empty if none',
  '{model}': 'model for scan (cheap model like haiku/mini)',
};

// same keys, scan-accurate descriptions (runner.mjs + verifier.mjs expand these vars)
export const SCAN_PLACEHOLDER_HELP = {
  '{prompt}': 'scan instructions for this chunk (category prompt + file contents)',
  '{title}': 'scan job title, e.g. scan doc-drift owner/repo chunk 1/4',
  '{worktree}': 'absolute path to the repo checkout',
  '{bugId}': 'synthetic scan id, e.g. scan-doc-drift (not a real bug)',
  '{repo}': 'owner/repo',
  '{issueId}': 'always empty for scan',
  '{model}': 'scan.model (cheap model like haiku/mini)',
};

function presetForCommand(command) {
  return Object.values(AGENT_PRESETS).find(p => p.command === command) || null;
}

export function getDefaultAgentArgs(command) {
  const preset = presetForCommand(command);
  if (preset) return [...preset.args];
  // unknown command — minimal generic invocation the user can edit
  return ['{prompt}'];
}

/**
 * Resolve the effective agent for a repo.
 * Precedence: per-repo agent > defaults.agent > opencode preset.
 * @param {string} repoFullName
 * @param {{repos?:Object, defaults?:Object}} config
 */
export function getAgentConfig(repoFullName, config) {
  const perRepo = config?.repos?.[repoFullName];
  const defaults = config?.defaults || {};
  let raw = perRepo?.agent ?? defaults.agent ?? 'opencode';

  // string form: preset key, bare command, or legacy "opencode"
  if (typeof raw === 'string') {
    const preset = AGENT_PRESETS[raw];
    if (preset) {
      return { name: raw, command: preset.command, args: [...preset.args], cwd: preset.cwd || '' };
    }
    return {
      name: null,
      command: raw,
      args: getDefaultAgentArgs(raw),
      cwd: raw === 'opencode' ? '' : '{worktree}',
    };
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('agent config must be a preset name, a command string, or {command, args, cwd}');
  }
  const command = String(raw.command || 'opencode');
  const preset = presetForCommand(command);
  const args = Array.isArray(raw.args) ? raw.args.map(String) : (preset ? [...preset.args] : getDefaultAgentArgs(command));
  const cwd = typeof raw.cwd === 'string' ? raw.cwd : (preset?.cwd || '{worktree}');
  return { name: null, command, args, cwd };
}

function expand(value, vars) {
  return String(value).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
}

/**
 * Expand placeholders in args/cwd for spawning.
 * Unknown placeholders are left verbatim so typos are visible in the log.
 */
export function buildAgentInvocation(agent, vars) {
  return {
    command: agent.command,
    args: (agent.args || []).map(a => expand(a, vars)),
    cwd: agent.cwd ? expand(agent.cwd, vars) : '',
  };
}

/**
 * If scan model is set, ensure preset agents get --model {model}.
 * For custom agents we only inject if they already use {model} placeholder.
 * Returns a new agent object (does not mutate input).
 */
export function withScanModel(agent, model) {
  if (!model || typeof model !== 'string' || !model.trim()) return agent;
  // if args already contain {model}, caller will expand via buildAgentInvocation — no injection needed
  if (agent.args && agent.args.some(a => a.includes('{model}'))) return agent;
  const knownCommands = new Set(['claude', 'codex', 'gemini', 'aider', 'cursor-agent', 'opencode']);
  // also handle preset command names that map to these (opencode preset uses command 'opencode')
  if (!knownCommands.has(agent.command)) return agent;
  // don't duplicate if --model already present
  if (agent.args && agent.args.some(a => a === '--model' || a.startsWith('--model='))) return agent;
  const args = [...(agent.args || [])];
  // flags must precede the prompt/worktree positionals — appending after them
  // makes the CLI treat --model as message text (seen with `opencode run`).
  const promptIdx = args.findIndex(a => typeof a === 'string' && a.includes('{prompt}'));
  if (promptIdx !== -1) args.splice(promptIdx, 0, '--model', '{model}');
  else {
    const runIdx = args.indexOf('run');
    if (runIdx !== -1) args.splice(runIdx + 1, 0, '--model', '{model}');
    else args.push('--model', '{model}');
  }
  return { ...agent, args };
}

/**
 * One-shot variant for pr/issue-generate: same --model injection as
 * withScanModel, but strips '--auto' for opencode so a template-fill doesn't
 * pay for the agentic loop. Non-opencode agents returned with model only.
 */
export function withOneShotModel(agent, model) {
	const withModel = withScanModel(agent, model);
	if (withModel?.command !== 'opencode') return withModel;
	const args = (withModel.args || []).filter(a => a !== '--auto');
	return { ...withModel, args };
}

/**
 * Ephemeral opencode sessions for automated scans (issue #112).
 * `opencode run` creates a session per invocation, and every scan chunk was
 * showing up in the user's `opencode session list` / TUI. By passing an
 * explicit `--session <id>` we control the id up front, then delete it after
 * the run so automated scans never pollute the session list.
 * Only applies to `opencode`; other agents are returned untouched.
 */

export function generateOpencodeSessionId() {
  return 'ses_' + crypto.randomBytes(12).toString('hex');
}

export function isOpencodeAgent(agent) {
  return agent?.command === 'opencode';
}

export function isFreeModelId(model) {
  return typeof model === 'string' && /-free$/i.test(model.trim());
}

export function agentHasSessionFlag(agent) {
  const args = agent?.args || [];
  return args.some(a => {
    if (typeof a !== 'string') return false;
    if (a === '--session' || a === '-s') return true;
    if (a.startsWith('--session=')) return true;
    if (a.includes('{session}')) return true;
    return false;
  });
}

/**
 * Inject `--session <id>` for opencode agents. Returns { agent, sessionId }.
 * sessionId is null when injection was skipped (non-opencode, or the user
 * already set their own --session flag — theirs wins). Never mutates input.
 */
export function withEphemeralSession(agent, sessionId, opts = {}) {
  if (!isOpencodeAgent(agent)) return { agent, sessionId: null };
  if (agentHasSessionFlag(agent)) return { agent, sessionId: null };
  if (isFreeModelId(opts.model)) return { agent, sessionId: null };
  const id = (typeof sessionId === 'string' && sessionId.trim()) ? sessionId.trim() : generateOpencodeSessionId();
  const args = [...(agent.args || [])];
  // flags must precede message/directory positionals — insert right after 'run'
  const runIdx = args.indexOf('run');
  if (runIdx !== -1) args.splice(runIdx + 1, 0, '--session', id);
  else args.unshift('--session', id);
  return { agent: { ...agent, args }, sessionId: id };
}

/**
 * Best-effort `opencode session delete <id>`. Never throws — a failed cleanup
 * must not fail the scan. Returns { ok:true } or { ok:false, error }.
 */
export function deleteOpencodeSession(sessionId, opts = {}) {
  if (!sessionId || typeof sessionId !== 'string') return Promise.resolve({ ok: false, skipped: true });
  const command = opts.command || 'opencode';
  const cwd = opts.cwd || undefined;
  const timeout = opts.timeout ?? 15000;
  return new Promise((resolve) => {
    execFile(command, ['session', 'delete', sessionId], { timeout, cwd }, (err) => {
      if (err) resolve({ ok: false, error: err.message });
      else resolve({ ok: true });
    });
  });
}
