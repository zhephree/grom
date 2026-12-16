// Classify background failures that need a human to fix them.
// Only definitive, non-retryable blockers belong here — merge conflicts,
// test failures, timeouts and transient network/rate-limit errors do not.

function clip(s, max = 180) {
  const v = String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length > max ? v.slice(0, max - 1) + '…' : v;
}

export function safeIdentifier(value, max = 160) {
  const v = String(value ?? '').replace(/[^A-Za-z0-9._:/@#+-]/g, '').trim();
  return v.length > max ? v.slice(0, max) : v;
}

function normalizeModel(s) {
  return String(s ?? '').trim();
}

function modelMatches(seen, configured) {
  const a = normalizeModel(seen);
  const b = normalizeModel(configured);
  if (!a || !b) return false;
  if (a === b) return true;
  return a.split('#')[0] === b.split('#')[0];
}

function effectiveModel(key, repo, config) {
  const perRepo = repo && config?.repos?.[repo]?.[key];
  if (typeof perRepo === 'string' && perRepo.trim()) {
    return { value: perRepo.trim(), scope: `repos[${repo}].${key}` };
  }
  const def = config?.defaults?.[key];
  if (typeof def === 'string' && def.trim()) {
    return { value: def.trim(), scope: `defaults.${key}` };
  }
  // pr/issue generation inherits autofixModel when their own key is unset.
  if (key === 'prGenerateModel' || key === 'issueGenerateModel') {
    const auto = effectiveModel('autofixModel', repo, config);
    if (auto) return auto;
  }
  return null;
}

function scanModelFor(repo, config) {
  if (!config) return null;
  const perRepo = repo && config?.repos?.[repo]?.scan?.model;
  if (perRepo !== undefined && perRepo !== null && String(perRepo).trim()) {
    return { value: String(perRepo).trim(), scope: `repos[${repo}].scan.model` };
  }
  const globalScan = config?.scan?.model;
  if (globalScan !== undefined && globalScan !== null && String(globalScan).trim()) {
    return { value: String(globalScan).trim(), scope: 'scan.model' };
  }
  return null;
}

function scanVerifierModel(repo, config) {
  if (!config) return null;
  const perRepo = repo && config?.repos?.[repo]?.scan?.verifierModel;
  if (perRepo !== undefined && perRepo !== null && String(perRepo).trim()) {
    return { value: String(perRepo).trim(), scope: `repos[${repo}].scan.verifierModel` };
  }
  const globalScan = config?.scan?.verifierModel;
  if (globalScan !== undefined && globalScan !== null && String(globalScan).trim()) {
    return { value: String(globalScan).trim(), scope: 'scan.verifierModel' };
  }
  return null;
}

const SETTINGS = [
  { key: 'autofixModel', label: 'autofix model', href: '/config/automation' },
  { key: 'scan.model', label: 'scan model', href: '/config/automation' },
  { key: 'prGenerateModel', label: 'PR draft model', href: '/config/automation' },
  { key: 'issueGenerateModel', label: 'issue draft model', href: '/config/automation' },
];

export function resolveModelSetting({ repo = null, config = null, model = null, source = null } = {}) {
  const candidates = [];
  for (const s of SETTINGS) {
    if (s.key === 'scan.model') {
      const m = scanModelFor(repo, config);
      if (m) candidates.push({ ...s, ...m });
    } else if (s.key === 'autofixModel') {
      const m = effectiveModel('autofixModel', repo, config);
      if (m) candidates.push({ ...s, ...m });
    } else if (s.key === 'prGenerateModel' || s.key === 'issueGenerateModel') {
      const m = effectiveModel(s.key, repo, config);
      if (m) candidates.push({ ...s, ...m });
    }
  }
  const verifier = scanVerifierModel(repo, config);
  const scanFallback = scanModelFor(repo, config);
  if (verifier) candidates.push({ key: 'scan.verifierModel', label: 'scan verifier model', href: '/config/automation', ...verifier });
  // source preference first when the model is ambiguous (inherited keys).
  const pref = source === 'autofix'
    ? ['autofixModel']
    : source === 'scan'
      ? ['scan.model', 'scan.verifierModel']
      : [];
  for (const p of pref) {
    const hit = candidates.find((c) => c.key === p && (!model || modelMatches(model, c.value)));
    if (hit) return { key: hit.key, label: hit.label, scope: hit.scope, href: hit.href, model: hit.value };
  }
  const matched = model ? candidates.find((c) => modelMatches(model, c.value)) : null;
  if (matched) return { key: matched.key, label: matched.label, scope: matched.scope, href: matched.href, model: matched.value };
  // No config match (or no config): best-effort from source + known model.
  if (source === 'autofix') {
    const m = effectiveModel('autofixModel', repo, config);
    return { key: 'autofixModel', label: 'autofix model', scope: m?.scope || 'defaults.autofixModel', href: '/config/automation', model: model || m?.value || null };
  }
  if (source === 'scan') {
    const m = scanFallback || verifier;
    return { key: 'scan.model', label: 'scan model', scope: m?.scope || 'scan.model', href: '/config/automation', model: model || m?.value || null };
  }
  if (source === 'pr-generate') {
    return { key: 'prGenerateModel', label: 'PR draft model', scope: 'defaults.prGenerateModel', href: '/config/automation', model: model || null };
  }
  if (source === 'issue-generate') {
    return { key: 'issueGenerateModel', label: 'issue draft model', scope: 'defaults.issueGenerateModel', href: '/config/automation', model: model || null };
  }
  return { key: 'model', label: 'model', scope: 'model', href: '/config/automation', model: model || null };
}

const MODEL_UNAVAILABLE_RES = [
  /model\s+unavailable\s*:?\s*([A-Za-z0-9._:/@#+-]+)?/i,
  /model_not_found/i,
  /unknown\s+model\s*:?\s*([A-Za-z0-9._:/@#+-]+)?/i,
  /model\s+['"`]?([A-Za-z0-9._:/@#+-]+)['"`]?\s+(?:is\s+)?(?:not\s+found|not\s+available|unavailable)/i,
  /invalid\s+model\s*:?\s*([A-Za-z0-9._:/@#+-]+)?/i,
];

const PROVIDER_AUTH_RE = /(?:invalid\s+api\s+key|missing\s+api\s+key|api[_\s-]?key\s+(?:is\s+)?(?:invalid|missing|expired|required)|bad\s+credentials|authentication\s+(?:failed|required)|auth(?:entication)?\s+failed|unauthori[sz]ed|not\s+logged\s+(?:in|into)|gh\s+auth\s+login|glab\s+auth\s+login|bkt\s+auth\s+login|provider_missing|cli\s+not\s+found|requires\s+the\s+\w+\s+cli|http\s*401\b|\bstatus\s*401\b|\b401\s+unauthori[sz]ed)/i;

const TRANSIENT_RE = /(?:rate\s*limit|\b429\b|timed?\s*out|timeout|econnreset|econnrefused|enotfound|network\s+error|overloaded|temporarily\s+unavailable|try\s+again|merge\s+conflict|conflict|test[s]?\s+failed|assertion|checks?\s+failed)/i;

function firstErrorText(err) {
  if (err == null) return '';
  if (typeof err === 'string') return err;
  const parts = [];
  if (err.code && !/^(?:E[A-Z]+|ERR_[A-Z_]+)$/.test(String(err.code))) parts.push(String(err.code));
  if (err.status) parts.push(String(err.status));
  if (err.message) parts.push(String(err.message));
  if (err.stderr) parts.push(String(err.stderr));
  return parts.join(' ');
}

function detectProvider(text) {
  if (/\b(?:gh|github)\b/i.test(text)) return 'github';
  if (/\b(?:glab|gitlab)\b/i.test(text)) return 'gitlab';
  if (/\b(?:bkt|bitbucket)\b/i.test(text)) return 'bitbucket';
  if (/\bforgejo\b/i.test(text)) return 'forgejo';
  if (/\bopencode\b/i.test(text)) return 'opencode';
  if (/\btypesafe\b/i.test(text)) return 'typesafe';
  return null;
}

export function classifyFailure(input = {}) {
  const { error = null, text: suppliedText = null, source = null, repo = null, model = null, config = null, provider = null } = input || {};
  const text = clip([firstErrorText(error), suppliedText == null ? '' : String(suppliedText)].filter(Boolean).join(' '), 4000);
  if (!text) return null;
  if (TRANSIENT_RE.test(text) && !/model\s+unavailable/i.test(text)) return null;

  for (const re of MODEL_UNAVAILABLE_RES) {
    const m = text.match(re);
    if (!m) continue;
    const seen = safeIdentifier(m[1] || model || '', 160);
    const ctx = resolveModelSetting({ repo, config, model: seen || model, source });
    const explicit = text.match(/model\s+unavailable\s*:?\s*([A-Za-z0-9._:/@#+-]+)/i);
    const resolvedModel = safeIdentifier((explicit && explicit[1]) || model || ctx.model || '', 160) || null;
    const label = ctx.label || 'model';
    const targetRepo = repo ? safeIdentifier(repo, 120) : null;
    return {
      category: 'model_unavailable',
      title: 'Model unavailable',
      message: `The configured ${label}${resolvedModel ? ' (' + resolvedModel + ')' : ''} is unavailable, so the run could not continue.`,
      nextStep: 'Choose an available model in settings.',
      actionLabel: 'Open model settings',
      actionHref: ctx.href || '/config/automation',
      repo: targetRepo,
      model: resolvedModel || ctx.model || null,
      provider: null,
      settingKey: ctx.key,
      configScope: ctx.scope,
      dedupeKey: `model_unavailable:${resolvedModel || ctx.model || 'configured'}:${ctx.key}:${ctx.scope}`,
    };
  }

  const authMatch = text.match(PROVIDER_AUTH_RE);
  if (authMatch) {
    const prov = safeIdentifier(provider || detectProvider(text) || '', 80) || null;
    const targetRepo = repo ? safeIdentifier(repo, 120) : null;
    return {
      category: 'provider_auth',
      title: 'Provider credentials needed',
      message: `The provider${prov ? ' (' + prov + ')' : ''} rejected the request — its sign-in or credentials need attention.`,
      nextStep: 'Re-authenticate the provider or update its API key, then retry.',
      actionLabel: 'Open settings',
      actionHref: targetRepo ? `/config/repos/${encodeURIComponent(targetRepo)}` : '/config/automation',
      repo: targetRepo,
      model: null,
      provider: prov,
      settingKey: 'provider',
      configScope: targetRepo ? `repos[${targetRepo}].provider` : 'provider',
      dedupeKey: `provider_auth:${prov || 'provider'}:${targetRepo || 'global'}`,
    };
  }
  return null;
}

export { clip };
