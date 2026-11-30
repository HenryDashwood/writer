import {
  BookOpen,
  File,
  FileAudio,
  FileCode,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  FileVideo,
  Hexagon,
  Lock,
  Palette,
  Settings2,
  Terminal,
} from "lucide-react";

export function FileTypeIcon({
  name,
  size = 13,
}: {
  name: string;
  size?: number;
}) {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";

  if (
    lower === "writer.md" ||
    lower === "readme.md" ||
    lower === "claude.md" ||
    lower === "agents.md"
  ) {
    return <BookOpen size={size} className="tree-icon tree-icon-guide" />;
  }
  if (ext === "mdx") {
    return <Hexagon size={size} className="tree-icon tree-icon-mdx" />;
  }
  if (ext === "md" || ext === "markdown" || ext === "mdown" || ext === "mkd") {
    return <FileText size={size} className="tree-icon tree-icon-md" />;
  }
  if (ext === "ts" || ext === "tsx") {
    return <FileCode size={size} className="tree-icon tree-icon-ts" />;
  }
  if (ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs") {
    return <FileCode size={size} className="tree-icon tree-icon-js" />;
  }
  if (ext === "css" || ext === "scss" || ext === "sass" || ext === "less") {
    return <Palette size={size} className="tree-icon tree-icon-css" />;
  }
  if (ext === "json" || ext === "jsonc") {
    return <FileJson size={size} className="tree-icon tree-icon-json" />;
  }
  if (ext === "toml" || ext === "yaml" || ext === "yml" || ext === "env") {
    return <Settings2 size={size} className="tree-icon tree-icon-config" />;
  }
  if (ext === "rs") {
    return <FileCode2 size={size} className="tree-icon tree-icon-rust" />;
  }
  if (ext === "py" || ext === "html" || ext === "xml" || ext === "sql") {
    return <FileCode2 size={size} className="tree-icon tree-icon-code" />;
  }
  if (ext === "sh" || ext === "zsh" || ext === "bash") {
    return <Terminal size={size} className="tree-icon tree-icon-shell" />;
  }
  if (
    ext === "png" ||
    ext === "jpg" ||
    ext === "jpeg" ||
    ext === "webp" ||
    ext === "gif" ||
    ext === "svg" ||
    ext === "ico" ||
    ext === "icns"
  ) {
    return <FileImage size={size} className="tree-icon tree-icon-media" />;
  }
  if (
    ext === "mp3" ||
    ext === "wav" ||
    ext === "m4a" ||
    ext === "ogg" ||
    ext === "flac"
  ) {
    return <FileAudio size={size} className="tree-icon tree-icon-audio" />;
  }
  if (ext === "mp4" || ext === "mov" || ext === "webm") {
    return <FileVideo size={size} className="tree-icon tree-icon-audio" />;
  }
  if (ext === "lock" || ext === "lockb") {
    return <Lock size={size} className="tree-icon tree-icon-muted" />;
  }
  if (ext === "txt") {
    return <FileText size={size} className="tree-icon tree-icon-muted" />;
  }
  return <File size={size} className="tree-icon tree-icon-muted" />;
}
