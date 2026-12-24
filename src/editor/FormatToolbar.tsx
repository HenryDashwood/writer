import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  Bold,
  Check,
  ChevronDown,
  Ellipsis,
  Italic,
  Link2,
  Quote,
  Strikethrough,
  Underline,
  Unlink,
  X,
} from "lucide-react";
import type { EditorView } from "@codemirror/view";
import { blocks, commands, format, selectionFormats } from "./formatting";

const icons = {
  bold: Bold,
  italic: Italic,
  underline: Underline,
  strike: Strikethrough,
  link: Link2,
  quote: Quote,
};
const more = commands.filter((c) => !(c.id in icons) && !blocks.includes(c));
type Panel = "blocks" | "more" | "link" | null;
export interface ToolbarHandle {
  refresh: () => void;
  run: (id: string) => boolean;
}

export const FormatToolbar = forwardRef<ToolbarHandle, { editor: RefObject<EditorView | null> }>(
  function FormatToolbar({ editor }, ref) {
    const bar = useRef<HTMLDivElement>(null);
    const dragging = useRef(false);
    const dismissed = useRef(false);
    const frame = useRef(0);
    const [anchor, setAnchor] = useState<{
      x: number;
      top: number;
      bottom: number;
      left: number;
      right: number;
    } | null>(null);
    const [panel, setPanel] = useState<Panel>(null);
    const [url, setUrl] = useState("");

    function measure(link = false) {
      const view = editor.current;
      if (!view || dragging.current || dismissed.current) return;
      const { main, ranges } = view.state.selection;
      if (
        (!view.hasFocus && !link) ||
        ranges.length !== 1 ||
        (!link && (main.empty || !view.state.sliceDoc(main.from, main.to).trim()))
      ) {
        setAnchor(null);
        setPanel(null);
        return;
      }
      const a = view.coordsAtPos(main.from, 1);
      const b = view.coordsAtPos(main.to, -1);
      const rect = view.scrollDOM.getBoundingClientRect();
      const start = a ?? b,
        end = b ?? a;
      if (!start || !end || end.bottom < rect.top || start.top > rect.bottom) {
        setAnchor(null);
        return;
      }
      const sameLine = Math.abs(start.top - end.top) < 2;
      setAnchor({
        x: sameLine ? (start.left + end.right) / 2 : (rect.left + rect.right) / 2,
        left: sameLine ? start.left : rect.left,
        right: sameLine ? end.right : rect.right,
        top: Math.max(rect.top, start.top),
        bottom: Math.min(rect.bottom, end.bottom),
      });
    }

    function refresh() {
      dismissed.current = false;
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => measure(panel === "link"));
    }

    function hide() {
      dismissed.current = true;
      setAnchor(null);
      setPanel(null);
    }

    function run(id: string, href?: string) {
      const view = editor.current;
      if (!view || (!view.hasFocus && !bar.current?.contains(document.activeElement))) return false;
      if (id === "link" && href === undefined) {
        setUrl(selectionFormats(view.state).active.find((s) => s.id === "link")?.url ?? "");
        dismissed.current = false;
        setPanel("link");
        measure(true);
        return true;
      }
      const spec = format(view.state, id, href);
      setPanel(null);
      view.focus();
      if (spec) view.dispatch(spec);
      return true;
    }
    useImperativeHandle(ref, () => ({ refresh, run }));

    useEffect(() => {
      const view = editor.current;
      if (!view) return;
      const down = (e: PointerEvent) => {
        if (bar.current?.contains(e.target as Node)) return;
        hide();
        dragging.current = view.contentDOM.contains(e.target as Node);
      };
      const up = () => {
        if (!dragging.current) return;
        dragging.current = false;
        refresh();
      };
      const move = () => {
        if (!dismissed.current && (panel === "link" || !view.state.selection.main.empty)) refresh();
      };
      const escape = (e: KeyboardEvent) => {
        if (e.key === "Escape" && bar.current) {
          e.preventDefault();
          e.stopPropagation();
          view.focus();
          hide();
        }
      };
      document.addEventListener("pointerdown", down, true);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
      document.addEventListener("keydown", escape, true);
      view.scrollDOM.addEventListener("scroll", move);
      window.addEventListener("resize", move);
      return () => {
        document.removeEventListener("pointerdown", down, true);
        document.removeEventListener("pointerup", up);
        document.removeEventListener("pointercancel", up);
        document.removeEventListener("keydown", escape, true);
        view.scrollDOM.removeEventListener("scroll", move);
        window.removeEventListener("resize", move);
        cancelAnimationFrame(frame.current);
      };
    }, [editor, panel]);

    useLayoutEffect(() => {
      const el = bar.current;
      if (!el || !anchor) return;
      const width = el.offsetWidth,
        height = el.offsetHeight;
      const left = Math.max(8, Math.min(innerWidth - width - 8, anchor.x - width / 2));
      const top =
        anchor.top > height + 12
          ? anchor.top - height - 8
          : Math.min(innerHeight - height - 8, anchor.bottom + 8);
      el.style.left = left + "px";
      el.style.top = top + "px";
      const menu = el.querySelector<HTMLElement>(".format-options");
      if (menu) {
        const below = innerHeight - top - height;
        menu.style.maxHeight = Math.max(80, Math.max(top, below) - 16) + "px";
        const down = below >= top;
        menu.style.top = down ? "calc(100% + 5px)" : "auto";
        menu.style.bottom = down ? "auto" : "calc(100% + 5px)";
        menu.style.removeProperty("left");
        menu.style.removeProperty("right");
        // When opening toward the text, slide the menu clear of the selection.
        if (down === top < anchor.top) {
          const box = menu.getBoundingClientRect();
          if (box.right > anchor.left && box.left < anchor.right) {
            const before = anchor.left - box.width - 10;
            const after = anchor.right + 10;
            const target =
              before >= 8 && panel === "blocks"
                ? before
                : after + box.width < innerWidth - 8
                  ? after
                  : before;
            if (target >= 8 && target < left + width && target + box.width > left) {
              menu.style.left = target - left + "px";
              menu.style.right = "auto";
            }
          }
        }
      }
    }, [anchor, panel]);

    const view = editor.current;
    if (!anchor || !view) return null;
    const { active, block } = selectionFormats(view.state);
    const selected = (id: string) => id === block || active.some((s) => s.id === id);
    const title = (c: (typeof commands)[number]) => [c.label, c.hint].filter(Boolean).join("  ");
    return createPortal(
      <div
        ref={bar}
        className="format-bar"
        role="toolbar"
        aria-label="Text formatting"
        onMouseDown={(e) => {
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
      >
        {panel === "link" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (url.trim()) run("link", url.trim());
            }}
          >
            <Link2 size={15} />
            <input
              autoFocus
              aria-label="Link destination"
              placeholder="Paste or type a URL"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onFocus={(e) => e.target.select()}
            />
            {selected("link") && (
              <button type="button" title="Remove link" onClick={() => run("link", "")}>
                <Unlink size={15} />
              </button>
            )}
            <button type="submit" title="Apply link" disabled={!url.trim()}>
              <Check size={16} />
            </button>
            <button
              type="button"
              title="Cancel"
              onClick={() => {
                view.focus();
                hide();
              }}
            >
              <X size={15} />
            </button>
          </form>
        ) : (
          <>
            <button
              className="format-type"
              title="Paragraph style"
              aria-expanded={panel === "blocks"}
              onClick={() => setPanel(panel === "blocks" ? null : "blocks")}
            >
              {blocks.find((c) => c.id === block)?.label}
              <ChevronDown size={12} />
            </button>
            {Object.entries(icons).map(([id, Icon]) => {
              const c = commands.find((c) => c.id === id)!;
              return (
                <button
                  key={id}
                  title={title(c)}
                  aria-label={c.label}
                  aria-pressed={selected(id)}
                  onClick={() => run(id)}
                >
                  <Icon size={16} />
                </button>
              );
            })}
            <button
              title="More formatting"
              aria-expanded={panel === "more"}
              onClick={() => setPanel(panel === "more" ? null : "more")}
            >
              <Ellipsis size={17} />
            </button>
            {panel && (
              <div className={"format-options " + panel}>
                {(panel === "blocks" ? blocks : more).map((c) => (
                  <button key={c.id} aria-pressed={selected(c.id)} onClick={() => run(c.id)}>
                    {c.label}
                    <kbd>{c.hint}</kbd>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>,
      document.body,
    );
  },
);
