import { useEffect, useRef, useState } from "react";
import { Folder, FolderOpen, Search } from "lucide-react";
import { matchingProjects } from "../projects";

interface Props {
  recent: string[];
  current: string | null;
  busy: boolean;
  error: string | null;
  onChoose: (path?: string) => void;
  onClose: () => void;
}

export function ProjectSwitcher({ recent, current, busy, error, onChoose, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = matchingProjects(recent, current, query);
  const selected = Math.min(index, matches.length);
  const selectedRow = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [selected, query]);

  return (
    <dialog
      ref={dialog}
      className="project-switcher"
      aria-label="Switch project"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (busy) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const count = matches.length + 1;
          setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
        } else if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onChoose(matches[selected]);
        }
      }}
    >
      <div className="project-search">
        <Search size={16} />
        <input
          role="combobox"
          aria-label="Search recent projects"
          aria-controls="project-options"
          aria-expanded="true"
          aria-activedescendant={`project-${selected}`}
          placeholder="Search recent projects…"
          value={query}
          readOnly={busy}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
        />
        <button type="button" disabled={busy} onClick={onClose}>Esc</button>
      </div>
      <div id="project-options" role="listbox" aria-label="Projects">
        {!matches.length && query.trim() && <p>No matching projects</p>}
        {[...matches, undefined].map((path, i) => (
          <button
            key={path ?? "open"}
            id={`project-${i}`}
            ref={selected === i ? selectedRow : undefined}
            type="button"
            role="option"
            onMouseDown={(event) => event.preventDefault()}
            tabIndex={-1}
            aria-selected={selected === i}
            disabled={busy}
            onMouseMove={() => setIndex(i)}
            onClick={() => onChoose(path)}
            title={path}
          >
            {path ? <Folder size={16} /> : <FolderOpen size={16} />}
            <span>
              {path ? path.split("/").pop() || path : "Open Folder…"}
              {path && <small dir="rtl"><bdi>{path}</bdi></small>}
            </span>
            {selected === i && <kbd>↵</kbd>}
          </button>
        ))}
      </div>
      {busy && <p role="status">Opening project…</p>}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
