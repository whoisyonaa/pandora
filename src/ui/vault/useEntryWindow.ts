import { useLayoutEffect, useRef, useState, type RefObject } from "react";

// One standard height per density. Never measure every row, even on the first paint.
const START = { start: 0, end: 32, height: 64 };
const BUFFER = 8;

function viewport(list: HTMLUListElement) {
  const scroller = list.closest<HTMLElement>(".mob-page-body") ?? list;
  const top = scroller === list ? scroller.scrollTop : scroller.getBoundingClientRect().top - list.getBoundingClientRect().top;
  const height = list.querySelector(".entry-row")?.getBoundingClientRect().height || START.height;
  return { scroller, top, height, size: scroller.clientHeight || 640 };
}

export function useEntryWindow(ref: RefObject<HTMLUListElement | null>, count: number, active: number, id: string | null, scope: string) {
  const [range, setRange] = useState(START);
  const last = useRef({ id: null as string | null, active: -1, scope });
  const windowed = count > 96;

  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const old = last.current;
    last.current = { id, active, scope };
    const reset = old.scope !== scope;
    const reveal = active >= 0 && (id !== old.id || (!reset && (old.active < 0 || (old.active !== active && list.contains(document.activeElement)))));
    const scroller = list.closest<HTMLElement>(".mob-page-body") ?? list;
    if (reset) scroller.scrollTop = 0;
    if (!windowed) {
      if (reveal) list.children[active]?.scrollIntoView({ block: "nearest" });
      return;
    }
    const measure = (follow = false) => {
      const { height, size, top } = viewport(list);
      let offset = top;
      if (follow) {
        const y = active * height;
        const delta = y < top ? y - top : Math.max(0, y + height - top - size);
        if (delta) {
          scroller.scrollTop += delta;
          offset = viewport(list).top;
        }
      }
      const first = Math.min(count - 1, Math.max(0, Math.floor(offset / height)));
      const start = Math.max(0, first - BUFFER);
      const end = Math.min(count, first + Math.ceil(size / height) + BUFFER + 1);
      setRange((old) => old.start === start && old.end === end && old.height === height ? old : { start, end, height });
    };
    measure(reveal);
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
    };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    observer?.observe(scroller);
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ref, windowed, count, id, active, scope]);

  const start = windowed ? Math.min(range.start, count - 1) : 0;
  const end = windowed ? Math.min(range.end, count) : count;
  return { start, end, windowed, above: start, below: count - end };
}
