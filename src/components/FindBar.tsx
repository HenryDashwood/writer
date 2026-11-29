import { useEffect, useRef } from "react";
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Regex,
  WholeWord,
  X,
} from "lucide-react";
import type {
  FindOptions,
  FindStateSnapshot,
} from "../editor/searchExtension";

interface FindBarProps {
  options: FindOptions;
  snapshot: FindStateSnapshot;
  showReplace: boolean;
  replaceText: string;
  focusNonce: number;
  onOptionsChange: (next: FindOptions) => void;
  onToggleReplace: () => void;
  onReplaceTextChange: (text: string) => void;
  onStep: (delta: 1 | -1) => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}

export function FindBar({
  options,
  snapshot,
  showReplace,
  replaceText,
  focusNonce,
  onOptionsChange,
  onToggleReplace,
  onReplaceTextChange,
  onStep,
  onReplaceOne,
  onReplaceAll,
  onClose,
}: FindBarProps) {
  const findInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const input = findInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusNonce]);

  const countLabel = snapshot.error
    ? snapshot.error
    : !options.query
      ? ""
      : snapshot.total === 0
        ? "No results"
        : `${snapshot.currentIndex + 1} / ${snapshot.total}`;

  return (
    <div
      className="find-bar"
      role="search"
      aria-label="Find and replace in document"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="find-row">
        <button
          type="button"
          className="find-expand-btn"
          onClick={onToggleReplace}
          title={showReplace ? "Hide Replace (⌥⌘F)" : "Show Replace (⌥⌘F)"}
          aria-expanded={showReplace}
        >
          {showReplace ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>

        <div className="find-input-wrap">
          <input
            ref={findInputRef}
            type="text"
            className={`find-input ${snapshot.error ? "is-error" : ""}`}
            placeholder="Find…"
            value={options.query}
            onChange={(e) =>
              onOptionsChange({ ...options, query: e.target.value })
            }
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onStep(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <div className="find-toggles">
            <button
              type="button"
              className={`find-toggle-btn ${options.caseSensitive ? "is-on" : ""}`}
              onClick={() =>
                onOptionsChange({
                  ...options,
                  caseSensitive: !options.caseSensitive,
                })
              }
              title="Match case"
              aria-pressed={options.caseSensitive}
            >
              <CaseSensitive size={13} />
            </button>
            <button
              type="button"
              className={`find-toggle-btn ${options.wholeWord ? "is-on" : ""}`}
              onClick={() =>
                onOptionsChange({ ...options, wholeWord: !options.wholeWord })
              }
              title="Match whole word"
              aria-pressed={options.wholeWord}
            >
              <WholeWord size={13} />
            </button>
            <button
              type="button"
              className={`find-toggle-btn ${options.regex ? "is-on" : ""}`}
              onClick={() =>
                onOptionsChange({ ...options, regex: !options.regex })
              }
              title="Use regular expression"
              aria-pressed={options.regex}
            >
              <Regex size={13} />
            </button>
          </div>
        </div>

        <span
          className={`find-count ${snapshot.error || (options.query && snapshot.total === 0) ? "is-empty" : ""}`}
        >
          {countLabel}
        </span>

        <div className="find-nav">
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            disabled={snapshot.total === 0}
            onClick={() => onStep(-1)}
            title="Previous match (⇧↵ / ⇧⌘G)"
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            disabled={snapshot.total === 0}
            onClick={() => onStep(1)}
            title="Next match (↵ / ⌘G)"
          >
            <ChevronDown size={14} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            onClick={onClose}
            title="Close (Esc)"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {showReplace && (
        <div className="find-row find-replace-row">
          <span className="find-expand-spacer" />
          <input
            type="text"
            className="find-input find-replace-input"
            placeholder="Replace…"
            value={replaceText}
            onChange={(e) => onReplaceTextChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (e.metaKey) {
                  onReplaceAll();
                } else {
                  onReplaceOne();
                }
              }
            }}
          />
          <button
            type="button"
            className="small-btn find-action-btn"
            disabled={snapshot.total === 0}
            onClick={onReplaceOne}
            title="Replace current match (↵)"
          >
            Replace
          </button>
          <button
            type="button"
            className="small-btn find-action-btn"
            disabled={snapshot.total === 0}
            onClick={onReplaceAll}
            title="Replace all matches (⌘↵)"
          >
            All
          </button>
        </div>
      )}
    </div>
  );
}
