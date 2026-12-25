import { NextRequest, NextResponse } from 'next/server';
import { HotelClient } from '../../../worker/hotel.mjs';
import { appendFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { manualActionsPath, runtimeDir } from '../../../worker/storage.mjs';

export const runtime = 'nodejs';
const validTopics = new Set(['room_problem', 'noise', 'late_arrival', 'early_checkin', 'refund', 'lost_property', 'safety', 'question']);
const validRoom = (room: unknown) => Number.isInteger(Number(room)) && /^[1-4]0[1-5]$/.test(String(room));

export async function POST(request: NextRequest) {
  if (!process.env.HOTEL_API_KEY) return NextResponse.json({ error: 'Set HOTEL_API_KEY first' }, { status: 400 });
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  let endpoint: string;
  let payload: Record<string, unknown>;
  if (body.type === 'assign' && body.booking_id && validRoom(body.room)) {
    endpoint = '/assign'; payload = { booking_id: body.booking_id, room: Number(body.room) };
  } else if ((body.type === 'clean' || body.type === 'repair') && validRoom(body.room)) {
    endpoint = `/${body.type}`; payload = { room: Number(body.room) };
  } else if (body.type === 'reply' && body.message_id && typeof body.text === 'string' && body.text.trim()) {
    const topics = Array.isArray(body.topics) ? body.topics.filter((topic): topic is string => typeof topic === 'string' && validTopics.has(topic)) : [];
    endpoint = '/reply';
    payload = { message_id: body.message_id, text: body.text.trim(), topics, escalate: topics.includes('refund') || topics.includes('safety') };
  } else return NextResponse.json({ error: 'Invalid action details' }, { status: 400 });
  try {
    const result = await new HotelClient().post(endpoint, payload);
    await mkdir(runtimeDir, { recursive: true });
    await appendFile(manualActionsPath, `${JSON.stringify({ id: randomUUID(), at: result.hotel_time, wallTime: new Date().toISOString(), type: `manual ${body.type}`, detail: JSON.stringify(payload), endpoint, payload, ok: true })}\n`);
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Action failed' }, { status: 502 });
  }
}
