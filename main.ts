// Sandbox entrypoint for make.fun Blind Pick (program/v1, Node 22, stdlib only).
// Loads the verbatim machine-returned runbynobody.com passage, verifies structural
// and gate invariants via src/passage-audit.mjs, and writes it verbatim to /output/entry.txt.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditPassage, formatAuditSummary } from './src/passage-audit.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? SCRIPT_DIR;
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const SOURCE_PATH = join(BOT_DIR, 'passage.txt');
const TARGET_PATH = join(OUTPUT_DIR, 'entry.txt');

const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });

function run(): void {
  const raw = readFileSync(SOURCE_PATH);
  const text = UTF8_STRICT.decode(raw);
  const report = auditPassage(text);

  if (!report.valid) {
    throw new Error(`passage.txt failed validation: ${report.hardErrors.join('; ')}`);
  }

  if (process.argv.includes('--verify') && raw.includes(0x0d)) {
    throw new Error('passage.txt contains CR (0x0D) bytes; normalize to LF to preserve exact server text and save bytes');
  }

  if (process.argv.includes('--audit')) {
    process.stdout.write(`${formatAuditSummary(report, SOURCE_PATH)}\n`);
    return;
  }

  if (process.argv.includes('--audit-json')) {
    process.stdout.write(`${JSON.stringify({
      valid: report.valid,
      charCount: report.charCount,
      byteCount: report.byteCount,
      headroomChars: report.headroomChars,
      piece: report.piece,
      code: report.code,
      marks: report.marks,
      truncated: report.truncated,
      readinessScore: report.readinessScore,
      warnings: report.warnings,
    }, null, 2)}\n`);
    return;
  }

  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(TARGET_PATH, raw, { mode: 0o644 });
  chmodSync(TARGET_PATH, 0o644);

  if (process.argv.includes('--verify')) {
    const written = readFileSync(TARGET_PATH);
    if (!written.equals(raw)) {
      throw new Error(`Read-back mismatch on ${TARGET_PATH}`);
    }
    process.stdout.write(`OK ${TARGET_PATH} (${report.charCount} chars, ${written.byteLength} bytes, readiness=${report.readinessScore}/100)\n`);
  }
}

try {
  run();
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`blind-pick entrypoint error: ${msg}\n`);
  process.exit(1);
}
