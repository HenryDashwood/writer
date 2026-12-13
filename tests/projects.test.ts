import { expect, test } from "bun:test";
import { matchingProjects, projectTabs } from "../src/projects";

test("project search keeps recency, excludes the current project and matches parent folders", () => {
  const paths = ["/Writing", "/California/Notes", "/Skiing/Notes", "/California/Essay"];
  expect(matchingProjects(paths, "/Writing", "")).toEqual(paths.slice(1));
  expect(matchingProjects(paths, null, "  not CAL  ")).toEqual(["/California/Notes"]);
});

test("restore keeps tab order and ignores neighbouring folders and traversal", () => {
  const paths = ["/blog/a", "/blog-old/b", "/blog/../b", "/blog/c", "/blog/a"];
  expect(projectTabs("/blog", paths, "/blog/c")).toEqual({
    tabs: ["/blog/a", "/blog/c"], active: "/blog/c",
  });
  expect(projectTabs("/blog", paths, "/blog-old/b").active).toBe("/blog/a");
  expect(projectTabs("/", [], "/file").tabs).toEqual(["/file"]);
  expect(projectTabs("/empty", [], null).active).toBeUndefined();
});
