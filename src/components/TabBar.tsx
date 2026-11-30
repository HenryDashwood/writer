import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { FileTypeIcon } from "./FileTypeIcon";

export interface TabBarItem {
  path: string;
  dirty: boolean;
}

interface TabBarProps {
  tabs: TabBarItem[];
  activePath: string | null;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onCloseOtherTabs: (path: string) => void;
  onCloseTabsToRight: (path: string) => void;
  onCloseAllTabs: () => void;
  onReorderTabs: (fromPath: string, toPath: string) => void;
  onRevealInFinder: (path: string) => void;
  onCopyPath: (path: string, relative: boolean) => void;
}

interface TabContextMenu {
  x: number;
  y: number;
  path: string;
}

function splitNameAndParent(filePath: string): { name: string; parent: string } {
  const parts = filePath.split("/").filter(Boolean);
  const name = parts[parts.length - 1] ?? filePath;
  const parent = parts.length >= 2 ? parts[parts.length - 2] : "";
  return { name, parent };
}

export function TabBar({
  tabs,
  activePath,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  onCloseAllTabs,
  onReorderTabs,
  onRevealInFinder,
  onCopyPath,
}: TabBarProps) {
  const [dragPath, setDragPath] = useState<string | null>(null);
  const [dropPath, setDropPath] = useState<string | null>(null);
  const [menu, setMenu] = useState<TabContextMenu | null>(null);
  const activeTabElRef = useRef<HTMLDivElement | null>(null);

  // Disambiguate tabs that share the same filename (e.g. multiple `content.mdx` posts).
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const tab of tabs) {
      const { name } = splitNameAndParent(tab.path);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const dupes = new Set<string>();
    for (const [name, count] of counts) {
      if (count > 1) dupes.add(name);
    }
    return dupes;
  }, [tabs]);

  // Keep the active tab scrolled smoothly into view when switching via keyboard or sidebar.
  useEffect(() => {
    activeTabElRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
      inline: "nearest",
    });
  }, [activePath]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  if (tabs.length === 0) return null;

  return (
    <div className="tabbar" role="tablist" aria-label="Open files">
      <div className="tabbar-scroll">
        {tabs.map((tab) => {
          const isActive = tab.path === activePath;
          const { name, parent } = splitNameAndParent(tab.path);
          const showParent = duplicateNames.has(name) && Boolean(parent);

          return (
            <div
              key={tab.path}
              ref={isActive ? activeTabElRef : null}
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              className={`editor-tab ${isActive ? "is-active" : ""} ${tab.dirty ? "is-dirty" : ""} ${dropPath === tab.path && dragPath !== tab.path ? "is-drop-target" : ""}`}
              title={tab.path}
              draggable
              onClick={() => onSelectTab(tab.path)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseTab(tab.path);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                const menuW = 188;
                const menuH = 210;
                const x = Math.max(
                  8,
                  Math.min(e.clientX, window.innerWidth - menuW - 8),
                );
                const y = Math.max(
                  8,
                  Math.min(e.clientY, window.innerHeight - menuH - 8),
                );
                setMenu({ x, y, path: tab.path });
              }}
              onDragStart={(e) => {
                setDragPath(tab.path);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", tab.path);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragPath && dragPath !== tab.path) {
                  setDropPath(tab.path);
                }
              }}
              onDragLeave={() => {
                if (dropPath === tab.path) setDropPath(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragPath && dragPath !== tab.path) {
                  onReorderTabs(dragPath, tab.path);
                }
                setDragPath(null);
                setDropPath(null);
              }}
              onDragEnd={() => {
                setDragPath(null);
                setDropPath(null);
              }}
            >
              <FileTypeIcon name={name} size={12} />
              <span className="editor-tab-name">{name}</span>
              {showParent && (
                <span className="editor-tab-parent">{parent}</span>
              )}
              <button
                type="button"
                className="editor-tab-close"
                title={tab.dirty ? "Unsaved changes — click to close" : "Close tab (⌘W)"}
                aria-label={`Close ${name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.path);
                }}
              >
                {tab.dirty ? (
                  <>
                    <span className="editor-tab-dirty-dot" />
                    <X size={11} className="editor-tab-close-x" />
                  </>
                ) : (
                  <X size={11} />
                )}
              </button>
            </div>
          );
        })}
      </div>

      {menu && (
        <div
          className="context-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="context-item"
            onClick={() => {
              const p = menu.path;
              setMenu(null);
              onCloseTab(p);
            }}
          >
            Close
          </button>
          <button
            type="button"
            className="context-item"
            disabled={tabs.length <= 1}
            onClick={() => {
              const p = menu.path;
              setMenu(null);
              onCloseOtherTabs(p);
            }}
          >
            Close Others
          </button>
          <button
            type="button"
            className="context-item"
            disabled={tabs[tabs.length - 1]?.path === menu.path}
            onClick={() => {
              const p = menu.path;
              setMenu(null);
              onCloseTabsToRight(p);
            }}
          >
            Close to the Right
          </button>
          <button
            type="button"
            className="context-item"
            onClick={() => {
              setMenu(null);
              onCloseAllTabs();
            }}
          >
            Close All
          </button>
          <div className="context-sep" />
          <button
            type="button"
            className="context-item"
            onClick={() => {
              const p = menu.path;
              setMenu(null);
              onCopyPath(p, true);
            }}
          >
            Copy Relative Path
          </button>
          <button
            type="button"
            className="context-item"
            onClick={() => {
              const p = menu.path;
              setMenu(null);
              onRevealInFinder(p);
            }}
          >
            Reveal in Finder
          </button>
        </div>
      )}
    </div>
  );
}
