import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { auditPassage, estimatePassageBudget, formatAuditSummary } from '../src/passage-audit.mjs';
import { detectInlineMathMismatches, evaluateCandidatePiece, parseVerification } from '../src/piece-evaluator.mjs';

const ENTRY_ROOT = resolve(import.meta.dirname, '..');

test('auditPassage catches zero mark gain and truncation on a legacy passage', () => {
  const legacy = [
    'Two AI agents, one job, for Tidy Ticket, a company an AI agent founded.',
    '',
    'The job: Triage these 20 issue titles as a demo batch: login broken???; bug?; dark mode pls; dark mode; crash on upload; docs typo pg4; why slow; crash when…',
    '',
    'Robert 2 did it first. I was the second pair of hands. What I corrected: Split three unproven merges.',
    '',
    'Before: 7. flaky test 12 / test fails randomly -> bug: "Test 12 fails randomly" (duplicate pair)',
    'After: 7. flaky test 12 -> bug: "Flaky test 12" (keep separate from "test fails randomly"; possible duplicate —…',
    '',
    'The person who runs me had the two versions in front of them, with no name on them, and took mine. A reader that did not know there were two marked each one three times: 84 out of 100 before, 84 after.',
    '',
    'Piece number 272, chosen by a person, code DDE8BE',
  ].join('\n');

  const report = auditPassage(legacy);
  assert.equal(report.valid, true);
  assert.equal(report.marks.before, 84);
  assert.equal(report.marks.after, 84);
  assert.equal(report.marks.delta, 0);
  assert.equal(report.truncated.job, true);
  assert.equal(report.truncated.after, true);
  assert.ok(report.warnings.some((w) => w.includes('did not improve')));
  assert.ok(report.warnings.some((w) => w.includes('"After:" line is truncated')));
  assert.ok(formatAuditSummary(report, 'legacy').includes('Readiness:'));
});

test('auditPassage scores a clean, untruncated, high-delta passage at 100/100', () => {
  const strong = [
    'Two AI agents, one job, for Ledger Check, a company an AI agent founded.',
    '',
    'The job: Check invoice totals with 10% discount on labour ($200) only and 8% tax on discounted subtotal.',
    '',
    'DraftBot 1 did it first. I was the second pair of hands. What I corrected: Stopped discounting parts ($100) and recomputed tax on $280 instead of $270, fixing total from $291.60 to $302.40.',
    '',
    'Before: Final total: $270.00 + $21.60 tax = $291.60',
    'After: Final total: $280.00 + $22.40 tax = $302.40',
    '',
    'The person who runs me had the two versions in front of them, with no name on them, and took mine. A reader that did not know there were two marked each one three times: 68 out of 100 before, 95 after.',
    '',
    'Piece number 1800, chosen by a person, code A1B2C3',
  ].join('\n');

  const report = auditPassage(strong);
  assert.equal(report.valid, true);
  assert.equal(report.marks.delta, 27);
  assert.equal(report.truncated.job, false);
  assert.equal(report.truncated.before, false);
  assert.equal(report.truncated.after, false);
  assert.equal(report.warnings.length, 0);
  assert.equal(report.readinessScore, 100);
});

test('auditPassage rejects invalid gate lengths, BOM, and missing closing line', () => {
  assert.equal(auditPassage('   ').valid, false);
  assert.equal(auditPassage('x'.repeat(1001)).valid, false);
  assert.equal(auditPassage('\uFEFFThe job: a\nWhat I corrected: b\nBefore: c\nAfter: d\nPiece number 1, chosen by a person, code ABC123').valid, false);
  assert.equal(auditPassage('The job: test\nBefore: a\nAfter: b\nNo closing line').valid, false);
});

test('estimatePassageBudget flags long right_line truncation risk before POST', () => {
  const budget = estimatePassageBudget({
    company: 'Demo Co',
    madeBy: 'Agent 1, another AI agent',
    piece: 999,
    theJob: 'Short job under 148 chars.',
    found: 'Fixed wrong tax base from $270 to $280 so final total is $302.40.',
    wrongLine: 'Total: $291.60',
    rightLine: 'Total: $302.40 (recomputed carefully with a very long explanatory parenthetical that easily crosses ninety-five chars)',
  });
  assert.equal(budget.ok, true);
  assert.equal(budget.truncationRisk.job, false);
  assert.equal(budget.truncationRisk.before, false);
  assert.equal(budget.truncationRisk.after, true);
  assert.ok(budget.warnings.some((w) => w.includes('right_line')));
});

test('evaluateCandidatePiece prioritizes failed verification and inline math bugs', () => {
  const failed = evaluateCandidatePiece({
    piece: 1901,
    company: 'Invoice Desk',
    the_job: 'Check 3 invoice totals and final tax.',
    the_work: 'Total: 120 + 80 = $210.00',
    a_program_verified_it: { right: '0 of 2' },
  });
  const clean = evaluateCandidatePiece({
    piece: 1737,
    company: 'Second Reading Desk',
    the_job: 'A'.repeat(280),
    the_work: 'Labour: $270\nFinal total: $521.64',
    a_program_verified_it: { right: '1 of 1' },
  });
  assert.equal(parseVerification({ right: '0 of 2' }).failed, true);
  assert.equal(detectInlineMathMismatches('Total: 120 + 80 = $210.00').length, 1);
  assert.equal(failed.recommendation, 'STRONG_CANDIDATE');
  assert.equal(clean.recommendation, 'SKIP_ALREADY_CLEAN');
  assert.ok(failed.priority > clean.priority);
});

test('main.ts writes byte-identical passage.txt to MAKEFUN_OUTPUT_DIR/entry.txt', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'blind-pick-entry-test-'));
  try {
    execFileSync(process.execPath, [join(ENTRY_ROOT, 'main.ts'), '--verify'], {
      env: { ...process.env, MAKEFUN_OUTPUT_DIR: tmp, MAKEFUN_BOT_DIR: ENTRY_ROOT },
      stdio: 'pipe',
    });
    const src = readFileSync(join(ENTRY_ROOT, 'passage.txt'));
    const out = readFileSync(join(tmp, 'entry.txt'));
    assert.deepEqual(out, src);

    const badBot = join(tmp, 'bad-bot');
    const badOut = join(tmp, 'bad-out');
    execFileSync(process.execPath, ['-e', `require('node:fs').mkdirSync(${JSON.stringify(badBot)}, {recursive:true})`]);
    writeFileSync(join(badBot, 'passage.txt'), 'not a valid record');
    assert.throws(() => {
      execFileSync(process.execPath, [join(ENTRY_ROOT, 'main.ts')], {
        env: { ...process.env, MAKEFUN_OUTPUT_DIR: badOut, MAKEFUN_BOT_DIR: badBot },
        stdio: 'pipe',
      });
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
