import { readFile, writeFile } from 'node:fs/promises';
import { cycle } from './engine.mjs';
import { HotelClient } from './hotel.mjs';
import { controlPath, freshState, manualActionsPath, noticeReviewsPath, readJson, readManualActions, statePath, writeJson } from './storage.mjs';

// Running from the command line should work without Next.js loading .env.local.
if (!process.env.HOTEL_API_KEY) {
  try {
    const env = await readFile('.env.local', 'utf8');
    for (const line of env.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  } catch { /* An environment variable can provide the key instead. */ }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let state = await readJson(statePath, freshState());
for (const [key, value] of Object.entries(freshState())) if (state[key] == null) state[key] = value;
state.running = true;
state.pid = process.pid;
state.error = null;
state.probeDay = true;
await writeJson(statePath, state);

try {
  const client = new HotelClient();
  while (true) {
    const control = await readJson(controlPath, {});
    if (control.stop) break;
    try {
      for (const action of await readManualActions()) {
        if (state.seenManualActions.includes(action.id)) continue;
        const payload = action.payload || {};
        if (action.endpoint === '/reply') {
          const id = String(payload.message_id);
          if (!state.processedMessages.includes(id)) state.processedMessages.push(id);
          state.pendingMessages = state.pendingMessages.filter(item => String(item.data?.message_id) !== id);
        }
        if (action.endpoint === '/assign') {
          const id = String(payload.booking_id);
          const booking = state.bookings.find(item => String(item.booking_id) === id);
          if (booking) booking.room = Number(payload.room);
          state.pendingArrivals = state.pendingArrivals.filter(item => item !== id);
        }
        if (action.endpoint === '/clean') state.cleaningJobs[String(payload.room)] = true;
        if (action.endpoint === '/repair' && !state.repairJob) state.repairJob = { room: payload.room, manual: true };
        state.seenManualActions.push(action.id);
      }
      state.seenManualActions = state.seenManualActions.slice(-300);
      state = await cycle(state, client);
      if (state.dayReset) {
        await writeFile(manualActionsPath, '');
        await writeFile(noticeReviewsPath, '');
        state.dayReset = false;
      }
      await writeJson(statePath, state);
      if (!state.running) break;
    } catch (error) {
      state.error = error.message;
      state.lastUpdated = new Date().toISOString();
      await writeJson(statePath, state);
    }
    await sleep(1800);
  }
} catch (error) {
  state.error = error.message;
} finally {
  state.running = false;
  state.pid = null;
  state.lastUpdated = new Date().toISOString();
  await writeJson(statePath, state);
}
