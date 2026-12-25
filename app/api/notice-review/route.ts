import { NextRequest, NextResponse } from 'next/server';
import { appendFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { noticeReviewsPath, readJson, runtimeDir, statePath } from '../../../worker/storage.mjs';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  let body: { noticeId?: string | number; note?: string };
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  const noticeId = String(body.noticeId || '');
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!noticeId || !note || note.length > 1000) return NextResponse.json({ error: 'A notice and a review note are required (maximum 1000 characters)' }, { status: 400 });
  const state = await readJson(statePath, { notices: [] });
  if (!state.notices?.some((notice: { id: string | number }) => String(notice.id) === noticeId)) return NextResponse.json({ error: 'Notice not found in the current day' }, { status: 404 });
  await mkdir(runtimeDir, { recursive: true });
  const review = { id: randomUUID(), noticeId, note, reviewedAt: new Date().toISOString() };
  await appendFile(noticeReviewsPath, `${JSON.stringify(review)}\n`);
  return NextResponse.json({ ok: true, review });
}
