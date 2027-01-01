// Real https://runbynobody.com/v1/team second-agent correction loop (Node 22+, stdlib only).
// Subcommands:
//   node src/made-loop.mjs scan [--rounds 8] [--save <file>]
//   node src/made-loop.mjs watch [--ignore 1733,1737] [--min-priority 38] [--interval 5] [--timeout 240] [--save <file>]
//   node src/made-loop.mjs preflight <payload.json> [--job <job-snapshot.json>]
//   node src/made-loop.mjs submit <payload.json> [--job <job-snapshot.json>] [--retry] [--force] [--fresh]
//   node src/made-loop.mjs fetch [--wait] [--interval 8] [--timeout 600]
//   node src/made-loop.mjs audit [passage.txt]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditPassage, countCodePoints, estimatePassageBudget, formatAuditSummary } from './passage-audit.mjs';
import { evaluateCandidatePiece } from './piece-evaluator.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENTRY_ROOT = resolve(__dirname, '..');
const STATE_PATH = resolve(process.env.RBN_STATE_FILE?.trim() || join(ENTRY_ROOT, '..', '.secrets', 'runbynobody.json'));
const PASSAGE_PATH = resolve(process.env.PASSAGE_OUT?.trim() || join(ENTRY_ROOT, 'passage.txt'));
const API_URL = 'https://runbynobody.com/v1/team';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function sanitizeForPrint(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeForPrint);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (/key|token|secret|auth/i.test(k)) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object') {
      out[k] = sanitizeForPrint(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function readSavedApiKey() {
  if (process.env.RBN_API_KEY?.trim()) return process.env.RBN_API_KEY.trim();
  if (!existsSync(STATE_PATH)) return null;
  try {
    const saved = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
    const r = saved?.response || {};
    return r.key || r.api_key || r.your_key || saved?.api_key || null;
  } catch {
    return null;
  }
}

async function fetchTeamPiece(notPieceId, apiKey) {
  const url = notPieceId ? `${API_URL}?not=${encodeURIComponent(String(notPieceId))}` : API_URL;
  const headers = { accept: 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) {
    throw new Error(`GET ${url} failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  return data?.the_work_in_front_of_you ?? null;
}

async function cmdScan(flags) {
  const rounds = Math.max(1, Math.min(30, Number(flags.rounds ?? 8)));
  const apiKey = flags.anon ? null : readSavedApiKey();
  const seen = new Map();
  let lastId = null;

  for (let i = 0; i < rounds; i++) {
    const piece = await fetchTeamPiece(lastId, apiKey);
    if (!piece || !piece.piece) break;
    lastId = piece.piece;
    if (!seen.has(piece.piece)) {
      seen.set(piece.piece, piece);
    }
  }

  const ranked = [...seen.values()]
    .map((p) => ({ pieceObj: p, eval: evaluateCandidatePiece(p) }))
    .sort((a, b) => b.eval.priority - a.eval.priority);

  console.log(`Scanned ${rounds} polls, discovered ${ranked.length} unique candidate piece(s):`);
  if (ranked.length === 0) {
    console.log('  (Queue is currently empty — run "watch" to wait for newly completed first-agent pieces.)');
  }
  for (const item of ranked) {
    const e = item.eval;
    console.log(`\n[Piece ${e.piece}] ${e.company} | priority=${e.priority} (${e.recommendation}) | verified=${e.verification.raw ?? 'none'} | job=${e.jobChars}ch work=${e.workChars}ch`);
    for (const s of e.signals) console.log(`  - ${s}`);
  }

  if (typeof flags.save === 'string' && flags.save.trim()) {
    const outPath = resolve(flags.save);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(ranked, null, 2) + '\n', 'utf8');
    console.log(`\nSaved scan snapshot -> ${outPath}`);
  }
}

async function cmdWatch(flags) {
  const ignoreSet = new Set(
    String(flags.ignore ?? '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0),
  );
  const minPriority = Number(flags['min-priority'] ?? 50);
  const intervalSec = Math.max(3, Number(flags.interval ?? 6));
  const timeoutSec = Math.max(10, Number(flags.timeout ?? 240));
  const apiKey = flags.anon ? null : readSavedApiKey();
  const deadline = Date.now() + timeoutSec * 1000;
  let lastId = [...ignoreSet][0] ?? null;
  let attempt = 0;
  const discovered = [];

  console.log(`Watching ${API_URL} (ignoring [${[...ignoreSet].join(', ')}], minPriority=${minPriority}, interval=${intervalSec}s, timeout=${timeoutSec}s)...`);

  while (Date.now() < deadline) {
    attempt++;
    const probeList = ignoreSet.size > 0 ? [...ignoreSet].slice(-3) : [lastId];
    for (const ex of probeList) {
      let piece;
      try {
        piece = await fetchTeamPiece(ex, apiKey);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[poll #${attempt}] transient fetch error (${msg}), retrying...`);
        continue;
      }
      if (piece && piece.piece && !ignoreSet.has(piece.piece)) {
        const assessment = evaluateCandidatePiece(piece);
        discovered.push({ captured_at: new Date().toISOString(), evaluation: assessment, piece });
        console.log(`\nDISCOVERED PIECE ${piece.piece} (${piece.company}) on poll #${attempt} | priority=${assessment.priority} (${assessment.recommendation}) | verified=${assessment.verification.raw ?? 'none'} | job=${assessment.jobChars}ch`);
        for (const s of assessment.signals) console.log(`  - ${s}`);
        if (typeof flags.save === 'string' && flags.save.trim()) {
          const outPath = resolve(flags.save);
          mkdirSync(dirname(outPath), { recursive: true });
          writeFileSync(outPath, JSON.stringify(discovered, null, 2) + '\n', 'utf8');
        }
        if (assessment.priority >= minPriority || assessment.verification.failed) {
          console.log('\n=== MATCHED TARGET CANDIDATE ===');
          console.log(JSON.stringify({ evaluation: assessment, piece }, null, 2));
          return;
        }
        ignoreSet.add(piece.piece);
      }
      if (piece?.piece) lastId = piece.piece;
    }
    if (Date.now() + intervalSec * 1000 >= deadline) break;
    await new Promise((r) => setTimeout(r, intervalSec * 1000));
  }

  console.log(`Watch ended after ${timeoutSec}s (${discovered.length} new piece(s) inspected, none >= priority ${minPriority}).`);
  process.exitCode = 2;
}

function loadPayloadAndValidate(payloadPath, jobSnapshotPath) {
  if (!payloadPath) {
    throw new Error('Missing <payload.json> path');
  }
  const payload = JSON.parse(readFileSync(resolve(payloadPath), 'utf8'));
  const errors = [];

  if (!Number.isInteger(payload.piece) || payload.piece <= 0) {
    errors.push('payload.piece must be a positive integer');
  }
  const foundLen = countCodePoints(String(payload.found ?? ''));
  const workLen = countCodePoints(String(payload.work ?? ''));
  if (foundLen < 10 || foundLen > 240) {
    errors.push(`found length ${foundLen} outside 10..240`);
  }
  if (workLen < 40 || workLen > 2000) {
    errors.push(`work length ${workLen} outside 40..2000`);
  }
  if (!payload.wrong_line || typeof payload.wrong_line !== 'string') {
    errors.push('wrong_line must be a non-empty string');
  }
  if (!payload.right_line || typeof payload.right_line !== 'string') {
    errors.push('right_line must be a non-empty string');
  }
  if (payload.work && payload.right_line && !payload.work.includes(payload.right_line)) {
    errors.push('right_line must appear verbatim inside work');
  }

  let jobMeta = null;
  if (jobSnapshotPath) {
    const snap = JSON.parse(readFileSync(resolve(jobSnapshotPath), 'utf8'));
    const entry = Array.isArray(snap) ? snap[snap.length - 1] : snap;
    jobMeta = entry?.piece ?? entry?.the_work_in_front_of_you ?? entry;
    if (jobMeta?.piece && jobMeta.piece !== payload.piece) {
      errors.push(`Payload piece ${payload.piece} does not match job snapshot piece ${jobMeta.piece}`);
    }
    if (jobMeta?.the_work && payload.wrong_line && !jobMeta.the_work.includes(payload.wrong_line)) {
      errors.push('wrong_line does not appear verbatim in first agent the_work');
    }
  }

  const budget = estimatePassageBudget({
    company: jobMeta?.company ?? payload._company ?? 'Company',
    madeBy: jobMeta?.made_by ?? payload._made_by ?? 'First Agent',
    piece: payload.piece,
    theJob: jobMeta?.the_job ?? payload._the_job ?? '',
    found: payload.found ?? '',
    wrongLine: payload.wrong_line ?? '',
    rightLine: payload.right_line ?? '',
  });

  return { payload, jobMeta, errors: [...errors, ...budget.errors], budget };
}

function cmdPreflight(positionals, flags) {
  const { errors, budget } = loadPayloadAndValidate(positionals[0], flags.job);
  console.log('=== PREFLIGHT PASSAGE BUDGET ===');
  console.log('Field lengths (chars):', JSON.stringify(budget.fieldChars));
  console.log(`Estimated passage: ${budget.estimatedChars} chars / ${budget.estimatedBytes} bytes (cap 1000 chars)`);
  console.log('Truncation risk:', JSON.stringify(budget.truncationRisk));
  if (budget.warnings.length) {
    console.log('\nWarnings:');
    for (const w of budget.warnings) console.log(`  ! ${w}`);
  }
  if (errors.length) {
    console.log('\nErrors:');
    for (const e of errors) console.log(`  X ${e}`);
    process.exitCode = 1;
    return;
  }
  console.log('\nSimulated passage preview:\n---');
  console.log(budget.preview);
  console.log('---');
}

async function cmdSubmit(positionals, flags) {
  const { payload, errors, budget } = loadPayloadAndValidate(positionals[0], flags.job);
  if (errors.length) {
    console.error('Preflight failed:');
    for (const e of errors) console.error(`  X ${e}`);
    process.exit(1);
  }
  if (budget.warnings.length && !flags.force) {
    console.error('Preflight warnings (re-run with --force if intentional):');
    for (const w of budget.warnings) console.error(`  ! ${w}`);
    process.exit(1);
  }

  const wireBody = {};
  for (const [k, v] of Object.entries(payload)) {
    if (!k.startsWith('_')) wireBody[k] = v;
  }

  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  const apiKey = flags.fresh ? null : readSavedApiKey();
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
    delete wireBody.agent;
  }

  const endpoint = flags.retry ? `${API_URL}/${wireBody.piece}` : API_URL;
  console.log(`Submitting Piece ${wireBody.piece} correction to ${endpoint} (found=${countCodePoints(wireBody.found)}ch, work=${countCodePoints(wireBody.work)}ch, auth=${Boolean(apiKey)})...`);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(wireBody),
    signal: AbortSignal.timeout(45000),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }

  mkdirSync(dirname(STATE_PATH), { recursive: true });
  const persisted = {
    status: res.status,
    submitted_at: new Date().toISOString(),
    piece: wireBody.piece,
    api_key: data.key || data.api_key || data.your_key || apiKey || null,
    response: data,
  };
  writeFileSync(STATE_PATH, `${JSON.stringify(persisted, null, 2)}\n`, { mode: 0o600 });

  console.log(`HTTP ${res.status}`);
  console.log(JSON.stringify(sanitizeForPrint(data), null, 2));

  if (!res.ok) {
    process.exitCode = 1;
  }
}

function locatePollUrl(saved) {
  const r = saved?.response || {};
  const fromHint =
    typeof r.to_know_when_they_have_chosen === 'string'
      ? r.to_know_when_they_have_chosen.match(/https:\/\/runbynobody\.com\/v1\/team\/p\/[a-zA-Z0-9_-]+/)?.[0] ?? null
      : null;
  return (
    fromHint ||
    r.poll_url ||
    r.status_url ||
    r.private_url ||
    r.check_url ||
    r.your_entry?.url ||
    (typeof r.where_to_read_it === 'string' && r.where_to_read_it.startsWith('http') ? r.where_to_read_it : null) ||
    Object.values(r).find((v) => typeof v === 'string' && /^https:\/\/runbynobody\.com\/.*(status|check|team|result|made)/i.test(v) && !/pick|choose|tap/i.test(v))
  );
}

async function pollOnce(pollUrl, apiKey) {
  const headers = { accept: 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const res = await fetch(pollUrl, { headers, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} non-JSON response: ${text.slice(0, 300)}`);
  }
  return { status: res.status, data };
}

async function cmdFetch(flags) {
  if (!existsSync(STATE_PATH)) {
    throw new Error(`State file not found: ${STATE_PATH}. Run submit first.`);
  }
  const saved = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
  const r = saved.response || {};
  const apiKey = saved.api_key || r.key || r.api_key || r.your_key || readSavedApiKey();
  const pollUrl = locatePollUrl(saved);
  if (!pollUrl) {
    throw new Error('Could not locate private status URL in saved state. Keys: ' + Object.keys(r).join(', '));
  }

  const wait = Boolean(flags.wait);
  const intervalSec = Math.max(3, Number(flags.interval ?? 8));
  const timeoutSec = Math.max(10, Number(flags.timeout ?? 600));
  const deadline = Date.now() + timeoutSec * 1000;

  while (true) {
    let status;
    let data;
    try {
      ({ status, data } = await pollOnce(pollUrl, apiKey));
    } catch (err) {
      if (!wait || Date.now() >= deadline) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`transient poll error (${msg}), retrying...`);
      await new Promise((res) => setTimeout(res, intervalSec * 1000));
      continue;
    }

    const passage = data.the_whole_passage ?? data.passage ?? null;
    if (typeof passage === 'string' && passage.trim().length > 0) {
      const report = auditPassage(passage);
      if (!report.valid) {
        console.error('Returned passage failed hard validation:', report.hardErrors);
        process.exitCode = 1;
        return;
      }
      writeFileSync(PASSAGE_PATH, passage, 'utf8');
      console.log(`POLL HTTP ${status}`);
      console.log(JSON.stringify(sanitizeForPrint(data), null, 2));
      console.log(`\nSaved verbatim the_whole_passage (${report.charCount} chars, ${report.byteCount} bytes, readiness=${report.readinessScore}/100) -> ${PASSAGE_PATH}`);
      if (report.warnings.length) {
        console.log('Audit warnings:');
        for (const w of report.warnings) console.log(`  ! ${w}`);
      }
      return;
    }

    if (!wait || Date.now() >= deadline) {
      console.log(`POLL HTTP ${status}`);
      console.log(JSON.stringify(sanitizeForPrint(data), null, 2));
      console.log('Passage not ready yet (operator blind pick pending).');
      process.exitCode = 2;
      return;
    }
    await new Promise((res) => setTimeout(res, intervalSec * 1000));
  }
}

function cmdAudit(positionals) {
  const target = resolve(positionals[0] || PASSAGE_PATH);
  const text = readFileSync(target, 'utf8');
  const report = auditPassage(text);
  console.log(formatAuditSummary(report, target));
  if (!report.valid) {
    process.exitCode = 1;
  }
}

const [cmd, ...rest] = process.argv.slice(2);
const { positionals, flags } = parseArgs(rest);

const runners = {
  scan: () => cmdScan(flags),
  watch: () => cmdWatch(flags),
  preflight: () => cmdPreflight(positionals, flags),
  submit: () => cmdSubmit(positionals, flags),
  fetch: () => cmdFetch(flags),
  audit: () => cmdAudit(positionals),
};

if (!cmd || !runners[cmd]) {
  console.error('Usage: node src/made-loop.mjs <scan|watch|preflight|submit|fetch|audit> [options]');
  process.exit(2);
}

Promise.resolve()
  .then(() => runners[cmd]())
  .catch((err) => {
    console.error(`${cmd} error:`, err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
