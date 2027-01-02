import { useEffect, useState, type RefObject } from "react";
import { Quote } from "lucide-react";
import type { ChatQuote } from "../types";

interface QuoteAction {
  quote: ChatQuote;
  left: number;
  top: number;
}

// Only quote a selection wholly inside one visible assistant answer. In
// particular, ignore editor selections, activity logs and message controls.
function selectedPassage(scroll: HTMLElement): QuoteAction | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const body = element?.closest(".chat-bubble-assistant > .chat-md");
  const messageId = body?.closest<HTMLElement>("[data-reply-id]")?.dataset.replyId;
  if (!body || !messageId || !scroll.contains(body)) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const bounds = scroll.getBoundingClientRect();
  const rect = Array.from(range.getClientRects()).find(
    (r) => r.width && r.bottom > bounds.top && r.top < bounds.bottom,
  );
  if (!rect) return null;
  return {
    quote: { messageId, text },
    left: Math.max(bounds.left + 6, Math.min(rect.left, bounds.right - 86)),
    top: rect.top >= bounds.top + 36 ? rect.top - 34 : rect.bottom + 5,
  };
}

export function QuoteSelection({ scrollRef, onQuote }: {
  scrollRef: RefObject<HTMLDivElement | null>;
  onQuote: (quote: ChatQuote) => void;
}) {
  const [action, setAction] = useState<QuoteAction | null>(null);
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const update = () => setAction(selectedPassage(scroll));
    const dismiss = () => setAction(null);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("keydown", escape);
    scroll.addEventListener("scroll", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("keydown", escape);
      scroll.removeEventListener("scroll", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [scrollRef]);

  if (!action) return null;
  return (
    <button
      className="chat-quote-action"
      type="button"
      style={{ left: action.left, top: action.top }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        setAction(null);
        onQuote(action.quote);
      }}
    >
      <Quote size={13} /> Quote
    </button>
  );
}
