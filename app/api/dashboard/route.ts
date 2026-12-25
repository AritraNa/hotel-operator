import { NextResponse } from 'next/server';
import { freshState, readJson, readManualActions, readNoticeReviews, statePath } from '../../../worker/storage.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const state = await readJson(statePath, freshState());
  const { cursor, dayFingerprint, probeDay, seenEvents, processedMessages, pendingMessages, pendingArrivals, arrivedAt, provisionalAssignments, reservedRooms, seenManualActions, cleaningJobs, dirtySince, repairJob, repairQueue, pendingRepairMessages, unavailableRooms, unavailableUntil, handledNotices, dayReset, pid, ...publicState } = state;
  const manualActions = await readManualActions();
  const noticeReviews = await readNoticeReviews();
  let running = false;
  if (pid) {
    try { process.kill(pid, 0); running = true; } catch { /* Old worker PID. */ }
  }
  const actions = [...(publicState.actions || []), ...manualActions.map(({ endpoint, payload, ...entry }) => entry)].sort((a, b) => String(b.wallTime || '').localeCompare(String(a.wallTime || ''))).slice(0, 100);
  const minute = (value: unknown) => { const match = String(value || '').match(/(\d{1,2}):(\d{2})/); return match ? Number(match[1]) * 60 + Number(match[2]) : -1; };
  const rawNotices = publicState.notices || [];
  const notices = rawNotices.map((notice: { id: string | number; at?: string; bookingIds?: string[]; [key: string]: unknown }, index: number) => {
    const nextNoticeAt = index > 0 ? minute(rawNotices[index - 1].at) : Infinity;
    const relocationIds = (publicState.actions || []).filter((action: { type?: string; at?: string }) => action.type === 'notice relocation' && minute(action.at) >= minute(notice.at) && minute(action.at) < nextNoticeAt).map((action: { detail?: string }) => {
      try { return String(JSON.parse(action.detail || '{}').booking_id || ''); } catch { return ''; }
    }).filter(Boolean);
    const review = [...noticeReviews].reverse().find((entry: { noticeId: string }) => entry.noticeId === String(notice.id));
    const handled = Array.isArray(handledNotices) && handledNotices.includes(String(notice.id));
    return { ...notice, bookingIds: [...new Set([...(notice.bookingIds || []), ...relocationIds])], reviewed: Boolean(review), reviewedAt: review?.reviewedAt || null, needsHuman: !handled && !review };
  });
  return NextResponse.json({ ...publicState, notices, actions, running, configured: Boolean(process.env.HOTEL_API_KEY) });
}
