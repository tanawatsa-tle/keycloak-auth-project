import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { request, sessionFetch } from "../services/api-client";
import "./QueueUpdates.css";

export default function QueueUpdates({ doctor }) {
  const navigate = useNavigate();
  const path = doctor ? "/doctor-queue" : "/nurse-triage";
  const [open, setOpen] = useState(false);
  const [inbox, setInbox] = useState(null);
  const [error, setError] = useState(false);
  const [limit, setLimit] = useState(20);
  const [revision, setRevision] = useState(0);
  const root = useRef(null);
  const bell = useRef(null);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request("/api/hospital/notifications?limit=" + limit, { signal }).then(data => {
      if (!signal.aborted) { setInbox(data); setError(false); }
    }).catch(() => { if (!signal.aborted) setError(true); });
    return () => controller.abort();
  }, [limit, revision]);

  useEffect(() => {
    function outside(event) {
      if (!root.current?.contains(event.target)) setOpen(false);
    }
    function escape(event) {
      if (event.key === "Escape" && open) { setOpen(false); bell.current?.focus(); }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("focus", refresh);
    };
  }, [open]);

  async function read(id) {
    try {
      await request("/api/hospital/notifications/read", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }),
      });
      refresh();
      setCount(0);
      if (id !== "all") { setOpen(false); navigate(path); }
    } catch { setError(true); }
  }

  const [count, setCount] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let retry;
    async function connect() {
      try {
        const response = await sessionFetch("/api/hospital/opd/events", { signal });
        if (response.status === 403 || response.status === 401) return;
        if (!response.ok || !response.headers.get("content-type")?.startsWith("text/event-stream"))
          throw new Error("Queue stream unavailable");
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        refresh();
        window.dispatchEvent(new Event("opd-refresh"));
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          const frames = (buffer + value).split("\n\n");
          buffer = frames.pop();
          for (const frame of frames) {
            if (frame === "data: queue") window.dispatchEvent(new Event("opd-refresh"));
            if (frame === "data: notification") { refresh(); setCount(n => n + 1); }
          }
        }
      } catch {
        // Retry transient network failures. Reconnecting also reloads the current queue.
      }
      if (!signal.aborted) retry = setTimeout(connect, 1500);
    }
    connect();
    return () => { controller.abort(); clearTimeout(retry); };
  }, []);

  const unread = inbox?.unread ?? 0;
  return <>
    <div className="opd-inbox" ref={root}>
      <button className="opd-bell" ref={bell} aria-label={`Notifications, ${unread} unread`}
        aria-expanded={open} onClick={() => { setOpen(!open); setCount(0); refresh(); }}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 6 2.5 8H3.5C3.5 15 6 15 6 9ZM10 20a2.3 2.3 0 0 0 4 0M12 2v1"/>
        </svg>
        {unread > 0 && <b>{unread > 99 ? "99+" : unread}</b>}
      </button>
      {open && <section className="opd-panel" aria-label="Notifications">
        <div className="opd-heading"><h2>Notifications</h2>
          <button disabled={!unread} onClick={() => read("all")}>Mark all as read</button>
        </div>
        {error ? <button onClick={refresh}>Could not update notifications. Retry</button> :
          !inbox ? <p>Loading…</p> : !inbox.items.length ? <p>No notifications yet</p> :
          inbox.items.map(item => <button key={item.id} className="opd-item" data-unread={!item.readAt}
            onClick={() => read(item.id)}>
            <span>{doctor ? "New patient waiting for consultation" :
              item.type === "opd.screening.ready" ? "New patient waiting for screening" : "New patient waiting for vital signs"}</span>
            <small>{item.readAt ? "Read" : "Unread"} · {new Date(item.occurredAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</small>
          </button>)}
        {inbox?.more && <button onClick={() => setLimit(n => n + 20)}>Show older notifications</button>}
      </section>}
    </div>
    {count > 0 && !open && <aside className="queue-toast" role="status">
    <Link to={path} onClick={() => setCount(0)}>
      {count} new {count === 1 ? "arrival" : "arrivals"} · View {doctor ? "consultation" : "nursing"} queue
    </Link>
    <button type="button" aria-label="Dismiss queue notification" onClick={() => setCount(0)}>×</button>
  </aside>}
  </>;
}
