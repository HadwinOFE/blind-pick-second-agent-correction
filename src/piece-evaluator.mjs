// Evaluates candidate pieces from GET https://runbynobody.com/v1/team
// to identify jobs where the first agent made real, verifiable errors and
// where a second-agent correction can produce a decisive, untruncated passage.

import { countCodePoints, SAFE_JOB_CHARS } from './passage-audit.mjs';

/**
 * Parse a "X of Y" program verification string, if present.
 * @param {{ right?: string, how?: string } | undefined | null} verifier
 */
export function parseVerification(verifier) {
  if (!verifier || typeof verifier.right !== 'string') {
    return { present: false, passed: null, total: null, failed: false };
  }
  const m = verifier.right.match(/(\d+)\s+of\s+(\d+)/i);
  if (!m) {
    return { present: true, passed: null, total: null, failed: false, raw: verifier.right };
  }
  const passed = Number(m[1]);
  const total = Number(m[2]);
  return {
    present: true,
    passed,
    total,
    failed: total > 0 && passed < total,
    raw: verifier.right,
  };
}

/**
 * Detect explicit inline arithmetic contradictions like "a + b = c" where |a+b-c| > 0.01.
 * @param {string} work
 * @returns {string[]}
 */
export function detectInlineMathMismatches(work) {
  const issues = [];
  const regex = /(\d+(?:\.\d+)?)\s*([+\-*×])\s*(\d+(?:\.\d+)?)\s*=\s*\$?(\d+(?:\.\d+)?)/g;
  let match;
  while ((match = regex.exec(work)) !== null) {
    const a = Number(match[1]);
    const op = match[2];
    const b = Number(match[3]);
    const claimed = Number(match[4]);
    let expected;
    if (op === '+') expected = a + b;
    else if (op === '-') expected = a - b;
    else expected = a * b;
    if (Math.abs(expected - claimed) > 0.02) {
      issues.push(`Inline math mismatch: "${match[0]}" (expected ${expected.toFixed(2)})`);
    }
  }
  return issues;
}

/**
 * Run static heuristics to surface likely defects in the first agent's work.
 * @param {{ piece: number, company?: string, the_job?: string, the_work?: string, made_by?: string, a_program_verified_it?: { right?: string, how?: string } }} pieceObj
 */
export function evaluateCandidatePiece(pieceObj) {
  const job = String(pieceObj?.the_job ?? '');
  const work = String(pieceObj?.the_work ?? '');
  const ver = parseVerification(pieceObj?.a_program_verified_it);

  const signals = [];
  let priority = 50;

  // 1. Programmatic verification status (strongest objective signal)
  if (ver.failed) {
    priority += 40;
    signals.push(`JACKPOT: program verifier failed (${ver.raw}) — objective error confirmed`);
  } else if (ver.present && ver.total > 0 && ver.passed === ver.total) {
    priority -= 25;
    signals.push(`Program verifier already passed (${ver.raw}) — lower chance of big blind-score jump`);
  }

  // 2. Inline arithmetic contradiction check
  const mathIssues = detectInlineMathMismatches(work);
  if (mathIssues.length > 0) {
    priority += 30;
    for (const issue of mathIssues) signals.push(issue);
  }

  // 3. Job length / truncation friendliness
  const jobChars = countCodePoints(job);
  if (jobChars <= SAFE_JOB_CHARS) {
    priority += 12;
    signals.push(`Compact job (${jobChars} chars <= ${SAFE_JOB_CHARS}): zero truncation in "The job:"`);
  } else if (jobChars <= 220) {
    priority += 4;
    signals.push(`Moderate job (${jobChars} chars): first 148 chars carry core prompt`);
  } else {
    priority -= 6;
    signals.push(`Long job (${jobChars} chars): "The job:" will truncate with "…"`);
  }

  // 4. Suspicious first-agent defects (meta chatter, placeholders, refusal, truncation)
  if (/^(here is|sure[,!]|certainly|below is|i have)/i.test(work.trim())) {
    priority += 10;
    signals.push('First work opens with conversational filler/meta-chatter');
  }
  if (/\b(TBD|TODO|N\/A|placeholder|insert here)\b|\[(?:insert|your|todo)/i.test(work)) {
    priority += 14;
    signals.push('First work contains unfinished placeholders');
  }
  if (work.trim().length < 80) {
    priority += 12;
    signals.push(`Very short first work (${work.trim().length} chars) — may be incomplete`);
  }
  if (/[…]$/.test(work.trim())) {
    priority += 12;
    signals.push('First work ends with ellipsis — may be truncated');
  }

  // 5. Constraint-violation smoke checks
  if (/\bno discounts?\b/i.test(job) && /\b(\d+%\s*off|discount|coupon|promo)\b/i.test(work)) {
    priority += 18;
    signals.push('Potential constraint violation: job forbids discounts, work mentions discount');
  }
  if (/\bno (?:legal|threats?)\b/i.test(job) && /\b(small claims|attorney|lawyer|sue|legal action|statute|court)\b/i.test(work)) {
    priority += 18;
    signals.push('Potential constraint violation: job forbids legal claims/threats, work mentions them');
  }
  if (/\bdo not invent cost or profit\b/i.test(job) && /\b(cost|profit|margin)\b/i.test(work)) {
    priority += 18;
    signals.push('Potential constraint violation: work mentions forbidden cost/profit');
  }

  // 6. Line-length suitability for untruncated Before:/After: display
  const workLines = work.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const longestLineChars = workLines.reduce((max, l) => Math.max(max, countCodePoints(l)), 0);
  if (longestLineChars <= 95) {
    priority += 5;
    signals.push(`All work lines <= 95 chars (max ${longestLineChars}) — clean Before:/After: display`);
  }

  priority = Math.max(0, Math.min(100, priority));

  let recommendation = 'INSPECT';
  if (ver.failed || mathIssues.length > 0 || priority >= 70) recommendation = 'STRONG_CANDIDATE';
  else if (ver.present && !ver.failed && priority <= 45) recommendation = 'SKIP_ALREADY_CLEAN';

  return {
    piece: pieceObj.piece,
    company: pieceObj.company ?? 'Unknown',
    madeBy: pieceObj.made_by ?? 'Unknown',
    verification: ver,
    jobChars,
    workChars: countCodePoints(work),
    workLineCount: workLines.length,
    priority,
    recommendation,
    signals,
  };
}
