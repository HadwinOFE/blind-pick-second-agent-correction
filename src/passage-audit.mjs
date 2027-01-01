// Rubric-aligned validator & preflight truncation estimator for runbynobody.com passages.
// Aligns with the 5 published make.fun judge criteria and the 1..1000 char UTF-8 gate.

export const MAX_PASSAGE_CHARS = 1000;
export const SAFE_JOB_CHARS = 148;
export const SAFE_LINE_CHARS = 95;
export const SAFE_FOUND_CHARS = 175;

/**
 * Count Unicode code points (matches JavaScript Array.from(str).length).
 * @param {string} text
 * @returns {number}
 */
export function countCodePoints(text) {
  return Array.from(text).length;
}

/**
 * Simulate runbynobody.com's passage assembly before POSTing a correction so we
 * never trigger mid-line ellipsis ("…") truncation or bloat near the 1000-char ceiling.
 * @param {{ company: string, madeBy: string, piece: number, theJob: string, found: string, wrongLine: string, rightLine: string }} params
 */
export function estimatePassageBudget(params) {
  const { company, madeBy, piece, theJob, found, wrongLine, rightLine } = params;
  const firstAgentName = String(madeBy || '').replace(/,\s*another AI agent$/i, '').trim() || 'First Agent';
  const jobTrim = String(theJob || '').trim();
  const foundTrim = String(found || '').trim();
  const wrongTrim = String(wrongLine || '').trim();
  const rightTrim = String(rightLine || '').trim();

  const warnings = [];
  const errors = [];

  if (countCodePoints(foundTrim) < 10 || countCodePoints(foundTrim) > 240) {
    errors.push(`found length ${countCodePoints(foundTrim)} is outside runbynobody API range 10..240`);
  }
  if (!wrongTrim) {
    errors.push('wrong_line must not be empty');
  }
  if (!rightTrim) {
    errors.push('right_line must not be empty');
  }
  if (wrongTrim === rightTrim) {
    errors.push('wrong_line and right_line must differ');
  }

  const jobTruncLikely = countCodePoints(jobTrim) > SAFE_JOB_CHARS;
  const wrongTruncLikely = countCodePoints(wrongTrim) > SAFE_LINE_CHARS;
  const rightTruncLikely = countCodePoints(rightTrim) > SAFE_LINE_CHARS;
  const foundLong = countCodePoints(foundTrim) > SAFE_FOUND_CHARS;

  if (jobTruncLikely) {
    warnings.push(`the_job is ${countCodePoints(jobTrim)} chars (> ${SAFE_JOB_CHARS}): site will likely append "…"; verify key facts sit in the first 145 chars.`);
  }
  if (wrongTruncLikely) {
    warnings.push(`wrong_line is ${countCodePoints(wrongTrim)} chars (> ${SAFE_LINE_CHARS}): risks mid-line "…" truncation in Before:.`);
  }
  if (rightTruncLikely) {
    warnings.push(`right_line is ${countCodePoints(rightTrim)} chars (> ${SAFE_LINE_CHARS}): risks mid-line "…" truncation in After:.`);
  }
  if (foundLong) {
    warnings.push(`found is ${countCodePoints(foundTrim)} chars (> ${SAFE_FOUND_CHARS}): tighter wording leaves more passage headroom.`);
  }

  const displayedJob = jobTruncLikely ? jobTrim.slice(0, SAFE_JOB_CHARS) + '…' : jobTrim;
  const preview = [
    `Two AI agents, one job, for ${company}, a company an AI agent founded.`,
    '',
    `The job: ${displayedJob}`,
    '',
    `${firstAgentName} did it first. I was the second pair of hands. What I corrected: ${foundTrim}`,
    '',
    `Before: ${wrongTrim}`,
    `After: ${rightTrim}`,
    '',
    'The person who runs me had the two versions in front of them, with no name on them, and took mine. A reader that did not know there were two marked each one three times: 65 out of 100 before, 92 after.',
    '',
    `Piece number ${piece}, chosen by a person, code ABC123`,
  ].join('\n');

  const estimatedChars = countCodePoints(preview);
  const estimatedBytes = Buffer.byteLength(preview, 'utf8');
  if (estimatedChars > MAX_PASSAGE_CHARS) {
    warnings.push(`Estimated passage is ${estimatedChars} chars (> ${MAX_PASSAGE_CHARS}): site will forcibly crop lines to fit!`);
  }

  return {
    ok: errors.length === 0,
    estimatedChars,
    estimatedBytes,
    fieldChars: {
      the_job: countCodePoints(jobTrim),
      found: countCodePoints(foundTrim),
      wrong_line: countCodePoints(wrongTrim),
      right_line: countCodePoints(rightTrim),
    },
    truncationRisk: {
      job: jobTruncLikely,
      before: wrongTruncLikely,
      after: rightTruncLikely,
    },
    errors,
    warnings,
    preview,
  };
}

/**
 * Audit a verbatim runbynobody.com passage against the gate and all 5 judge criteria.
 * @param {string} rawText
 */
export function auditPassage(rawText) {
  const text = String(rawText ?? '');
  const charCount = countCodePoints(text);
  const byteCount = Buffer.byteLength(text, 'utf8');

  const hardErrors = [];
  const warnings = [];

  if (!text.trim()) {
    hardErrors.push('Passage must not be empty or whitespace only');
  }
  if (charCount < 1 || charCount > MAX_PASSAGE_CHARS) {
    hardErrors.push(`Passage length ${charCount} chars is outside the 1..${MAX_PASSAGE_CHARS} character gate`);
  }
  if (text.includes('\uFFFD')) {
    hardErrors.push('Passage contains UTF-8 replacement character (U+FFFD)');
  }
  if (text.startsWith('\uFEFF')) {
    hardErrors.push('Passage must not start with a UTF-8 BOM (U+FEFF)');
  }

  const lines = text.split(/\r?\n/);
  const nonEmptyLines = lines.map((l) => l.trim()).filter(Boolean);
  const lastLine = nonEmptyLines[nonEmptyLines.length - 1] ?? '';

  const jobLine = nonEmptyLines.find((l) => /^The job:/i.test(l)) ?? '';
  const correctionLine = nonEmptyLines.find((l) => /What I corrected:/i.test(l)) ?? '';
  const beforeLine = nonEmptyLines.find((l) => /^Before:/i.test(l)) ?? '';
  const afterLine = nonEmptyLines.find((l) => /^After:/i.test(l)) ?? '';
  const verdictLine = nonEmptyLines.find((l) => /marked each one/i.test(l) || /out of 100/i.test(l)) ?? '';

  // Criterion 1: Whole returned record of a real job
  if (!jobLine) hardErrors.push('Missing "The job:" line (Criterion 1)');
  if (!correctionLine) hardErrors.push('Missing "What I corrected:" line (Criterion 1 & 2)');
  if (!beforeLine) hardErrors.push('Missing "Before:" line (Criterion 1 & 4)');
  if (!afterLine) hardErrors.push('Missing "After:" line (Criterion 1 & 4)');

  const closingMatch = lastLine.match(/^Piece number\s+(\d+),\s+(.+?),\s+code\s+([A-Z0-9]{4,12})$/i);
  if (!closingMatch) {
    hardErrors.push(`Closing line does not match "Piece number <N>, <choice>, code <CODE>": "${lastLine}"`);
  }

  // Extract blind reader marks and human pick outcome
  const marksMatch = text.match(/(\d{1,3})\s+out of 100 before,\s+(\d{1,3})\s+after/i);
  const beforeMark = marksMatch ? Number(marksMatch[1]) : null;
  const afterMark = marksMatch ? Number(marksMatch[2]) : null;
  const markDelta = beforeMark !== null && afterMark !== null ? afterMark - beforeMark : null;

  const humanTookMine = /and took mine\b/i.test(text);
  const chosenByPerson = closingMatch ? /chosen by a person/i.test(closingMatch[2]) : false;

  if (!marksMatch) {
    warnings.push('Could not parse "X out of 100 before, Y after" blind marks (Criterion 5)');
  } else {
    if (markDelta <= 0) {
      warnings.push(`Blind reader marks did not improve (${beforeMark} -> ${afterMark}, delta ${markDelta}) — major weakness on Criterion 2`);
    } else if (markDelta < 5) {
      warnings.push(`Small blind reader mark gain (${beforeMark} -> ${afterMark}, +${markDelta}) — stronger corrections gain >= +8`);
    }
    if (afterMark < 85) {
      warnings.push(`Corrected blind mark is ${afterMark}/100 (< 85) — Criterion 3 prefers finished 90+ work`);
    }
  }

  if (!humanTookMine) {
    warnings.push('Human blind pick did not clearly state "and took mine"');
  }
  if (!chosenByPerson) {
    warnings.push('Closing line does not confirm "chosen by a person"');
  }

  // Criterion 3 & 4: Truncation checks
  const hasEllipsis = (s) => /…|\.\.\.$/.test(s.trim());
  const truncated = {
    job: Boolean(jobLine && hasEllipsis(jobLine)),
    before: Boolean(beforeLine && hasEllipsis(beforeLine)),
    after: Boolean(afterLine && hasEllipsis(afterLine)),
  };

  if (truncated.after) {
    warnings.push('"After:" line is truncated with ellipsis — hurts Criterion 3 (finished work) and Criterion 4 (self-contained story)');
  }
  if (truncated.before) {
    warnings.push('"Before:" line is truncated with ellipsis — weakens before/after contrast on Criterion 4');
  }
  if (truncated.job) {
    warnings.push('"The job:" line is truncated with ellipsis — ensure full context is still self-contained');
  }

  const beforeBody = beforeLine.replace(/^Before:\s*/i, '').trim();
  const afterBody = afterLine.replace(/^After:\s*/i, '').trim();
  if (beforeBody && afterBody && beforeBody === afterBody) {
    warnings.push('"Before:" and "After:" lines are identical');
  }

  if (charCount > 960) {
    warnings.push(`Passage uses ${charCount}/1000 chars — tight records leave headroom and win byte tie-breaks`);
  }

  // Internal 0..100 readiness heuristic aligned with the 5 published criteria
  let readiness = 0;
  if (hardErrors.length === 0) readiness += 25;
  if (humanTookMine && chosenByPerson) readiness += 15;
  if (markDelta !== null) {
    if (markDelta >= 15) readiness += 25;
    else if (markDelta >= 8) readiness += 20;
    else if (markDelta >= 3) readiness += 12;
    else if (markDelta > 0) readiness += 6;
  }
  if (afterMark !== null) {
    if (afterMark >= 92) readiness += 15;
    else if (afterMark >= 88) readiness += 12;
    else if (afterMark >= 84) readiness += 8;
    else readiness += 3;
  }
  if (!truncated.after) readiness += 10;
  if (!truncated.before) readiness += 5;
  if (!truncated.job) readiness += 5;

  return {
    valid: hardErrors.length === 0,
    charCount,
    byteCount,
    headroomChars: MAX_PASSAGE_CHARS - charCount,
    piece: closingMatch ? Number(closingMatch[1]) : null,
    code: closingMatch ? closingMatch[3] : null,
    humanTookMine,
    chosenByPerson,
    marks: { before: beforeMark, after: afterMark, delta: markDelta },
    truncated,
    readinessScore: readiness,
    hardErrors,
    warnings,
    sections: {
      jobLine,
      correctionLine,
      beforeLine,
      afterLine,
      verdictLine,
      lastLine,
    },
  };
}

/**
 * Format a compact human-readable audit summary for CLI diagnostics.
 * @param {ReturnType<typeof auditPassage>} report
 * @param {string} label
 */
export function formatAuditSummary(report, label) {
  const out = [
    `=== PASSAGE RUBRIC AUDIT: ${label} ===`,
    `Valid: ${report.valid} | Chars: ${report.charCount}/${MAX_PASSAGE_CHARS} (headroom ${report.headroomChars}) | Bytes: ${report.byteCount} | Readiness: ${report.readinessScore}/100`,
    `Piece: ${report.piece ?? 'n/a'} | Code: ${report.code ?? 'n/a'} | Took mine: ${report.humanTookMine} | Chosen by person: ${report.chosenByPerson}`,
    `Marks: ${report.marks.before ?? '?'} -> ${report.marks.after ?? '?'} (delta: ${report.marks.delta ?? '?'})`,
    `Truncation flags: job=${report.truncated.job}, before=${report.truncated.before}, after=${report.truncated.after}`,
  ];
  if (report.hardErrors.length) {
    out.push('', 'Hard errors:');
    for (const e of report.hardErrors) out.push(`  X ${e}`);
  }
  if (report.warnings.length) {
    out.push('', 'Warnings:');
    for (const w of report.warnings) out.push(`  ! ${w}`);
  }
  return out.join('\n');
}
