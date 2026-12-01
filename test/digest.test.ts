import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readNight } from '../src/digest/index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rig-digest-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('readNight', () => {
  it('reads and aggregates runs/2026-10-28.jsonl', () => {
    const digest = readNight('runs', '2026-10-28');
    expect(digest).not.toBeNull();
    if (digest === null) {
      return;
    }

    expect(digest.night).toBe('2026-10-28');
    expect(digest.badLines).toBe(1);
    expect(digest.counts).toEqual({ ok: 10, retry: 4, fail: 1 });
    expect(digest.rows.map((row) => row.job)).toEqual([
      'digest/render',
      'fixtures/refresh',
      'lane/sync',
      'notes/backup',
      'rig/rotate-logs',
    ]);

    const byJob = new Map(digest.rows.map((row) => [row.job, row]));

    expect(byJob.get('digest/render')).toEqual({
      job: 'digest/render',
      owner: null,
      runs: 1,
      retries: 0,
      lastStatus: 'ok',
      lastError: null,
      firstAt: '2026-10-29T05:41:09+01:00',
      lastAt: '2026-10-29T05:41:09+01:00',
    });

    expect(byJob.get('fixtures/refresh')).toEqual({
      job: 'fixtures/refresh',
      owner: 'rook',
      runs: 4,
      retries: 3,
      lastStatus: 'ok',
      lastError: 'upstream 503',
      firstAt: '2026-10-29T01:30:00+01:00',
      lastAt: '2026-10-29T01:37:00+01:00',
    });

    expect(byJob.get('notes/backup')).toEqual({
      job: 'notes/backup',
      owner: 'lane-07',
      runs: 1,
      retries: 0,
      lastStatus: 'fail',
      lastError: 'quota exceeded',
      firstAt: '2026-10-29T04:00:01+01:00',
      lastAt: '2026-10-29T04:00:01+01:00',
    });

    for (const row of digest.rows) {
      expect(row.firstAt.endsWith('+01:00')).toBe(true);
      expect(row.lastAt.endsWith('+01:00')).toBe(true);
    }
  });

  it('returns null for a missing night or unsafe night slug', () => {
    expect(readNight('runs', '2099-01-01')).toBeNull();
    expect(readNight('runs', '../rig')).toBeNull();
    expect(readNight('runs', '2026-10-28/extra')).toBeNull();
    expect(readNight('runs', '')).toBeNull();
  });

  it('returns an empty digest for an empty or whitespace-only file', () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, '2026-10-30.jsonl'), '\n   \r\n\t\n', 'utf8');

    expect(readNight(dir, '2026-10-30')).toEqual({
      night: '2026-10-30',
      rows: [],
      badLines: 0,
      counts: { ok: 0, retry: 0, fail: 0 },
    });
  });

  it('counts malformed JSON and invalid schema lines without throwing', () => {
    const dir = makeTempDir();
    const lines = [
      'not json at all',
      '[]',
      '{"at":"","job":"a/job","status":"ok","owner":"rook"}',
      '{"at":"2026-10-31T01:00:00+02:00","job":"","status":"ok","owner":"rook"}',
      '{"at":"2026-10-31T01:00:00+02:00","job":"a/job","status":"unknown","owner":"rook"}',
      '{"at":"2026-10-31T01:00:00+02:00","job":"a/job","status":"ok"}',
      '{"at":"2026-10-31T01:00:00+02:00","job":"a/job","status":"ok","owner":123}',
      '{"at":"2026-10-31T01:00:00+02:00","job":"a/job","status":"ok","owner":"rook","error":42}',
      '',
      '{"at":"2026-10-31T01:00:00+02:00","job":"z/job","status":"retry","owner":"first","error":"timeout"}',
      '{"at":"2026-10-31T01:05:00+02:00","job":"z/job","status":"ok","owner":"second","error":null}',
      '{"at":"2026-10-31T02:00:00+02:00","job":"a/job","status":"fail","owner":null,"error":"disk full"}',
    ];
    writeFileSync(join(dir, '2026-10-31.jsonl'), lines.join('\n'), 'utf8');

    const digest = readNight(dir, '2026-10-31');
    expect(digest).toEqual({
      night: '2026-10-31',
      badLines: 8,
      counts: { ok: 1, retry: 1, fail: 1 },
      rows: [
        {
          job: 'a/job',
          owner: null,
          runs: 1,
          retries: 0,
          lastStatus: 'fail',
          lastError: 'disk full',
          firstAt: '2026-10-31T02:00:00+02:00',
          lastAt: '2026-10-31T02:00:00+02:00',
        },
        {
          job: 'z/job',
          owner: 'second',
          runs: 2,
          retries: 1,
          lastStatus: 'ok',
          lastError: 'timeout',
          firstAt: '2026-10-31T01:00:00+02:00',
          lastAt: '2026-10-31T01:05:00+02:00',
        },
      ],
    });
  });
});
