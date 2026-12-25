import { HotelClient } from './hotel.mjs';
import { freshState } from './storage.mjs';

const order = { single: 1, double: 2, family: 3 };
const typeRank = value => order[String(value || '').toLowerCase()] || 0;
const requiredRank = booking => Math.max(typeRank(booking.room_type), /\b(family room|need a family|with (?:our )?(?:kids|children)|two (?:kids|children))\b/i.test(String(booking.comment || '')) ? 3 : 0);
const eventFingerprint = event => event ? JSON.stringify({ id: event.event_id, type: event.type, at: event.occurred_at, data: event.data }) : null;
const timeMinutes = value => {
  const match = String(value || '').match(/(\d{1,2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};
const arrivalMinutes = value => {
  const match = String(value || '').toLowerCase().match(/(\d{1,2}):(\d{2})\s*(am|pm)?/);
  if (!match) return null;
  let hour = Number(match[1]);
  if (match[3] === 'pm' && hour < 12) hour += 12;
  if (match[3] === 'am' && hour === 12) hour = 0;
  return hour * 60 + Number(match[2]);
};
const arrayOf = (value, key) => Array.isArray(value) ? value : Array.isArray(value?.[key]) ? value[key] : [];
const idOf = value => String(value ?? '');

function log(state, type, detail, ok = true) {
  state.actions.unshift({ at: state.hotelTime, wallTime: new Date().toISOString(), type, detail, ok });
  state.actions = state.actions.slice(0, 100);
}

function bookingId(data) { return idOf(data?.booking_id ?? data?.booking?.booking_id); }

function mergeBooking(state, patch) {
  const item = patch?.booking || patch;
  const id = bookingId(item);
  if (!id) return;
  const index = state.bookings.findIndex(b => bookingId(b) === id);
  if (index < 0) state.bookings.push({ ...item, booking_id: id });
  else {
    const previous = state.bookings[index];
    const terminal = ['cancelled', 'checked_out', 'checked-out'].includes(String(previous.status || '').toLowerCase());
    state.bookings[index] = { ...previous, ...item, booking_id: id };
    if (terminal && !['cancelled', 'checked_out', 'checked-out'].includes(String(item.status || '').toLowerCase())) {
      state.bookings[index].status = previous.status;
      state.bookings[index].room = previous.room;
    }
  }
}

function mergeReportBooking(state, booking) {
  const id = bookingId(booking);
  if (!id) return;
  const index = state.bookings.findIndex(b => bookingId(b) === id);
  if (index < 0) state.bookings.push({ ...booking, booking_id: id });
  else state.bookings[index] = { ...booking, ...state.bookings[index] };
}

function consumeEvent(state, event) {
  const data = event.data || {};
  const id = bookingId(data);
  if (event.type === 'booking.created') mergeBooking(state, data);
  if (event.type === 'message.received' && data.message_id && !state.processedMessages.includes(idOf(data.message_id)) && !state.pendingMessages.some(item => idOf(item.data?.message_id) === idOf(data.message_id))) state.pendingMessages.push(event);
  if (event.type === 'booking.changed') mergeBooking(state, { ...data, ...(data.changed || {}) });
  if (event.type === 'booking.cancelled' && id) mergeBooking(state, { booking_id: id, status: 'cancelled', room: null });
  if (event.type === 'booking.cancelled' && id) for (const [room, reservedId] of Object.entries(state.reservedRooms)) if (reservedId === id) delete state.reservedRooms[room];
  if (event.type === 'guest.arrived' && id) {
    const existing = state.bookings.find(item => bookingId(item) === id);
    if (['cancelled', 'checked_out', 'checked-out'].includes(String(existing?.status || '').toLowerCase())) return;
    mergeBooking(state, { booking_id: id, status: 'arrived' });
    if (!state.pendingArrivals.includes(id)) state.pendingArrivals.push(id);
    state.arrivedAt[id] = event.occurred_at || state.hotelTime;
    for (const [room, reservedId] of Object.entries(state.reservedRooms)) if (reservedId === id) delete state.reservedRooms[room];
  }
  if (event.type === 'guest.checked_out' && id) {
    mergeBooking(state, { booking_id: id, status: 'checked_out' });
    state.pendingArrivals = state.pendingArrivals.filter(value => value !== id);
    if (data.room) state.dirtySince[String(data.room)] = event.occurred_at || state.hotelTime;
    for (const [room, reservedId] of Object.entries(state.reservedRooms)) if (reservedId === id) delete state.reservedRooms[room];
  }
  if (event.type === 'cleaning.finished') {
    delete state.cleaningJobs[String(data.room)];
    delete state.dirtySince[String(data.room)];
  }
  if (event.type === 'repair.finished') {
    if (String(state.repairJob?.room) === String(data.room)) state.repairJob = null;
  }
  if (event.type === 'notice') {
    state.notices.unshift({ id: event.event_id, at: event.occurred_at, text: data.text || event.text || '' });
    state.notices = state.notices.slice(0, 10);
    log(state, 'notice', data.text || event.text || 'New hotel notice');
  }
}

function classify(text) {
  const t = text.toLowerCase();
  const match = re => re.test(t);
  const topics = [];
  const fixture = match(/\b(air condition\w*|ac|heat\w*|toilet|bath|shower|ducha|tap|water|agua|light|power|socket|electric\w*|door|lock|window|tv|wifi|wi.fi)\b/);
  const fault = match(/\b(broken|not working|doesn.t work|stopped working|fault\w*|leak\w*|no hot water|no water|low water|poca agua|no funciona|arreglar|burning smell|smells? of burning|sparks?|dead|out of order)\b/);
  if ((fixture && fault) || match(/\b(room|bathroom|shower)\s+(?:is\s+)?(?:broken|flooded)\b/)) topics.push('room_problem');
  if (match(/\b(noise|noisy|loud|music|shouting|ruido)\b/)) topics.push('noise');
  if (match(/\b(late arrival|arriv(e|ing) late|late check.in|flight.{0,25}delay\w*|delayed flight|after.hours)\b/) || match(/\b(?:around|about|after)\s*(?:10|11|12)\s*(?:pm|p\.m\.)\b/)) topics.push('late_arrival');
  if (match(/\b(early check.in|check.in early|arriv(e|ing) early|before check.in|check.in before|into (?:the |my |our )?room.{0,35}before check.in)\b/)) topics.push('early_checkin');
  if (match(/\b(refund|money back|compensation|discount|reimburse)\b/)) topics.push('refund');
  if (match(/\b(lost|left behind|left my|left a|forgot|misplaced).{0,45}\b(bag|phone|wallet|property|item|belonging|key|jacket|coat|clothes|glasses|watch|passport)\b|\b(lost property|handed it in)\b/)) topics.push('lost_property');
  if (match(/\b(hurt|injur\w*|bleed\w*|fire|smoke|gas|sparks|unsafe|danger\w*|emergency|assault|threat\w*|slip|fall|electrocut\w*|burning smell|smells? of burning|exposed wires?)\b/)) topics.push('safety');
  if (!topics.length || match(/\?|\b(what time|where is|how much|can you|could you|please tell|is there)\b/)) topics.push('question');
  return { topics, escalate: topics.includes('refund') || topics.includes('safety') };
}

function replyText(topics, original = '') {
  if (topics.includes('safety')) return 'I am sorry this happened. Please move to a safe place and contact the on-site team immediately if there is any immediate danger. I have escalated this to the manager for urgent attention.';
  if (topics.includes('refund')) return 'I am sorry about your experience. I have passed your request to the manager, who is the person able to decide on any refund. We will follow up as soon as possible.';
  if (topics.includes('room_problem')) {
    if (/\b(ducha|agua|arreglar|funciona)\b/i.test(original)) return 'Lamento el problema de la habitación. He avisado al equipo de reparaciones para que revise la ducha. Si hay algún peligro inmediato, contacte con el personal del hotel.';
    return 'I am sorry there is a problem in your room. I have flagged it for repair and our team is looking into it. Please let the on-site team know if it becomes urgent.';
  }
  if (topics.includes('noise')) return 'I am sorry the noise is disturbing you. I have alerted the on-site team so they can look into it.';
  if (topics.includes('lost_property')) return 'I am sorry you are missing an item. I have alerted the on-site team to check for it; please share a description and where you last saw it.';
  if (topics.includes('late_arrival')) return 'Thank you for letting us know about your later arrival. We have noted it on your booking. Please confirm after-hours access with the on-site team if you expect to arrive after 10pm.';
  if (topics.includes('early_checkin')) return 'Thank you for asking. Early check-in depends on when a suitable clean room is available; the on-site team can confirm on the day.';
  return 'Thank you for your message. The on-site team has been informed and will follow up with you.';
}

function roomNumber(room) { return Number(room.room ?? room.number); }
function roomReserved(state, room) {
  const number = roomNumber(room);
  return Boolean(state.reservedRooms[String(number)]) || state.bookings.some(booking => Number(booking.room) === number && ['expected', 'booked', 'confirmed', 'arrived'].includes(String(booking.status || '').toLowerCase()));
}
function activeCleaners(state) {
  return new Set([...Object.keys(state.cleaningJobs), ...state.rooms.filter(room => room.cleaner_inside).map(room => String(roomNumber(room)))]).size;
}
function requestedFloor(comment = '') {
  const text = String(comment).toLowerCase();
  if (/ground floor|first floor|floor 1|1st floor/.test(text)) return 1;
  if (/second floor/.test(text)) return 2;
  if (/third floor/.test(text)) return 3;
  if (/fourth floor/.test(text)) return 4;
  const match = text.match(/(?:floor\s*|(?:on\s+the\s+))(2|3|4)(?:nd|rd|th)?(?:\s+floor)?|\b(2nd|3rd|4th)\s+floor/);
  return match ? Number(match[1] || match[2][0]) : null;
}

function roomRank(room, booking) {
  const number = roomNumber(room);
  const comment = String(booking.comment || '').toLowerCase();
  const exact = comment.match(/\broom\s+([1-4]0[1-5])\b/);
  const floor = requestedFloor(comment);
  const avoidFloor = /\b(?:not|avoid|no|away from)\s+(?:on\s+)?(?:the\s+)?(?:ground\s+floor|first\s+floor|[1-4](?:st|nd|rd|th)?\s+floor|floor\s+[1-4])\b/.test(comment);
  if (exact && /(?:avoid|not|no|away from)\s+room\s+[1-4]0[1-5]/.test(comment) && number === Number(exact[1])) return Infinity;
  if (floor && avoidFloor && Number(room.floor) === floor) return Infinity;
  if (floor && !avoidFloor) {
    if (/\b(nothing above|not above|no higher than|or lower|at most|no more than)\b/.test(comment) && Number(room.floor) > floor) return Infinity;
    else if (/\b(or higher|or above|at least)\b/.test(comment) && Number(room.floor) < floor) return Infinity;
    else if (!/\b(nothing above|not above|no higher than|or lower|at most|no more than|or higher|or above|at least)\b/.test(comment) && Number(room.floor) !== floor) return Infinity;
  }
  if ((booking.step_free || /wheelchair|step.free|no stairs|cannot use stairs|can.t use stairs/.test(comment)) && Number(room.floor) !== 1) return Infinity;
  if (!typeRank(room.type) || !requiredRank(booking) || typeRank(room.type) < requiredRank(booking)) return Infinity;
  let score = (typeRank(room.type) - requiredRank(booking)) * 10;
  if (exact && number === Number(exact[1])) score -= 8;
  if (/high floor|upper floor/.test(comment)) score += (4 - Number(room.floor)) * 2;
  if (/low floor|lower floor/.test(comment)) score += (Number(room.floor) - 1) * 2;
  score += number / 1000;
  return score;
}

async function perform(state, client, type, path, body) {
  try {
    await client.post(path, body);
    log(state, type, JSON.stringify(body));
    return true;
  } catch (error) {
    log(state, type, `${JSON.stringify(body)} — ${error.message}`, false);
    return false;
  }
}

export async function cycle(state = freshState(), client = new HotelClient()) {
  const defaults = freshState();
  for (const [key, value] of Object.entries(defaults)) if (state[key] == null) state[key] = value;
  const legacyCursor = !Number.isFinite(Number(state.cursor));
  if (legacyCursor) {
    state.seenEvents = [...new Set([...state.seenEvents, ...state.events.map(event => idOf(event.event_id))])];
    state.cursor = 0;
  }
  const status = await client.get('/status');
  if (state.probeDay && (Number(state.cursor) > 0 || legacyCursor)) {
    const probe = arrayOf(await client.get('/events?after=0'), 'events');
    const first = [...probe].sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0))[0];
    const fingerprint = eventFingerprint(first);
    const oldFirst = first && state.events.find(event => idOf(event.event_id) === idOf(first.event_id));
    const changed = fingerprint && (state.dayFingerprint ? fingerprint !== state.dayFingerprint : oldFirst ? fingerprint !== eventFingerprint(oldFirst) : true);
    const newDayStart = !fingerprint && timeMinutes(status.hotel_time) != null && timeMinutes(status.hotel_time) <= 6 * 60 + 15;
    if (changed || newDayStart) {
      const { pid, running } = state;
      state = freshState();
      state.pid = pid;
      state.running = running;
      state.dayReset = true;
    } else if (!state.dayFingerprint && fingerprint) state.dayFingerprint = fingerprint;
  }
  state.probeDay = false;
  const now = timeMinutes(status.hotel_time);
  const previous = timeMinutes(state.hotelTime);
  const futureEvent = state.events.some(event => {
    const occurred = timeMinutes(event.occurred_at);
    return now != null && occurred != null && occurred > now + 5;
  });
  if (now != null && ((previous != null && now + 5 < previous) || futureEvent)) {
    const { pid, running } = state;
    state = freshState();
    state.pid = pid;
    state.running = running;
    state.dayReset = true;
  }
  state.status = status;
  state.mode = status.mode || status.run_type || state.mode;
  state.hotelTime = status.hotel_time || state.hotelTime;
  const statusValue = String(status.status || status.state || status.day_status || '').toLowerCase();
  if (status.finished === true || status.day_finished === true || ['finished', 'completed', 'ended'].includes(statusValue)) {
    state.running = false;
    state.lastUpdated = new Date().toISOString();
    return state;
  }

  const bookingResponse = await client.get('/bookings');
  for (const booking of arrayOf(bookingResponse, 'bookings')) mergeReportBooking(state, booking);
  let eventsResponse = {};
  for (let page = 0; page < 10; page++) {
    const before = state.cursor;
    eventsResponse = await client.get(`/events?after=${encodeURIComponent(state.cursor)}`);
    const events = arrayOf(eventsResponse, 'events');
    if (Number(state.cursor) === 0 && events.length && !state.dayFingerprint) state.dayFingerprint = eventFingerprint([...events].sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0))[0]);
    for (const event of events) {
      const id = idOf(event.event_id);
      if (!id || !state.seenEvents.includes(id)) {
        consumeEvent(state, event);
        state.events.unshift(event);
        if (id) state.seenEvents.push(id);
      }
      state.cursor = event.seq ?? event.event_id ?? state.cursor;
    }
    state.events = state.events.slice(0, 100);
    state.seenEvents = state.seenEvents.slice(-1000);
    if (eventsResponse.next != null) state.cursor = eventsResponse.next;
    if (events.length < 50 || state.cursor === before) break;
  }
  const roomResponse = await client.get('/rooms');
  state.rooms = arrayOf(roomResponse, 'rooms');
  state.hotelTime = roomResponse.hotel_time || eventsResponse.hotel_time || bookingResponse.hotel_time || state.hotelTime;
  for (const id of state.pendingArrivals) {
    if (!state.arrivedAt[id]) state.arrivedAt[id] = state.events.find(event => event.type === 'guest.arrived' && bookingId(event.data) === id)?.occurred_at || state.hotelTime;
  }
  for (const [room, until] of Object.entries(state.unavailableUntil)) {
    if (timeMinutes(state.hotelTime) >= until) {
      state.unavailableRooms = state.unavailableRooms.filter(number => number !== Number(room));
      delete state.unavailableUntil[room];
    }
  }

  // Notices vary by run. Carry out unambiguous room instructions immediately,
  // and leave the full notice visible for decisions that need human judgment.
  for (const notice of [...state.notices].reverse()) {
    if (state.handledNotices.includes(String(notice.id))) continue;
    const text = String(notice.text || '').toLowerCase();
    const numbers = [...text.matchAll(/\b[1-4]0[1-5]\b/g)].map(match => Number(match[0]));
    const affected = [...new Set(numbers)].map(number => state.rooms.find(item => roomNumber(item) === number)).filter(Boolean);
    notice.bookingIds = [...new Set([...(notice.bookingIds || []), ...affected.map(room => {
      const occupant = String(room.occupied_by || '');
      const booking = state.bookings.find(item => bookingId(item) === occupant) || state.bookings.find(item => Number(item.room) === roomNumber(room) && !['cancelled', 'checked_out', 'checked-out'].includes(String(item.status || '').toLowerCase()));
      return booking ? bookingId(booking) : /^B\d+$/i.test(occupant) ? occupant : '';
    }).filter(Boolean)])];
    let resolved = true;
    let recognized = false;
    const mustVacate = /out of service|unavailable|unsafe|must be vacated|must be empty|need to be moved|relocat|evacuat|do not use|closed/.test(text);
    const needsClean = /clean|dirty|housekeep/.test(text);
    const needsRepair = /repair|broken|fault|not working|leak|maintenance/.test(text);
    const deadline = timeMinutes(text.match(/(?:at|by|until)\s+(\d{1,2}:\d{2})/)?.[1]);
    const hold = /one hour|1 hour/.test(text) ? 60 : Number(text.match(/for\s+(\d+)\s+hours?/)?.[1] || 0) * 60;
    if (deadline != null && hold && timeMinutes(state.hotelTime) >= deadline + hold) {
      state.handledNotices.push(String(notice.id));
      continue;
    }
    for (const roomState of affected) {
      const room = roomNumber(roomState);
      if (mustVacate) {
        recognized = true;
        if (!state.unavailableRooms.includes(room)) state.unavailableRooms.push(room);
        if (deadline != null && hold) state.unavailableUntil[String(room)] = deadline + hold;
      }
      if (needsRepair) {
        recognized = true;
        if (!state.repairQueue.some(item => Number(item.room) === room) && Number(state.repairJob?.room) !== room) state.repairQueue.push({ room, noticeId: notice.id });
      }
      if (mustVacate && (roomState.occupied_by || roomReserved(state, roomState))) {
        const booking = state.bookings.find(item => Number(item.room) === room);
        const candidate = booking && state.rooms.filter(item => !item.occupied_by && !roomReserved(state, item) && item.clean && !item.cleaner_inside && !state.unavailableRooms.includes(roomNumber(item)) && Number.isFinite(roomRank(item, booking))).sort((a, b) => roomRank(a, booking) - roomRank(b, booking))[0];
        if (candidate && await perform(state, client, 'notice relocation', '/assign', { booking_id: booking.booking_id, room: roomNumber(candidate) })) {
          const occupied = Boolean(roomState.occupied_by);
          roomState.occupied_by = null;
          if (occupied) { roomState.clean = false; state.dirtySince[String(room)] = state.hotelTime; candidate.occupied_by = booking.booking_id; }
          if (state.reservedRooms[String(room)]) { delete state.reservedRooms[String(room)]; state.reservedRooms[String(roomNumber(candidate))] = booking.booking_id; }
          booking.room = roomNumber(candidate);
        } else resolved = false;
      }
      if (needsClean) {
        recognized = true;
        if (!roomState.clean && !roomState.cleaner_inside && !state.cleaningJobs[String(room)]) {
          if (roomState.occupied_by || activeCleaners(state) >= 2) resolved = false;
          else if (await perform(state, client, 'notice cleaning', '/clean', { room })) state.cleaningJobs[String(room)] = true;
          else resolved = false;
        }
      }
    }
    if (recognized && resolved) state.handledNotices.push(String(notice.id));
  }
  state.handledNotices = state.handledNotices.slice(-100);

  // Reply once per message, and arrange repair independently of the reply.
  const messages = state.pendingMessages.filter(event => !state.processedMessages.includes(idOf(event.data?.message_id)));
  messages.sort((a, b) => Number(classify(String(b.data?.text || '')).topics.includes('safety')) - Number(classify(String(a.data?.text || '')).topics.includes('safety')) || String(a.occurred_at || '').localeCompare(String(b.occurred_at || '')) || Number(a.event_id) - Number(b.event_id));
  for (const event of messages) {
    if (event.type !== 'message.received') continue;
    const data = event.data || {};
    const messageId = idOf(data.message_id);
    if (!messageId || state.processedMessages.includes(messageId)) continue;
    const { topics, escalate } = classify(String(data.text || ''));
    const body = { message_id: data.message_id, text: replyText(topics, String(data.text || '')), topics, escalate };
    if (await perform(state, client, 'reply', '/reply', body)) {
      state.processedMessages.push(messageId);
      state.pendingMessages = state.pendingMessages.filter(item => idOf(item.data?.message_id) !== messageId);
    }
    if (topics.includes('room_problem')) {
      if (!state.pendingRepairMessages.some(item => item.messageId === messageId)) state.pendingRepairMessages.push({ bookingId: bookingId(data), messageId });
    }
  }
  state.processedMessages = state.processedMessages.slice(-300);
  for (const item of [...state.pendingRepairMessages]) {
    const booking = state.bookings.find(b => bookingId(b) === item.bookingId);
    const room = booking?.room || state.rooms.find(r => idOf(r.occupied_by) === item.bookingId)?.room;
    if (!room) continue;
    if (!state.repairQueue.some(job => String(job.room) === String(room)) && String(state.repairJob?.room) !== String(room)) state.repairQueue.push({ room, messageId: item.messageId });
    state.pendingRepairMessages = state.pendingRepairMessages.filter(job => job.messageId !== item.messageId);
  }
  if (!state.repairJob && state.repairQueue.length) {
    const job = state.repairQueue[0];
    if (await perform(state, client, 'repair', '/repair', { room: job.room })) {
      state.repairJob = job;
      state.repairQueue.shift();
    }
  }

  // Recheck all assigned rooms after booking changes, including reservations
  // and provisional assignments made while the hourly report was incomplete.
  for (const booking of state.bookings) {
    if (!booking.room || !booking.room_type || ['cancelled', 'checked_out', 'checked-out'].includes(String(booking.status || '').toLowerCase())) continue;
    const id = bookingId(booking);
    const room = Number(booking.room);
    const current = state.rooms.find(item => roomNumber(item) === room);
    if (current && Number.isFinite(roomRank(current, booking))) {
      delete state.provisionalAssignments[id];
      continue;
    }
    const candidate = state.rooms.filter(item => !item.occupied_by && !roomReserved(state, item) && item.clean && !item.cleaner_inside && !state.unavailableRooms.includes(roomNumber(item)) && Number.isFinite(roomRank(item, booking))).sort((a, b) => roomRank(a, booking) - roomRank(b, booking))[0];
    if (candidate && await perform(state, client, 'correct unsuitable room', '/assign', { booking_id: booking.booking_id, room: roomNumber(candidate) })) {
      const occupied = Boolean(current?.occupied_by);
      if (current) {
        current.occupied_by = null;
        if (occupied) { current.clean = false; state.dirtySince[String(room)] = state.hotelTime; }
      }
      if (occupied) candidate.occupied_by = booking.booking_id;
      const reserved = Boolean(state.reservedRooms[String(room)]) || ['expected', 'booked', 'confirmed'].includes(String(booking.status || '').toLowerCase());
      delete state.reservedRooms[String(room)];
      if (reserved) state.reservedRooms[String(roomNumber(candidate))] = id;
      booking.room = roomNumber(candidate);
      delete state.provisionalAssignments[id];
    }
  }

  // Reserve scarce suitable rooms for a known arrival before a less constrained
  // guest (especially one with an incomplete report) takes the last option.
  const nowMinutes = timeMinutes(state.hotelTime);
  const upcoming = state.bookings.filter(booking => {
    const arrival = arrivalMinutes(booking.arrival_time);
    return booking.room_type && !booking.room && ['expected', 'booked', 'confirmed'].includes(String(booking.status || '').toLowerCase()) && arrival != null && nowMinutes != null && arrival >= nowMinutes && arrival <= nowMinutes + 180;
  });
  const optionsFor = booking => state.rooms.filter(room => !room.occupied_by && !roomReserved(state, room) && room.clean && !room.cleaner_inside && !state.unavailableRooms.includes(roomNumber(room)) && Number.isFinite(roomRank(room, booking))).sort((a, b) => roomRank(a, booking) - roomRank(b, booking));
  upcoming.sort((a, b) => optionsFor(a).length - optionsFor(b).length || arrivalMinutes(a.arrival_time) - arrivalMinutes(b.arrival_time));
  for (const booking of upcoming) {
    const options = optionsFor(booking);
    const constrained = booking.step_free || requiredRank(booking) === 3 || requestedFloor(booking.comment);
    if (!constrained || options.length === 0 || options.length > 2) continue;
    const room = roomNumber(options[0]);
    if (await perform(state, client, 'reserve', '/assign', { booking_id: booking.booking_id, room })) {
      booking.room = room;
      state.reservedRooms[String(room)] = bookingId(booking);
    }
  }

  // Narrowest choices first, so step-free and family guests keep scarce rooms.
  const arrivals = state.pendingArrivals.map(id => state.bookings.find(b => bookingId(b) === id)).filter(Boolean);
  arrivals.sort((a, b) => Number(b.step_free) - Number(a.step_free) || requiredRank(b) - requiredRank(a));
  for (const booking of arrivals) {
    const id = bookingId(booking);
    if (booking.room || booking.status === 'cancelled' || booking.status === 'checked_out') {
      state.pendingArrivals = state.pendingArrivals.filter(value => value !== id);
      continue;
    }
    const unknown = !booking.room_type;
    const arrived = timeMinutes(state.arrivedAt[id]);
    if (unknown && (arrived == null || timeMinutes(state.hotelTime) - arrived < 8)) continue;
    const candidates = state.rooms.filter(r => !r.occupied_by && !roomReserved(state, r) && r.clean && !r.cleaner_inside && !state.unavailableRooms.includes(roomNumber(r)) && (unknown || Number.isFinite(roomRank(r, booking)))).sort((a, b) => unknown ? typeRank(b.type) - typeRank(a.type) || (Number(a.floor) === 1 ? 0 : 1) - (Number(b.floor) === 1 ? 0 : 1) : roomRank(a, booking) - roomRank(b, booking));
    const chosen = candidates[0];
    if (!chosen) continue;
    const room = roomNumber(chosen);
    if (await perform(state, client, 'assign', '/assign', { booking_id: booking.booking_id, room })) {
      booking.room = room;
      chosen.occupied_by = booking.booking_id;
      if (unknown) state.provisionalAssignments[id] = room;
      state.pendingArrivals = state.pendingArrivals.filter(value => value !== id);
    }
  }

  const dirtyRooms = state.rooms.filter(room => !room.clean && !room.occupied_by && !room.cleaner_inside).sort((a, b) => String(state.dirtySince[String(roomNumber(a))] || '').localeCompare(String(state.dirtySince[String(roomNumber(b))] || '')));
  for (const room of dirtyRooms) {
    if (activeCleaners(state) >= 2) break;
    const number = roomNumber(room);
    if (state.cleaningJobs[String(number)]) continue;
    if (await perform(state, client, 'clean', '/clean', { room: number })) state.cleaningJobs[String(number)] = true;
  }
  state.lastUpdated = new Date().toISOString();
  state.error = null;
  return state;
}
