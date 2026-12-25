import { NextRequest, NextResponse } from 'next/server';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { controlPath, freshState, manualActionsPath, noticeReviewsPath, readJson, statePath, writeJson } from '../../../worker/storage.mjs';

export const runtime = 'nodejs';

function alive(pid: number | null) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export async function POST(request: NextRequest) {
  let body: { action?: string };
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  let state = await readJson(statePath, freshState());
  if (body.action === 'stop') {
    await writeJson(controlPath, { stop: true });
    return NextResponse.json({ ok: true });
  }
  if (body.action !== 'start') return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  if (!process.env.HOTEL_API_KEY) return NextResponse.json({ error: 'Set HOTEL_API_KEY in .env.local first' }, { status: 400 });
  if (alive(state.pid)) return NextResponse.json({ error: 'The operator is already running' }, { status: 409 });
  const previousStatus = String(state.status?.status || state.status?.state || state.status?.day_status || '').toLowerCase();
  if (state.status?.finished || state.status?.day_finished || ['finished', 'completed', 'ended'].includes(previousStatus)) {
    state = freshState();
    await writeFile(manualActionsPath, '');
    await writeFile(noticeReviewsPath, '');
  }
  await writeJson(controlPath, { stop: false });
  const child = spawn(process.execPath, [join(process.cwd(), 'worker/run.mjs')], {
    cwd: process.cwd(), env: process.env, detached: true, stdio: 'ignore',
  });
  child.unref();
  state.pid = child.pid;
  state.running = true;
  state.error = null;
  await writeJson(statePath, state);
  return NextResponse.json({ ok: true, pid: child.pid });
}
