import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DigestRow, JobStatus, NightCounts, ReadNight } from './types.js';

const SAFE_NIGHT_SLUG = /^[A-Za-z0-9_-]+$/;

type RunEvent = {
  at: string;
  job: string;
  status: JobStatus;
  owner: string | null;
  error: string | null;
};

function isJobStatus(value: unknown): value is JobStatus {
  return value === 'ok' || value === 'retry' || value === 'fail';
}

function isMissingFileError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function parseRunEvent(line: string): RunEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }

  const record = raw as Record<string, unknown>;
  const { at, job, status, owner, error } = record;

  if (typeof at !== 'string' || at.trim().length === 0) {
    return null;
  }
  if (typeof job !== 'string' || job.trim().length === 0) {
    return null;
  }
  if (!isJobStatus(status)) {
    return null;
  }
  if (owner !== null && typeof owner !== 'string') {
    return null;
  }
  if (error !== undefined && error !== null && typeof error !== 'string') {
    return null;
  }

  return {
    at,
    job,
    status,
    owner,
    error: typeof error === 'string' && error.trim().length > 0 ? error : null,
  };
}

export const readNight: ReadNight = (runsDir, night) => {
  if (!SAFE_NIGHT_SLUG.test(night)) {
    return null;
  }

  let content: string;
  try {
    content = readFileSync(join(runsDir, `${night}.jsonl`), 'utf8');
  } catch (err: unknown) {
    if (isMissingFileError(err)) {
      return null;
    }
    throw err;
  }

  const byJob = new Map<string, DigestRow>();
  const counts: NightCounts = { ok: 0, retry: 0, fail: 0 };
  let badLines = 0;

  for (const line of content.split(/\r?\n/)) {
    if (line.trim().length === 0) {
      continue;
    }

    const event = parseRunEvent(line);
    if (event === null) {
      badLines += 1;
      continue;
    }

    counts[event.status] += 1;

    const existing = byJob.get(event.job);
    if (existing === undefined) {
      byJob.set(event.job, {
        job: event.job,
        owner: event.owner,
        runs: 1,
        retries: event.status === 'retry' ? 1 : 0,
        lastStatus: event.status,
        lastError: event.error,
        firstAt: event.at,
        lastAt: event.at,
      });
    } else {
      existing.owner = event.owner;
      existing.runs += 1;
      if (event.status === 'retry') {
        existing.retries += 1;
      }
      existing.lastStatus = event.status;
      if (event.error !== null) {
        existing.lastError = event.error;
      }
      existing.lastAt = event.at;
    }
  }

  const rows = Array.from(byJob.values()).sort((a, b) =>
    a.job < b.job ? -1 : a.job > b.job ? 1 : 0,
  );

  return {
    night,
    rows,
    badLines,
    counts,
  };
};
