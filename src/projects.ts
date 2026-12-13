export const recentProjectLimit = 20;

export function matchingProjects(paths: string[], current: string | null, query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  return paths.filter((path) => {
    const lower = path.toLowerCase();
    return path !== current && terms.every((term) => lower.includes(term));
  });
}

export function projectTabs(root: string, paths: string[], last: string | null) {
  const prefix = root.endsWith("/") ? root : root + "/";
  const inside = (path: string) => path.startsWith(prefix) && !path.split("/").includes("..");
  const tabs = [...new Set(paths.filter(inside))];
  const active = last && inside(last) ? last : tabs[0];
  if (active && !tabs.includes(active)) tabs.push(active);
  return { tabs, active };
}
