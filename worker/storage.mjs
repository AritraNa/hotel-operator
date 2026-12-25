import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const runtimeDir = join(process.cwd(), '.runtime');
export const statePath = join(runtimeDir, 'state.json');
export const controlPath = join(runtimeDir, 'control.json');
export const manualActionsPath = join(runtimeDir, 'manual-actions.ndjson');
export const noticeReviewsPath = join(runtimeDir, 'notice-reviews.ndjson');

export async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { return fallback; }
}

export async function writeJson(path, value) {
  await mkdir(runtimeDir, { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2));
  await rename(temp, path);
}

export async function readManualActions() {
  try { return (await readFile(manualActionsPath, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
  catch { return []; }
}

export async function readNoticeReviews() {
  try { return (await readFile(noticeReviewsPath, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
  catch { return []; }
}

export function freshState() {
  return {
    running: false, mode: null, status: null, hotelTime: null,
    rooms: [], bookings: [], events: [], actions: [], notices: [],
    cursor: 0, dayFingerprint: null, probeDay: false, seenEvents: [], processedMessages: [], pendingMessages: [], pendingArrivals: [], arrivedAt: {}, provisionalAssignments: {}, reservedRooms: {}, seenManualActions: [],
    cleaningJobs: {}, dirtySince: {}, repairJob: null, repairQueue: [], pendingRepairMessages: [], unavailableRooms: [], unavailableUntil: {}, handledNotices: [],
    error: null, lastUpdated: null, pid: null,
  };
}
