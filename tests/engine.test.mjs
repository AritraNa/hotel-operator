import test from 'node:test';
import assert from 'node:assert/strict';
import { cycle } from '../worker/engine.mjs';
import { freshState } from '../worker/storage.mjs';

class FakeHotel {
  constructor({ bookings = [], rooms = [], events = [] } = {}) {
    this.bookings = bookings;
    this.rooms = rooms;
    this.events = events;
    this.posts = [];
    this.failReplyOnce = false;
    this.hotelTime = '09:00';
  }
  async get(path) {
    if (path === '/status') return { status: 'running', hotel_time: this.hotelTime };
    if (path === '/bookings') return { bookings: this.bookings, hotel_time: this.hotelTime };
    if (path === '/rooms') return { rooms: this.rooms.map(room => ({ ...room })), hotel_time: this.hotelTime };
    if (path.startsWith('/events')) {
      const after = Number(new URL(`https://example.test${path}`).searchParams.get('after'));
      const events = this.events.filter(event => (event.seq ?? Number(event.event_id)) > after).slice(0, 50);
      return { events, next: events.at(-1)?.seq ?? events.at(-1)?.event_id ?? after, hotel_time: this.hotelTime };
    }
    throw new Error(`Unexpected GET ${path}`);
  }
  async post(path, body) {
    if (path === '/reply' && this.failReplyOnce) {
      this.failReplyOnce = false;
      throw new Error('Temporary API failure');
    }
    this.posts.push({ path, body });
    return { hotel_time: '09:01' };
  }
}

const room = (number, type, extra = {}) => ({ room: number, floor: Math.floor(number / 100), type, occupied_by: null, clean: true, cleaner_inside: false, ...extra });
const booking = (id, extra = {}) => ({ booking_id: id, guest: `Guest ${id}`, room_type: 'double', status: 'booked', room: null, step_free: false, comment: '', ...extra });
const event = (id, type, data) => ({ event_id: id, type, occurred_at: '09:00', data });

test('assigns a step-free arrival a clean first-floor room of sufficient size', async () => {
  const hotel = new FakeHotel({ bookings: [booking('B1', { step_free: true })], rooms: [room(101, 'single'), room(103, 'double'), room(203, 'double')], events: [event(1, 'guest.arrived', { booking_id: 'B1' })] });
  await cycle(freshState(), hotel);
  assert.deepEqual(hotel.posts.filter(post => post.path === '/assign'), [{ path: '/assign', body: { booking_id: 'B1', room: 103 } }]);
});

test('uses a provisional room when an arrived booking is absent from the hourly report, then corrects its size', async () => {
  const arrived = event(1, 'guest.arrived', { booking_id: 'B1' });
  arrived.occurred_at = '08:45';
  const hotel = new FakeHotel({ rooms: [room(104, 'double')], events: [arrived] });
  const state = freshState();
  await cycle(state, hotel);
  assert.deepEqual(hotel.posts.filter(post => post.path === '/assign')[0].body, { booking_id: 'B1', room: 104 });
  hotel.bookings = [booking('B1', { room_type: 'family', status: 'in_house' })];
  hotel.rooms[0].occupied_by = 'B1';
  hotel.rooms.push(room(205, 'family'));
  await cycle(state, hotel);
  assert.deepEqual(hotel.posts.filter(post => post.path === '/assign')[1].body, { booking_id: 'B1', room: 205 });
});

test('chooses a family room for an unknown arrival when one is available', async () => {
  const arrived = event(1, 'guest.arrived', { booking_id: 'B1' });
  arrived.occurred_at = '08:45';
  const hotel = new FakeHotel({ rooms: [room(101, 'single'), room(203, 'double'), room(305, 'family')], events: [arrived] });
  await cycle(freshState(), hotel);
  assert.equal(hotel.posts.find(post => post.path === '/assign')?.body.room, 305);
});

test('reserves the last suitable high-floor family room for a known future arrival', async () => {
  const known = booking('FAMILY', { room_type: 'family', comment: 'Floor 3 or higher', status: 'expected', arrival_time: '6:45pm' });
  const hotel = new FakeHotel({ bookings: [known], rooms: [room(104, 'double'), room(205, 'family'), room(305, 'family', { occupied_by: 'other' }), room(405, 'family')] });
  hotel.hotelTime = '16:00';
  const state = freshState();
  await cycle(state, hotel);
  assert.deepEqual(hotel.posts.find(post => post.path === '/assign')?.body, { booking_id: 'FAMILY', room: 405 });
  assert.equal(state.reservedRooms['405'], 'FAMILY');
  hotel.events = [event(1, 'guest.arrived', { booking_id: 'UNKNOWN' })];
  hotel.events[0].occurred_at = '16:00';
  hotel.hotelTime = '16:10';
  await cycle(state, hotel);
  assert.notEqual(hotel.posts.filter(post => post.path === '/assign').at(-1)?.body.room, 405);
});

test('uses an available fallback when a preferred room is occupied', async () => {
  const hotel = new FakeHotel({ bookings: [booking('B1', { comment: 'Please use room 304 if possible' })], rooms: [room(304, 'double', { occupied_by: 'other' }), room(303, 'double')], events: [event(1, 'guest.arrived', { booking_id: 'B1' })] });
  await cycle(freshState(), hotel);
  assert.equal(hotel.posts.find(post => post.path === '/assign')?.body.room, 303);
});

test('respects a negative floor comment', async () => {
  const hotel = new FakeHotel({ bookings: [booking('B1', { comment: 'Not on floor 3, please' })], rooms: [room(303, 'double'), room(203, 'double')], events: [event(1, 'guest.arrived', { booking_id: 'B1' })] });
  await cycle(freshState(), hotel);
  assert.equal(hotel.posts.find(post => post.path === '/assign')?.body.room, 203);
});

test('honors a family-size requirement in a booking comment', async () => {
  const hotel = new FakeHotel({ bookings: [booking('B1', { room_type: 'double', comment: 'We need a family room for our children' })], rooms: [room(203, 'double'), room(205, 'family')], events: [event(1, 'guest.arrived', { booking_id: 'B1' })] });
  await cycle(freshState(), hotel);
  assert.equal(hotel.posts.find(post => post.path === '/assign')?.body.room, 205);
});

test('honors floor ranges in booking comments', async () => {
  const high = new FakeHotel({ bookings: [booking('B1', { comment: 'Please put us on floor 3 or higher', room_type: 'family' })], rooms: [room(305, 'family', { occupied_by: 'other' }), room(405, 'family'), room(205, 'family')], events: [event(1, 'guest.arrived', { booking_id: 'B1' })] });
  await cycle(freshState(), high);
  assert.equal(high.posts.find(post => post.path === '/assign')?.body.room, 405);
  const low = new FakeHotel({ bookings: [booking('B2', { comment: 'Nothing above the second floor please' })], rooms: [room(303, 'double'), room(203, 'double')], events: [event(1, 'guest.arrived', { booking_id: 'B2' })] });
  await cycle(freshState(), low);
  assert.equal(low.posts.find(post => post.path === '/assign')?.body.room, 203);
});

test('cleans vacant dirty rooms but never an occupied room', async () => {
  const hotel = new FakeHotel({ rooms: [room(101, 'single', { clean: false }), room(102, 'single', { clean: false, occupied_by: 'B2' })] });
  await cycle(freshState(), hotel);
  assert.deepEqual(hotel.posts.filter(post => post.path === '/clean').map(post => post.body.room), [101]);
});

test('uses no more than two cleaners and starts the next room after one finishes', async () => {
  const hotel = new FakeHotel({ rooms: [room(101, 'single', { clean: false }), room(102, 'single', { clean: false }), room(103, 'double', { clean: false })] });
  const state = freshState();
  await cycle(state, hotel);
  assert.equal(hotel.posts.filter(post => post.path === '/clean').length, 2);
  hotel.events.push(event(1, 'cleaning.finished', { room: 101 }));
  hotel.rooms[0].clean = true;
  await cycle(state, hotel);
  assert.deepEqual(hotel.posts.filter(post => post.path === '/clean').map(post => post.body.room), [101, 102, 103]);
});

test('escalates refund and safety requests without promising a refund', async () => {
  const hotel = new FakeHotel({ bookings: [booking('B1', { room: 303 })], rooms: [room(303, 'double', { occupied_by: 'B1' })], events: [event(1, 'message.received', { message_id: 'M1', booking_id: 'B1', text: 'The broken door has sparks. I was hurt and want my money back.' })] });
  await cycle(freshState(), hotel);
  const reply = hotel.posts.find(post => post.path === '/reply')?.body;
  assert.equal(reply.escalate, true);
  assert.deepEqual(reply.topics.sort(), ['refund', 'room_problem', 'safety']);
  assert.doesNotMatch(reply.text, /(?:will|can) (?:give|issue|send) (?:a |you )?refund/i);
  assert.equal(hotel.posts.find(post => post.path === '/repair')?.body.room, 303);
});

test('classifies the practice-day message patterns and dispatches repairs when needed', async () => {
  const cases = [
    ['There is a burning smell coming from the power socket by my bed.', ['room_problem', 'safety'], true],
    ['La ducha no funciona, sale muy poca agua. ¿Pueden venir a arreglarla?', ['room_problem', 'question'], true],
    ['The people next door have been shouting for an hour. Can someone please talk to them?', ['noise', 'question'], false],
    ['My flight is delayed, I will only get to you around 11pm. Will someone be there?', ['late_arrival', 'question'], false],
    ['I think I left my black jacket in the breakfast area, has anyone handed it in?', ['lost_property', 'question'], false],
    ['Hi, the air conditioning in my room stopped working and it is getting really hot in here.', ['room_problem'], true],
    ['No hot water this morning. Also what time does breakfast finish?', ['room_problem', 'question'], true],
    ['Any chance we can get into the room a couple of hours before check-in?', ['early_checkin', 'question'], false],
  ];
  for (const [text, expected, repair] of cases) {
    const hotel = new FakeHotel({ bookings: [booking('B1', { room: 303 })], rooms: [room(303, 'double', { occupied_by: 'B1' })], events: [event(1, 'message.received', { message_id: 'M1', booking_id: 'B1', text })] });
    await cycle(freshState(), hotel);
    const reply = hotel.posts.find(post => post.path === '/reply')?.body;
    assert.deepEqual(reply.topics.sort(), expected.sort(), text);
    assert.equal(Boolean(hotel.posts.find(post => post.path === '/repair')), repair, text);
  }
});

test('retries a failed reply on the next cycle', async () => {
  const hotel = new FakeHotel({ events: [event(1, 'message.received', { message_id: 'M1', booking_id: 'B1', text: 'What time is checkout?' })] });
  hotel.failReplyOnce = true;
  const state = freshState();
  await cycle(state, hotel);
  assert.equal(state.processedMessages.includes('M1'), false);
  await cycle(state, hotel);
  assert.equal(state.processedMessages.includes('M1'), true);
  assert.equal(hotel.posts.filter(post => post.path === '/reply').length, 1);
});

test('replies to an early message even when more than 100 events are fetched', async () => {
  const events = [event(1, 'message.received', { message_id: 'M1', booking_id: 'B1', text: 'I need help with the broken shower' })];
  for (let id = 2; id <= 120; id++) events.push(event(id, 'booking.created', { booking_id: `B${id}`, room_type: 'single' }));
  const hotel = new FakeHotel({ events });
  const state = freshState();
  await cycle(state, hotel);
  assert.equal(state.events.some(item => item.event_id === 1), false);
  assert.equal(hotel.posts.find(post => post.path === '/reply')?.body.message_id, 'M1');
});

test('answers an urgent safety message before a routine question', async () => {
  const hotel = new FakeHotel({ events: [event(1, 'message.received', { message_id: 'M1', booking_id: 'B1', text: 'What time is breakfast?' }), event(2, 'message.received', { message_id: 'M2', booking_id: 'B2', text: 'There is smoke in my room' })] });
  await cycle(freshState(), hotel);
  assert.equal(hotel.posts.filter(post => post.path === '/reply')[0].body.message_id, 'M2');
});

test('serializes repairs for the single repair person', async () => {
  const hotel = new FakeHotel({ bookings: [booking('B1', { room: 303 }), booking('B2', { room: 304 })], rooms: [room(303, 'double', { occupied_by: 'B1' }), room(304, 'double', { occupied_by: 'B2' })], events: [event(1, 'message.received', { message_id: 'M1', booking_id: 'B1', text: 'The shower is broken' }), event(2, 'message.received', { message_id: 'M2', booking_id: 'B2', text: 'The light is broken' })] });
  const state = freshState();
  await cycle(state, hotel);
  assert.equal(hotel.posts.filter(post => post.path === '/repair').length, 1);
  hotel.events.push(event(3, 'repair.finished', { room: 303 }));
  await cycle(state, hotel);
  assert.deepEqual(hotel.posts.filter(post => post.path === '/repair').map(post => post.body.room), [303, 304]);
});

test('an event cancellation survives the stale hourly booking report', async () => {
  const hotel = new FakeHotel({ bookings: [booking('B1')], events: [event(1, 'booking.cancelled', { booking_id: 'B1' })] });
  const state = freshState();
  await cycle(state, hotel);
  await cycle(state, hotel);
  assert.equal(state.bookings.find(item => item.booking_id === 'B1')?.status, 'cancelled');
});

test('late and repeated create events cannot reopen a cancelled booking', async () => {
  const created = event(3, 'booking.created', booking('B1', { status: 'expected' }));
  created.event_id = 'E3'; created.seq = 3;
  const cancelled = event(2, 'booking.cancelled', { booking_id: 'B1' });
  cancelled.event_id = 'E2'; cancelled.seq = 2;
  const hotel = new FakeHotel({ events: [cancelled, created, created] });
  const state = await cycle(freshState(), hotel);
  assert.equal(state.bookings.find(item => item.booking_id === 'B1')?.status, 'cancelled');
  assert.equal(state.events.filter(item => item.event_id === 'E3').length, 1);
});

test('resets an old day when saved events are in the current day’s future', async () => {
  const hotel = new FakeHotel({ events: [event(1, 'guest.arrived', { booking_id: 'B1' })], bookings: [booking('B1')], rooms: [room(103, 'double')] });
  const old = freshState();
  old.hotelTime = '15:00';
  old.cursor = 33;
  old.events = [event(33, 'notice', { text: 'Old day notice' })];
  old.events[0].occurred_at = '14:00';
  const current = await cycle(old, hotel);
  assert.equal(current.dayReset, true);
  assert.equal(current.cursor, 1);
  assert.equal(current.notices.length, 0);
  assert.equal(hotel.posts.find(post => post.path === '/assign')?.body.booking_id, 'B1');
});

test('detects a new day at the same clock time by its first event', async () => {
  const old = freshState();
  old.hotelTime = '09:00';
  old.cursor = 35;
  old.probeDay = true;
  old.dayFingerprint = JSON.stringify({ id: 'E1', type: 'booking.created', at: '08:00', data: { booking_id: 'OLD' } });
  old.events = [{ seq: 1, event_id: 'E1', type: 'booking.created', occurred_at: '08:00', data: { booking_id: 'OLD' } }];
  const hotel = new FakeHotel({ events: [{ seq: 1, event_id: 'E1', type: 'booking.created', occurred_at: '08:00', data: { booking_id: 'NEW', room_type: 'single' } }] });
  const current = await cycle(old, hotel);
  assert.equal(current.dayReset, true);
  assert.equal(current.cursor, 1);
  assert.ok(current.bookings.some(item => item.booking_id === 'NEW'));
  assert.equal(current.bookings.some(item => item.booking_id === 'OLD'), false);
});

test('resets ambiguous legacy state when the old first event is no longer retained', async () => {
  const old = freshState();
  old.hotelTime = '09:00'; old.cursor = 150; old.probeDay = true;
  old.events = [{ seq: 150, event_id: 'E150', type: 'message.received', occurred_at: '09:00', data: { message_id: 'OLD', text: 'Hello' } }];
  const hotel = new FakeHotel({ events: [{ seq: 1, event_id: 'E1', type: 'booking.created', occurred_at: '08:00', data: { booking_id: 'NEW', room_type: 'single' } }] });
  const current = await cycle(old, hotel);
  assert.equal(current.dayReset, true);
  assert.equal(current.cursor, 1);
});

test('reassigns an early reservation if a booking change makes its room too small', async () => {
  const state = freshState();
  state.bookings = [booking('B1', { room: 203, room_type: 'double', status: 'expected' })];
  state.reservedRooms['203'] = 'B1';
  const hotel = new FakeHotel({ rooms: [room(203, 'double'), room(205, 'family')], events: [event(1, 'booking.changed', { booking_id: 'B1', changed: { room_type: 'family' } })] });
  await cycle(state, hotel);
  assert.deepEqual(hotel.posts.find(post => post.path === '/assign')?.body, { booking_id: 'B1', room: 205 });
  assert.equal(state.reservedRooms['205'], 'B1');
});

test('normalizes a legacy string event cursor before requesting events', async () => {
  const old = freshState();
  old.cursor = 'E9';
  old.events = [event(9, 'booking.created', { booking_id: 'B9' })];
  const hotel = new FakeHotel({ events: [event(10, 'booking.created', { booking_id: 'B10', room_type: 'single' })] });
  const current = await cycle(old, hotel);
  assert.equal(current.cursor, 10);
  assert.ok(current.bookings.some(item => item.booking_id === 'B10'));
});

test('accepts a saved state from an earlier code version', async () => {
  const hotel = new FakeHotel();
  const legacy = { ...freshState() };
  delete legacy.unavailableUntil;
  delete legacy.pendingMessages;
  delete legacy.dirtySince;
  const current = await cycle(legacy, hotel);
  assert.deepEqual(current.unavailableUntil, {});
  assert.deepEqual(current.pendingMessages, []);
  assert.deepEqual(current.dirtySince, {});
});

test('a closed-room notice relocates an occupant and avoids the closed room', async () => {
  const hotel = new FakeHotel({ bookings: [booking('B1', { room: 303, status: 'staying' }), booking('B2')], rooms: [room(303, 'double', { occupied_by: 'B1' }), room(304, 'double'), room(203, 'double')], events: [event(1, 'notice', { text: 'Room 303 is unsafe and must be vacated before 10:00' }), event(2, 'guest.arrived', { booking_id: 'B2' })] });
  await cycle(freshState(), hotel);
  const moves = hotel.posts.filter(post => post.path === '/assign');
  assert.equal(moves[0]?.body.booking_id, 'B1');
  assert.notEqual(moves[0]?.body.room, 303);
  assert.equal(moves[1]?.body.booking_id, 'B2');
  assert.notEqual(moves[1]?.body.room, 303);
});

test('an inspection notice empties and cleans both rooms and holds them until the inspection ends', async () => {
  const hotel = new FakeHotel({
    bookings: [booking('B1', { room: 205, room_type: 'family', status: 'staying' }), booking('B2', { room: 401, room_type: 'single', status: 'staying' })],
    rooms: [room(205, 'family', { occupied_by: 'B1' }), room(401, 'single', { occupied_by: 'B2' }), room(305, 'family'), room(102, 'single')],
    events: [event(1, 'notice', { text: 'Rooms 205 and 401 must be empty and clean at 16:57 and stay that way for one hour. Guests in those rooms need to be moved.' })],
  });
  const state = await cycle(freshState(), hotel);
  assert.deepEqual(hotel.posts.filter(post => post.path === '/assign').map(post => post.body.booking_id).sort(), ['B1', 'B2']);
  assert.deepEqual(hotel.posts.filter(post => post.path === '/clean').map(post => post.body.room).sort(), [205, 401]);
  assert.deepEqual(state.unavailableRooms.sort(), [205, 401]);
  assert.equal(state.unavailableUntil['205'], 17 * 60 + 57);
  assert.deepEqual(state.notices[0].bookingIds.sort(), ['B1', 'B2']);
});

test('notice records a verified booking ID when occupied_by contains a guest name', async () => {
  const hotel = new FakeHotel({ bookings: [booking('B1', { room: 203, status: 'in_house' })], rooms: [room(203, 'double', { occupied_by: 'Guest B1' }), room(204, 'double')], events: [event(1, 'notice', { text: 'Room 203 must be empty and clean by 16:00.' })] });
  const state = await cycle(freshState(), hotel);
  assert.deepEqual(state.notices[0].bookingIds, ['B1']);
});
