import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import type { RigConfig } from '../src/config.js';
import type { NightDigest } from '../src/digest/types.js';

const baseConfig: Omit<RigConfig, 'runsDir'> = {
  adapter: 'shim',
  installed: '2026-10-29T14:06:00+01:00',
  beatEverySeconds: 60,
};

function makeApp(runsDir: string) {
  return createApp({ ...baseConfig, runsDir });
}

function findJobRow(html: string, job: string): string {
  const rows = html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? [];
  const match = rows.find((row) => row.includes(job));
  expect(match, `expected table row for job ${job}`).toBeDefined();
  return match ?? '';
}

function hasWarnClass(rowHtml: string): boolean {
  return /\bclass\s*=\s*["'][^"']*\bwarn\b[^"']*["']/.test(rowHtml);
}

function expectJobsInOrder(html: string, jobs: readonly string[]): void {
  const tbodyMatch = html.match(/<tbody\b[^>]*>[\s\S]*?<\/tbody>/);
  const tableMatch = html.match(/<table\b[^>]*>[\s\S]*?<\/table>/);
  const scope = tbodyMatch ? tbodyMatch[0] : tableMatch ? tableMatch[0] : html;

  let prevIndex = -1;
  for (const job of jobs) {
    const idx = scope.indexOf(job);
    expect(idx, `expected job ${job} in digest table`).toBeGreaterThan(prevIndex);
    prevIndex = idx;
  }
}

function findNightEntry(html: string, night: string): string {
  const linkPattern = new RegExp(`href=["']/digest/${night}["']`);
  const itemBlocks = html.match(/<(?:li|tr)\b[^>]*>[\s\S]*?<\/(?:li|tr)>/g) ?? [];
  const itemMatch = itemBlocks.find((block) => linkPattern.test(block));
  if (itemMatch !== undefined) {
    return itemMatch;
  }
  const idx = html.search(linkPattern);
  expect(idx, `expected link to /digest/${night}`).toBeGreaterThanOrEqual(0);
  return html.slice(idx, idx + 300);
}

describe('digest routes', () => {
  let tempRunsDir = '';
  let originalLaneMarker: string | undefined;

  beforeAll(() => {
    originalLaneMarker = process.env.LANE_MARKER;
    process.env.LANE_MARKER = 'ROUTE-TEST-MARKER';
    tempRunsDir = mkdtempSync(join(tmpdir(), 'rig-routes-'));

    // Intentionally unsorted job order in JSONL to verify alphabetical sorting.
    const validNightLines = [
      '{"at":"2026-11-01T23:10:00+01:00","job":"gamma/flaky","status":"retry","owner":"rook","error":"upstream 503"}',
      '{"at":"2026-11-01T23:11:00+01:00","job":"gamma/flaky","status":"retry","owner":"rook","error":"upstream 503"}',
      '{"at":"2026-11-01T23:12:00+01:00","job":"gamma/flaky","status":"retry","owner":"rook","error":"upstream 503"}',
      '{"at":"2026-11-01T23:15:00+01:00","job":"gamma/flaky","status":"ok","owner":"rook"}',
      '{"at":"2026-11-02T01:00:00+01:00","job":"beta/broken","status":"fail","owner":"lane-07","error":"disk full"}',
      '{"at":"2026-11-02T02:00:00+01:00","job":"alpha/null-owner","status":"ok","owner":null}',
    ];
    writeFileSync(join(tempRunsDir, '2026-11-01.jsonl'), `${validNightLines.join('\n')}\n`, 'utf8');

    // Empty night file.
    writeFileSync(join(tempRunsDir, '2026-11-02.jsonl'), '', 'utf8');

    // Night with 1 malformed JSONL line and 2 valid rows.
    const badLineNight = [
      '{"at":"2026-11-03T01:00:00+01:00","job":"zulu/sync","status":"ok","owner":"rook"}',
      '{"at":"2026-11-03T02:00:00+01:00","job":"alpha/check","status":"ok","owner":null}',
      '{"at":"2026-11-03T03:00:00+01:00","job":"truncated/li',
    ];
    writeFileSync(join(tempRunsDir, '2026-11-03.jsonl'), `${badLineNight.join('\n')}\n`, 'utf8');
  });

  afterAll(() => {
    if (originalLaneMarker === undefined) {
      delete process.env.LANE_MARKER;
    } else {
      process.env.LANE_MARKER = originalLaneMarker;
    }
    if (tempRunsDir !== '') {
      rmSync(tempRunsDir, { recursive: true, force: true });
    }
  });

  it('renders a valid night sorted by job with warn markers, em-dashes, and matching JSON', async () => {
    const app = makeApp(tempRunsDir);

    const htmlRes = await app.request('/digest/2026-11-01');
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    const html = await htmlRes.text();

    // Uses Layout with lane banner.
    expect(html).toContain('ROUTE-TEST-MARKER');
    expect(html).toContain('lane-07');
    expect(html).toContain('2026-11-01');

    const expectedOrder = ['alpha/null-owner', 'beta/broken', 'gamma/flaky'] as const;
    expectJobsInOrder(html, expectedOrder);

    const alphaRow = findJobRow(html, 'alpha/null-owner');
    expect(alphaRow).toContain('—');
    expect(alphaRow).toContain('2026-11-02T02:00:00+01:00');
    expect(hasWarnClass(alphaRow)).toBe(false);

    const betaRow = findJobRow(html, 'beta/broken');
    expect(betaRow).toContain('lane-07');
    expect(betaRow).toContain('disk full');
    expect(betaRow).toContain('2026-11-02T01:00:00+01:00');
    expect(hasWarnClass(betaRow)).toBe(true);

    const gammaRow = findJobRow(html, 'gamma/flaky');
    expect(gammaRow).toContain('rook');
    expect(gammaRow).toContain('2026-11-01T23:10:00+01:00');
    expect(gammaRow).toContain('2026-11-01T23:15:00+01:00');
    expect(hasWarnClass(gammaRow)).toBe(true);

    const jsonRes = await app.request('/api/digest/2026-11-01');
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get('content-type')).toContain('application/json');
    const digest = (await jsonRes.json()) as NightDigest;

    expect(digest).toEqual({
      night: '2026-11-01',
      badLines: 0,
      counts: { ok: 2, retry: 3, fail: 1 },
      rows: [
        {
          job: 'alpha/null-owner',
          owner: null,
          runs: 1,
          retries: 0,
          lastStatus: 'ok',
          lastError: null,
          firstAt: '2026-11-02T02:00:00+01:00',
          lastAt: '2026-11-02T02:00:00+01:00',
        },
        {
          job: 'beta/broken',
          owner: 'lane-07',
          runs: 1,
          retries: 0,
          lastStatus: 'fail',
          lastError: 'disk full',
          firstAt: '2026-11-02T01:00:00+01:00',
          lastAt: '2026-11-02T01:00:00+01:00',
        },
        {
          job: 'gamma/flaky',
          owner: 'rook',
          runs: 4,
          retries: 3,
          lastStatus: 'ok',
          lastError: 'upstream 503',
          firstAt: '2026-11-01T23:10:00+01:00',
          lastAt: '2026-11-01T23:15:00+01:00',
        },
      ],
    });
    expectJobsInOrder(
      html,
      digest.rows.map((row) => row.job),
    );
  });

  it('returns 404 on both HTML and JSON routes for a missing night', async () => {
    const app = makeApp(tempRunsDir);

    const htmlRes = await app.request('/digest/2099-01-01');
    expect(htmlRes.status).toBe(404);

    const jsonRes = await app.request('/api/digest/2099-01-01');
    expect(jsonRes.status).toBe(404);
  });

  it('renders nothing ran and empty JSON rows for an empty night file', async () => {
    const app = makeApp(tempRunsDir);

    const htmlRes = await app.request('/digest/2026-11-02');
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html.toLowerCase()).toContain('nothing ran');

    const jsonRes = await app.request('/api/digest/2026-11-02');
    expect(jsonRes.status).toBe(200);
    const digest = (await jsonRes.json()) as NightDigest;
    expect(digest).toEqual({
      night: '2026-11-02',
      rows: [],
      badLines: 0,
      counts: { ok: 0, retry: 0, fail: 0 },
    });
  });

  it('counts a bad JSONL line without throwing and keeps valid rows', async () => {
    const app = makeApp(tempRunsDir);

    const htmlRes = await app.request('/digest/2026-11-03');
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toMatch(/(?:\b1\b[^<\n]*bad\s*line|bad\s*lines?[^<\n]*\b1\b)/i);
    expectJobsInOrder(html, ['alpha/check', 'zulu/sync']);

    const jsonRes = await app.request('/api/digest/2026-11-03');
    expect(jsonRes.status).toBe(200);
    const digest = (await jsonRes.json()) as NightDigest;
    expect(digest.badLines).toBe(1);
    expect(digest.counts).toEqual({ ok: 2, retry: 0, fail: 0 });
    expect(digest.rows.map((row) => row.job)).toEqual(['alpha/check', 'zulu/sync']);
  });

  it('serves the read-only runs/2026-10-28 fixture identically on page and API, and links nights on /', async () => {
    const app = makeApp('runs');
    const expectedJobs = [
      'digest/render',
      'fixtures/refresh',
      'lane/sync',
      'notes/backup',
      'rig/rotate-logs',
    ] as const;

    const htmlRes = await app.request('/digest/2026-10-28');
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expectJobsInOrder(html, expectedJobs);
    expect(html).toMatch(/(?:\b1\b[^<\n]*bad\s*line|bad\s*lines?[^<\n]*\b1\b)/i);
    expect(findJobRow(html, 'digest/render')).toContain('—');
    expect(findJobRow(html, 'digest/render')).toContain('2026-10-29T05:41:09+01:00');
    expect(hasWarnClass(findJobRow(html, 'fixtures/refresh'))).toBe(true);
    expect(hasWarnClass(findJobRow(html, 'notes/backup'))).toBe(true);

    const jsonRes = await app.request('/api/digest/2026-10-28');
    expect(jsonRes.status).toBe(200);
    const digest = (await jsonRes.json()) as NightDigest;
    expect(digest.night).toBe('2026-10-28');
    expect(digest.badLines).toBe(1);
    expect(digest.counts).toEqual({ ok: 10, retry: 4, fail: 1 });
    expect(digest.rows.map((row) => row.job)).toEqual([...expectedJobs]);
    expectJobsInOrder(
      html,
      digest.rows.map((row) => row.job),
    );

    const boardRes = await app.request('/');
    expect(boardRes.status).toBe(200);
    const boardHtml = await boardRes.text();

    const night28Entry = findNightEntry(boardHtml, '2026-10-28');
    expect(night28Entry).toContain('10');
    expect(night28Entry).toContain('4');
    expect(night28Entry).toContain('1');
    expect(night28Entry).toContain('ok');
    expect(night28Entry).toContain('retry');
    expect(night28Entry).toContain('fail');

    const night27Entry = findNightEntry(boardHtml, '2026-10-27');
    expect(night27Entry).toContain('7');
    expect(night27Entry).toContain('0');
    expect(night27Entry).toContain('ok');
    expect(night27Entry).toContain('retry');
    expect(night27Entry).toContain('fail');
  });
});
