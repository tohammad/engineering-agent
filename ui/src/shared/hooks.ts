import { useEffect, useRef, useState } from "react";
import { RunEvent } from "../api";

export type EventLoader = (key: string, after: number) => Promise<{ events: RunEvent[]; last: number }>;

/** Follows a run's events: everything once, then only what is new. Polls quickly while the run is live. */
export function useRunEvents(load: EventLoader, key: string, live: boolean) {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [loaded, setLoaded] = useState(false);
  const last = useRef(0);

  useEffect(() => {
    setEvents([]);
    setLoaded(false);
    last.current = 0;
  }, [key]);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        // Pages of up to 1,500 events; keep reading while a page comes back full.
        for (let page = 0; page < 20; page += 1) {
          const payload = await load(key, last.current);
          if (cancelled) return;
          if (payload.events.length) {
            last.current = payload.events.at(-1)!.seq;
            setEvents((current) => [...current, ...payload.events]);
          }
          if (payload.events.length < 1500) break;
        }
      } catch {
        // A failed poll is retried on the next tick.
      } finally {
        if (!cancelled) {
          setLoaded(true);
          timer = window.setTimeout(tick, live ? 1200 : 6000);
        }
      }
    };
    tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [load, key, live]);

  return { events, loaded };
}

/** The current time, updated every interval while active, for live timers. */
export function useNow(active: boolean, interval = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), interval);
    return () => window.clearInterval(timer);
  }, [active, interval]);
  return now;
}
