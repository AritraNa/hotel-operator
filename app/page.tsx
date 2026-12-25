"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Room = {
  room: number | string;
  floor?: number;
  type?: string;
  occupied_by?: string | number | null;
  clean?: boolean;
  cleaner_inside?: boolean;
};

type Booking = {
  booking_id: string | number;
  guest?: string;
  room_type?: string;
  children?: number;
  step_free?: boolean;
  status?: string;
  room?: number | string | null;
  arrival_time?: string;
  checkout_due?: string;
  comment?: string;
};

type HotelEvent = {
  event_id?: string | number;
  type: string;
  occurred_at?: string;
  data?: Record<string, unknown>;
};

type Notice = {
  id: string | number;
  at?: string;
  text: string;
  bookingIds?: string[];
  needsHuman: boolean;
  reviewed?: boolean;
  reviewedAt?: string | null;
};

type Action = {
  id?: string | number;
  at?: string;
  time?: string;
  type?: string;
  action?: string;
  detail?: string;
  message?: string;
  success?: boolean;
  ok?: boolean;
};

type Dashboard = {
  configured: boolean;
  running: boolean;
  mode: string | null;
  status: Record<string, unknown> | null;
  rooms: Room[];
  bookings: Booking[];
  events: HotelEvent[];
  notices: Notice[];
  actions: Action[];
  error: string | null;
  lastUpdated: string | null;
};

const emptyDashboard: Dashboard = {
  configured: false,
  running: false,
  mode: null,
  status: null,
  rooms: [],
  bookings: [],
  events: [],
  notices: [],
  actions: [],
  error: null,
  lastUpdated: null,
};

function clockTime(value: unknown): string {
  if (value == null || value === "") return "—";
  const text = String(value);
  const match = text.match(/(?:^|T|\s)(\d{1,2}:\d{2})(?::\d{2})?/);
  return match ? match[1] : text;
}

function pretty(value: string): string {
  return value.replace(/[._-]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function eventLabel(event: HotelEvent): string {
  const data = event.data ?? {};
  const guest = data.guest ? `${data.guest} · ` : "";
  const room = data.room ? `Room ${data.room}` : "";
  const message = data.text ? String(data.text) : "";
  if (event.type === "message.received") return message || "Guest message received";
  if (event.type === "notice") return message || "New operations notice";
  if (event.type === "guest.arrived") return `${guest}Guest arrived${room ? ` · ${room}` : ""}`;
  if (event.type === "guest.checked_out") return `${guest}Checked out${room ? ` · ${room}` : ""}`;
  if (event.type === "cleaning.finished") return `${room || "Room"} cleaned`;
  if (event.type === "repair.finished") return `${room || "Room"} repaired`;
  return `${pretty(event.type)}${room ? ` · ${room}` : ""}`;
}

function roomKind(room: Room): string {
  if (room.type) return pretty(room.type);
  const last = Number(room.room) % 10;
  return last <= 2 ? "Single" : last <= 4 ? "Double" : "Family";
}

function roomState(room: Room): "occupied" | "cleaning" | "dirty" | "ready" {
  if (room.occupied_by) return "occupied";
  if (room.cleaner_inside) return "cleaning";
  return room.clean ? "ready" : "dirty";
}

function SectionTitle({ eyebrow, title, count }: { eyebrow: string; title: string; count?: number }) {
  return (
    <div className="section-heading">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2>{title}</h2>
      </div>
      {count !== undefined && <span className="count-pill">{count}</span>}
    </div>
  );
}

export default function Home() {
  const [dashboard, setDashboard] = useState<Dashboard>(emptyDashboard);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<"overview" | "activity">("overview");

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/dashboard", { cache: "no-store" });
      if (!response.ok) throw new Error(`Dashboard unavailable (${response.status})`);
      const next = (await response.json()) as Partial<Dashboard>;
      setDashboard({
        ...emptyDashboard,
        ...next,
        rooms: Array.isArray(next.rooms) ? next.rooms : [],
        bookings: Array.isArray(next.bookings) ? next.bookings : [],
        events: Array.isArray(next.events) ? next.events : [],
        notices: Array.isArray(next.notices) ? next.notices : [],
        actions: Array.isArray(next.actions) ? next.actions : [],
      });
      setLocalError(null);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Could not refresh dashboard");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const toggleRunner = async () => {
    setBusy(true);
    setLocalError(null);
    try {
      const response = await fetch("/api/runner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: dashboard.running ? "stop" : "start" }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || `Request failed (${response.status})`);
      }
      await refresh();
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "Could not update operator");
    } finally {
      setBusy(false);
    }
  };

  const rooms = useMemo(() => [...dashboard.rooms].sort((a, b) => Number(a.room) - Number(b.room)), [dashboard.rooms]);
  const bookingById = useMemo(() => new Map(dashboard.bookings.map((booking) => [String(booking.booking_id), booking])), [dashboard.bookings]);
  const bookingForRoom = (room: Room) => bookingById.get(String(room.occupied_by)) ?? dashboard.bookings.find((booking) => Number(booking.room) === Number(room.room) && !["cancelled", "checked_out", "checked-out"].includes(String(booking.status || "").toLowerCase()));
  const occupantDetails = (room: Room) => {
    const raw = String(room.occupied_by ?? "");
    const booking = bookingForRoom(room);
    const rawIsId = /^B\d+$/i.test(raw);
    return {
      name: booking?.guest || (!rawIsId && raw ? raw : "Name unavailable"),
      bookingId: booking ? String(booking.booking_id) : rawIsId ? raw : "Booking ID unavailable",
    };
  };
  const floors = [4, 3, 2, 1].map((floor) => ({ floor, rooms: rooms.filter((room) => Number(room.floor ?? Math.floor(Number(room.room) / 100)) === floor) }));
  const arrivals = dashboard.bookings.filter((booking) => {
    const status = String(booking.status ?? "").toLowerCase();
    return status !== "cancelled" && status !== "checked_out" && status !== "checked-out" && !booking.room;
  });
  const messages = dashboard.events.filter((event) => event.type === "message.received").slice(0, 4);
  const activeNotice = dashboard.notices.find((notice) => notice.needsHuman) ?? dashboard.notices[0];
  const noticeEvent = dashboard.events.find((event) => String(event.event_id) === String(activeNotice?.id));
  const noticeText = String(activeNotice?.text ?? "");
  const noticeRooms = [...noticeText.matchAll(/\b[1-4]0[1-5]\b/g)].map((match) => Number(match[0]));
  const noticeBookingIds = [...new Set([
    ...(activeNotice?.bookingIds ?? []).filter((id) => bookingById.has(id) || /^B\d+$/i.test(id)),
    ...(noticeEvent?.data?.booking_id ? [String(noticeEvent.data.booking_id)] : []),
    ...rooms.filter((room) => noticeRooms.includes(Number(room.room)) && room.occupied_by && (bookingById.has(String(room.occupied_by)) || /^B\d+$/i.test(String(room.occupied_by)))).map((room) => String(room.occupied_by)),
  ])];
  const noticeGuests = noticeBookingIds.map((id) => `${bookingById.get(id)?.guest || "Name unavailable"} (${id})`);
  const noticeMessageId = noticeEvent?.data?.message_id ? String(noticeEvent.data.message_id) : null;
  const readyCount = rooms.filter((room) => roomState(room) === "ready").length;
  const occupiedCount = rooms.filter((room) => roomState(room) === "occupied").length;
  const occupiedRooms = rooms.filter((room) => room.occupied_by);
  const dirtyCount = rooms.filter((room) => roomState(room) === "dirty").length;
  const hotelTime = clockTime(dashboard.status?.hotel_time ?? dashboard.status?.time);
  const statusText = String(dashboard.status?.status ?? dashboard.status?.state ?? "");
  const displayError = localError || dashboard.error;
  const openManualActions = () => {
    setActiveView("overview");
    window.setTimeout(() => document.getElementById("manual-actions")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">A</div>
          <div><strong>AZZURRO</strong><span>HOTEL OPERATIONS</span></div>
        </div>
        <div className="side-section-label">WORKSPACE</div>
        <nav aria-label="Main navigation" className="side-nav">
          <button className={activeView === "overview" ? "nav-item active" : "nav-item"} onClick={() => setActiveView("overview")}><span className="nav-icon" aria-hidden="true">◫</span> Overview</button>
          <button className={activeView === "activity" ? "nav-item active" : "nav-item"} onClick={() => setActiveView("activity")}><span className="nav-icon" aria-hidden="true">≡</span> Activity log</button>
        </nav>
        <div className="sidebar-bottom">
          <div className="system-card">
            <span className={`signal ${dashboard.running ? "live" : ""}`} />
            <div><strong>{dashboard.running ? "Operator running" : "Operator paused"}</strong><span>{dashboard.configured ? "Server connection configured" : "Server key not configured"}</span></div>
          </div>
          <div className="sidebar-foot">LOCAL CONTROL DESK <span>V1.0</span></div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb">Operations <span>/</span> {activeView === "overview" ? "Overview" : "Activity log"}</div>
          <div className="topbar-right"><span className="topbar-time">HOTEL TIME <strong>{hotelTime}</strong></span><span className={`live-chip ${dashboard.running ? "on" : ""}`}><i />{dashboard.running ? "Live" : "Paused"}</span></div>
        </header>

        <div className="page-content">
          <div className="page-intro">
            <div><p className="eyebrow">THE CONTROL DESK</p><h1>{activeView === "overview" ? "Hotel overview" : "Activity log"}</h1><p className="subtitle">{activeView === "overview" ? "A clear view of rooms, guests, and the decisions your operator makes." : "A running record of hotel events and operator decisions."}</p></div>
            <div className="header-actions"><button className="button button-secondary" onClick={() => void refresh()} disabled={loading || busy} aria-label="Refresh dashboard">↻ <span>Refresh</span></button><button className={`button ${dashboard.running ? "button-stop" : "button-primary"}`} onClick={() => void toggleRunner()} disabled={busy || !dashboard.configured}>{busy ? "Working…" : dashboard.running ? "Pause operator" : "Start operator"}</button></div>
          </div>

          {displayError && <div className="alert error-alert" role="alert"><span className="alert-symbol">!</span><span>{displayError}</span></div>}
          {!dashboard.configured && !loading && <div className="alert setup-alert"><span className="alert-symbol">i</span><span>Add <code>HOTEL_API_KEY</code> to the server environment to connect the operator. The key is never sent to this page.</span></div>}
          <div className="alert info-alert"><span className="alert-symbol">i</span><span>Start the hotel day on the hotel page first. This dashboard controls the operator for an already started day; it cannot start a practice or final run.</span></div>
          {activeNotice && <div className={`notice-banner ${activeNotice.needsHuman ? "needs-review" : "auto-handled"}`} role={activeNotice.needsHuman ? "alert" : undefined}><div className="notice-icon">!</div><div><span className="notice-kicker">HOTEL NOTICE · {clockTime(activeNotice.at)}</span><strong>{noticeText}</strong><span className="notice-ids">Affected guest: {noticeGuests.length ? noticeGuests.join(", ") : "—"} · Booking ID: {noticeBookingIds.length ? noticeBookingIds.join(", ") : "—"} · Message ID: {noticeMessageId || "—"}</span><span className="notice-status">{activeNotice.needsHuman ? "Human review needed: check the deadline and use a manual API action if required." : activeNotice.reviewed ? "Reviewed by a person. Verify any hotel action in the room grid and action log." : "The operator took action. Review the room status and action log."}</span></div><button type="button" className="button button-secondary notice-action" onClick={openManualActions}>{activeNotice.needsHuman ? "Open controls" : "Review controls"}</button></div>}

          {activeView === "overview" ? <>
            <section className="stat-grid" aria-label="Hotel summary">
              <div className="stat-card"><div className="stat-top"><span>Rooms ready</span><span className="stat-glyph green">✓</span></div><strong>{readyCount}<small> / 20</small></strong><p>Clean and available</p></div>
              <div className="stat-card"><div className="stat-top"><span>Occupied</span><span className="stat-glyph blue">▣</span></div><strong>{occupiedCount}<small> / 20</small></strong><p>Guests currently staying</p></div>
              <div className="stat-card"><div className="stat-top"><span>Needs cleaning</span><span className="stat-glyph amber">✦</span></div><strong>{dirtyCount.toString().padStart(2, "0")}</strong><p>Rooms awaiting service</p></div>
              <div className="stat-card"><div className="stat-top"><span>Awaiting room</span><span className="stat-glyph purple">↗</span></div><strong>{arrivals.length.toString().padStart(2, "0")}</strong><p>Bookings without a room</p></div>
            </section>

            <div className="content-grid">
              <section className="panel room-panel"><SectionTitle eyebrow="LIVE INVENTORY" title="Room status" count={rooms.length} /><div className="room-legend"><span><i className="dot ready" />Ready</span><span><i className="dot occupied" />Occupied</span><span><i className="dot dirty" />Needs cleaning</span><span><i className="dot cleaning" />Cleaning</span></div>{rooms.length ? <div className="floor-list">{floors.map(({ floor, rooms: floorRooms }) => <div className="floor-row" key={floor}><div className="floor-label"><strong>0{floor}</strong><span>FLOOR</span></div><div className="floor-rooms">{floorRooms.map((room) => { const state = roomState(room); const occupant = room.occupied_by ? occupantDetails(room) : null; const tooltip = `Room ${room.room}: ${roomKind(room)}, ${state}${occupant ? ` · ${occupant.name} · Booking ${occupant.bookingId}` : ""}`; return <div className={`room-tile ${state}`} role="group" key={room.room} title={tooltip} aria-label={tooltip}><strong>{room.room}</strong><span>{roomKind(room)}</span>{occupant && <><small className="room-occupant" title={occupant.name}>{occupant.name}</small><small className="room-booking-id" title={occupant.bookingId}>{occupant.bookingId}</small></>}<i aria-hidden="true" /></div>; })}</div></div>)}</div> : <div className="empty-state">{loading ? "Loading room inventory…" : "Room inventory will appear when a hotel day is active."}</div>}</section>
              <div className="right-column">
                <section className="panel arrivals-panel"><SectionTitle eyebrow="GUEST JOURNEY" title="Awaiting assignment" count={arrivals.length} />{arrivals.length ? <div className="booking-list">{arrivals.slice(0, 6).map((booking) => <div className="booking-row" key={booking.booking_id}><div className="guest-avatar">{String(booking.guest || "G").charAt(0).toUpperCase()}</div><div className="booking-main"><strong>{booking.guest || `Booking ${booking.booking_id}`}</strong><span>{pretty(booking.room_type || "Room")} · {booking.step_free ? "Step-free" : booking.children ? `${booking.children} children` : "Standard"}</span>{booking.comment && <em title={booking.comment}>{booking.comment}</em>}</div><span className="booking-time">{clockTime(booking.arrival_time)}</span></div>)}</div> : <div className="empty-state compact">No guests are waiting for a room.</div>}</section>
                <section className="panel message-panel"><SectionTitle eyebrow="GUEST VOICE" title="Recent messages" count={messages.length} />{messages.length ? <div className="message-list">{messages.map((event, index) => <div className="message-row" key={event.event_id ?? index}><div className="message-mark">“</div><div><p>{eventLabel(event)}</p><span>{clockTime(event.occurred_at)} · Booking ID: {String(event.data?.booking_id ?? "—")} · Message ID: {String(event.data?.message_id ?? "—")}</span></div></div>)}</div> : <div className="empty-state compact">Guest messages will appear here as they arrive.</div>}</section>
              </div>
            </div>
            <section className="panel occupancy-panel"><SectionTitle eyebrow="GUEST PLACEMENT" title="Current occupancy" count={occupiedRooms.length} />{occupiedRooms.length ? <div className="occupancy-table" role="table" aria-label="Current room occupancy"><div className="occupancy-header" role="row"><span role="columnheader">Room</span><span role="columnheader">Guest name</span><span role="columnheader">Booking ID</span><span role="columnheader">Type</span></div>{occupiedRooms.map((room) => { const occupant = occupantDetails(room); return <div className="occupancy-row" role="row" key={room.room}><strong role="cell">{room.room}</strong><span role="cell">{occupant.name}</span><span role="cell">{occupant.bookingId}</span><span role="cell">{roomKind(room)}</span></div>; })}</div> : <div className="empty-state compact">No rooms are occupied right now.</div>}</section>
            <section className="panel activity-panel"><SectionTitle eyebrow="OPERATOR TRAIL" title="Recent actions" count={dashboard.actions.length} /><ActionList actions={dashboard.actions.slice(0, 6)} /></section>
            <ManualActions configured={dashboard.configured} onComplete={refresh} notice={activeNotice?.needsHuman ? activeNotice : undefined} />
          </> : <div className="activity-grid"><section className="panel"><SectionTitle eyebrow="OPERATOR TRAIL" title="All recorded actions" count={dashboard.actions.length} /><ActionList actions={dashboard.actions} /></section><section className="panel"><SectionTitle eyebrow="HOTEL STREAM" title="Recent events" count={dashboard.events.length} />{dashboard.events.length ? <div className="timeline-list">{dashboard.events.slice(0, 40).map((event, index) => <div className="timeline-row" key={event.event_id ?? index}><span className="timeline-time">{clockTime(event.occurred_at)}</span><div><strong>{pretty(event.type)}</strong><p>{eventLabel(event)}</p></div></div>)}</div> : <div className="empty-state compact">No hotel events yet.</div>}</section></div>}

          <footer className="page-footer"><span>{statusText ? `Hotel status: ${pretty(statusText)}` : "Azzurro hotel operations"}</span><span>{dashboard.lastUpdated ? `Updated ${new Date(dashboard.lastUpdated).toLocaleTimeString()}` : "Waiting for first update"}</span></footer>
        </div>
      </main>
    </div>
  );
}

function ActionList({ actions }: { actions: Action[] }) {
  if (!actions.length) return <div className="empty-state compact">Operator decisions will be recorded here.</div>;
  return <div className="action-list">{actions.map((action, index) => { const success = action.success ?? action.ok ?? true; const title = action.action || action.type || "Operator action"; return <div className="action-row" key={action.id ?? index}><div className={`action-icon ${success ? "success" : "failed"}`}>{success ? "✓" : "!"}</div><div className="action-copy"><strong>{pretty(title)}</strong><span>{action.detail || action.message || "Action recorded"}</span></div><time>{clockTime(action.at ?? action.time)}</time></div>; })}</div>;
}

type ManualType = "assign" | "clean" | "repair" | "reply";

function ManualActions({ configured, onComplete, notice }: { configured: boolean; onComplete: () => Promise<void>; notice?: Notice }) {
  const [type, setType] = useState<ManualType>("assign");
  const [bookingId, setBookingId] = useState("");
  const [room, setRoom] = useState("");
  const [messageId, setMessageId] = useState("");
  const [reply, setReply] = useState("");
  const [topics, setTopics] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewFeedback, setReviewFeedback] = useState("");

  const submitReview = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!notice) return;
    setReviewBusy(true);
    setReviewFeedback("");
    try {
      const response = await fetch("/api/notice-review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ noticeId: notice.id, note: reviewNote.trim() }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `Review failed (${response.status})`);
      setReviewNote("");
      setReviewFeedback("Review recorded locally.");
      await onComplete();
    } catch (error) {
      setReviewFeedback(error instanceof Error ? error.message : "Could not record review");
    } finally {
      setReviewBusy(false);
    }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setFeedback("");
    const body = type === "assign" ? { type, booking_id: bookingId.trim(), room: Number(room) }
      : type === "clean" || type === "repair" ? { type, room: Number(room) }
      : { type, message_id: messageId.trim(), text: reply.trim(), topics: topics.split(",").map((topic) => topic.trim()).filter(Boolean) };
    try {
      const response = await fetch("/api/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `Action failed (${response.status})`);
      setFeedback(`${pretty(type)} sent to the hotel.`);
      await onComplete();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };

  return <section className="panel manual-panel" id="manual-actions"><SectionTitle eyebrow="INCIDENT RESPONSE" title="Human intervention" /><p className="panel-intro">Use these controls when a notice or unusual guest request needs your judgment.</p>{notice && <div className="manual-notice" role="alert"><strong>Notice needs review</strong><p>{notice.text}</p><span>Check its deadline, use the relevant hotel API action below, and verify the result. Recording a review here does not send a hotel API action.</span><form className="review-form" onSubmit={(event) => void submitReview(event)}><label htmlFor="notice-review-note">What did you do, or why was no action needed?</label><textarea id="notice-review-note" value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} required maxLength={1000} rows={2} placeholder="Record your decision and any action taken" /><div><span role="status">{reviewFeedback}</span><button className="button button-secondary" type="submit" disabled={reviewBusy}>{reviewBusy ? "Recording…" : "Mark reviewed"}</button></div></form></div>}<form onSubmit={(event) => void submit(event)}><div className="manual-fields"><label>Action<select value={type} onChange={(event) => { setType(event.target.value as ManualType); setFeedback(""); }}><option value="assign">Assign room</option><option value="clean">Clean room</option><option value="repair">Repair room</option><option value="reply">Reply to message</option></select></label>{type === "assign" && <label>Booking ID<input value={bookingId} onChange={(event) => setBookingId(event.target.value)} required placeholder="Booking ID" /></label>}{type !== "reply" && <label>Room<input type="number" min="101" max="405" value={room} onChange={(event) => setRoom(event.target.value)} required placeholder="e.g. 304" /></label>}{type === "reply" && <><label>Message ID<input value={messageId} onChange={(event) => setMessageId(event.target.value)} required placeholder="Message ID" /></label><label className="manual-wide">Reply text<textarea value={reply} onChange={(event) => setReply(event.target.value)} required rows={2} placeholder="Write a clear, helpful response" /></label><label className="manual-wide">Topics <span className="field-hint">comma separated</span><input value={topics} onChange={(event) => setTopics(event.target.value)} required placeholder="room_problem, safety" /></label><span className="field-hint">Manager escalation is automatic for safety and refund topics.</span></>}</div><div className="manual-footer"><span role="status">{feedback}</span><button className="button button-primary" disabled={!configured || busy} type="submit">{busy ? "Sending…" : "Send action"}</button></div></form></section>;
}
