// node --test packages/issues/mods/issues/data.test.mjs
// What labels say, the groups and their order, the search, and the text for an agent.
import test from "node:test";
import assert from "node:assert/strict";
import { data, app, open, node } from "../../../../docs/tests/issues-host.mjs";

const { grouped, forAgent, search, sorted, classify, priorityOf, typeOf, areaOf, isBlockedLabel, fetchIssues, priorityFromField, filterMilestone, NONE } = data;

test("priority labels in the spellings repositories use, from 0 (most urgent) to 3", () => {
  const priorities = {
    "priority:P1": 1, "P1": 1, "p0": 0, "P1: High": 1, "priority-2": 2, "priority: high": 1, "prio:low": 3,
    "priority/critical-urgent": 0, "priority/important-soon": 1, "priority/important-longterm": 2, "priority/backlog": 3,
    "high priority": 1, "Low-Priority": 3, "P4": 3,
    "p2p": null, "priority": null, "phase 1": null, "bug": null, "urgent": null,
  };
  for (const [name, level] of Object.entries(priorities)) assert.equal(priorityOf(name), level, name);
});

test("type and area labels lose their prefix, and a repository's own word stays a plain label", () => {
  assert.equal(typeOf("type:Bug"), "Bug");
  assert.equal(typeOf("kind/feature"), "feature");
  assert.equal(typeOf("enhancement"), "enhancement");
  assert.equal(typeOf("balance"), null);
  assert.equal(areaOf("area:ui"), "ui");
  assert.equal(areaOf("component/api"), "api");
  assert.equal(areaOf("scope: docs"), "docs");
  assert.equal(areaOf("areas"), null);
});

test("blocked labels, and words that only look like one", () => {
  for (const name of ["blocked", "Blocked", "blocked: upstream", "blocked/design", "blocked (legal)", "blocked by upstream", "blocked-upstream",
    "blocked_on_release", "status: blocked", "Status/Blocked", "state:blocked", "S-blocked", "status: blocked: upstream"]) assert.ok(isBlockedLabel(name), name);
  for (const name of ["unblocked", "status: unblocked", "not blocked", "blocker", "priority: blocker", "blocking", "blocked users", "blockedlist",
    "blocked-only", "area:blocked", "bug"]) assert.ok(!isBlockedLabel(name), name);
});

test("the most urgent of several priority labels wins, and a GitHub issue type over type labels", () => {
  assert.deepEqual(classify(["P2", "priority: high", "area:ui", "component:ui", "bug"]), { priority: 1, areas: ["ui"], types: ["bug"] });
  assert.deepEqual(classify(["bug"], "Task"), { priority: null, areas: [], types: ["Task"] });
});

const issue = (number, names, extra = {}) => ({
  number, title: `t${number}`, updated: number, labels: names.map(name => ({ name, color: "#000000" })), names,
  ...classify(names, extra.issueType ?? null), blockedBy: [], blocking: [], sub: null, ...extra,
});
const shape = (view, list) => grouped(view, list).map(g => [g.title, g.issues.map(i => i.number)]);

test("the four views", () => {
  const issues = [
    issue(1, ["bug", "priority:P1", "area:ui"]),
    issue(2, ["type:feature", "area:ui", "component:raids"], { blockedBy: [{ number: 1 }] }),
    issue(3, ["enhancement", "needs-decision"], { sub: { total: 2, completed: 1 } }),
    issue(4, ["P1", "release"], { issueType: "Feature", blocking: [{ number: 2 }] }),
    issue(5, ["documentation", "low priority"], { sub: { total: 1, completed: 1 } }),
  ];
  // Within P1, release work that blocks others beats a bug; unranked issues come last, newest first.
  assert.deepEqual(shape("priority", issues), [["P1 · High", [4, 1]], ["P3 · Low", [5]], ["No priority", [3, 2]]]);
  // An open sub-issue holds its parent; `needs-decision` means nothing.
  assert.deepEqual(shape("flow", issues), [["Ready to start", [4, 1, 5]], ["Waiting on sub-issues", [3]], ["Waiting on other issues", [2]]]);
  // An issue with two areas shows in both.
  assert.deepEqual(shape("area", issues), [["raids", [2]], ["ui", [1, 2]], ["No area", [4, 5, 3]]]);
  // The issue type "Feature" and the label `type:feature` are one group, titled as first seen.
  assert.deepEqual(shape("type", issues), [["bug", [1]], ["feature", [4, 2]], ["enhancement", [3]], ["documentation", [5]]]);
  assert.deepEqual(sorted(issues).map(i => i.number), [4, 1, 5, 3, 2]);
});

test("a label marks an issue as blocked only where no open issue does, and goes before open sub-issues", () => {
  const issues = [issue(1, ["blocked: upstream"]), issue(2, ["blocked"], { blockedBy: [{ number: 4 }] }),
    issue(3, ["S-blocked"], { sub: { total: 2, completed: 1 } }), issue(4, ["unblocked"])];
  assert.deepEqual(shape("flow", issues), [["Ready to start", [4]], ["Waiting on other issues", [2]], ["Marked as blocked", [3, 1]]]);
});

test("search: every word in the title, a label, the issue type, an assignee or the start of the number", () => {
  const mk = (number, title, names, assignees = [], issueType = null) => ({ number, title, names, assignees, issueType });
  const list = [mk(12, "Cache the tiles", ["good first issue", "area:ui"], ["Robin"]), mk(120, "Fix the 12 hour clock", ["bug"]), mk(3, "Say hello to robin", [], ["noor"], "Feature")];
  for (const [text, want] of [["", [12, 120, 3]], ["  ", [12, 120, 3]], ["TILES", [12]], ["12", [12, 120]], ["#12", [12]], ["#1", [12, 120]], ["#120", [120]], ["hour", [120]],
    ["good first", [12]], ["area:ui", [12]], ["feature", [3]], ["robin", [12, 3]], ["@robin", [12]], ["robin hello", [3]], ["bug tiles", []], ["#3", [3]], ["20", []]]) {
    assert.deepEqual(search(list, text).map(i => i.number), want, `search "${text}"`);
  }
});

test("the text for an agent has no control character that a terminal would act on when it is pasted", () => {
  const i = { number: 7, title: "Fix it", url: "https://github.com/me/a/issues/7", body: "One\r\n\tTwo 한글 👍" };
  assert.equal(forAgent("me/a", i), "GitHub issue me/a#7: Fix it\nhttps://github.com/me/a/issues/7\n\nOne\n\tTwo 한글 👍");
  assert.equal(forAgent("me/a", { ...i, body: "" }), "GitHub issue me/a#7: Fix it\nhttps://github.com/me/a/issues/7\n\n(No description.)");
  assert.ok(!/[\u001b\u009b\u0003]/.test(forAgent("me/a", { ...i, title: "a\u001b[201~b", body: "x\u001b[201~\u0003y\u009b201~" })));
});

test("nothing in the mod writes to GitHub", async () => {
  const { readFileSync } = await import("node:fs");
  for (const name of ["data.js", "main.js"]) {
    const source = readFileSync(new URL(name, import.meta.url), "utf8");
    assert.doesNotMatch(source, /mutation|"-X"|"--method"|"POST"|"PATCH"|"DELETE"|issue", "(edit|create|close)/, name);
  }
});

// ---- Estados, milestones y el campo Priority ----

const field = (name, field = "Priority") => ({ issueFieldValues: { nodes: [{ __typename: "IssueFieldSingleSelectValue", name, field: { name: field } }] } });
const reads = async (nodes, { milestones = [], ...opts } = {}) => {
  await open();
  const queries = [];
  app.exec = async (_cmd, args) => {
    const query = args.find(a => a.startsWith("query="));
    queries.push(query);
    const closed = query.includes("states:CLOSED");
    return { code: 0, stderr: "", stdout: JSON.stringify({ data: { repository: { nameWithOwner: "me/a", labels: { nodes: [] }, milestones: { nodes: milestones },
      issues: { totalCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: closed ? nodes.filter(n => n.state === "CLOSED") : nodes.filter(n => n.state !== "CLOSED") } } } }) };
  };
  return { queries, result: await fetchIssues("me/a", "/a", null, () => true, opts) };
};

test("the Priority field wins over labels where the repository uses it", async () => {
  const { result } = await reads([node(1, { names: ["P0"], ...field("Medium") }), node(2, { names: ["P1"] })]);
  const [a, b] = result.issues;
  assert.deepEqual([a.priority, a.priorityFrom, a.priorityName], [2, "field", "Medium"]);
  assert.deepEqual([b.priority, b.priorityFrom, b.priorityName], [null, null, null]);
  assert.equal(result.fielded, true);
  const plain = (await reads([node(3, { names: ["P1"] })])).result;
  assert.deepEqual([plain.issues[0].priority, plain.issues[0].priorityFrom, plain.fielded], [1, "label", false]);
});

test("field values name levels", () => {
  const levels = { Urgent: 0, Critical: 0, High: 1, Medium: 2, Low: 3, P2: 2, Someday: 3, Whatever: null };
  for (const [name, level] of Object.entries(levels)) assert.equal(priorityFromField(name), level, name);
});

test("Priority field values with a level prefix name their level", () => {
  const levels = { "P1: High": 1, "P0 - Critical": 0, "P2 (Medium)": 2, "High": 1, "Whatever": null };
  for (const [name, level] of Object.entries(levels)) assert.equal(priorityFromField(name), level, name);
});

test("closed reads ask for CLOSED once", async () => {
  const closedNode = node(9, { state: "CLOSED", closedAt: "2026-02-03T00:00:00Z" });
  const closed = await reads([node(1), closedNode], { state: "closed" });
  assert.equal(closed.queries.length, 1);
  assert.match(closed.queries[0], /states:CLOSED/);
  assert.deepEqual(closed.result.issues.map(i => [i.number, i.state, i.closed]), [[9, "closed", Date.parse("2026-02-03T00:00:00Z")]]);
  const all = await reads([node(1), closedNode], { state: "all" });
  assert.equal(all.queries.filter(q => q.includes("after:$cursor,states:OPEN")).length, 1);
  assert.equal(all.queries.filter(q => q.includes("states:CLOSED")).length, 1);
  assert.deepEqual(all.result.issues.map(i => i.state), ["open", "closed"]);
});

test("a host without issue fields is read without them", async () => {
  await open();
  const queries = [];
  app.exec = async (_cmd, args) => {
    const query = args.find(a => a.startsWith("query="));
    queries.push(query);
    if (query.includes("issueFieldValues")) return { code: 1, stdout: "", stderr: "Field 'issueFieldValues' doesn't exist on type 'Issue'" };
    return { code: 0, stderr: "", stdout: JSON.stringify({ data: { repository: { nameWithOwner: "me/a", labels: { nodes: [] },
      issues: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [node(1)] } } } }) };
  };
  const result = await fetchIssues("me/a", "/a", null);
  assert.equal(queries.length, 2);
  assert.deepEqual([result.issues.length, result.fielded], [1, false]);
});

const ms = (number, title, dueOn = null) => ({ number, title, dueOn });
const withMs = (number, milestone, extra = {}) => issue(number, [], { milestone, assignees: [], ...extra });

test("milestone view", () => {
  const v1 = { number: 1, title: "v1", due: Date.parse("2027-01-10") }, v2 = { number: 2, title: "v2", due: Date.parse("2027-03-01") }, backlog = { number: 3, title: "Backlog", due: null };
  const groups = grouped("milestone", [withMs(1, v2), withMs(2, backlog), withMs(3, v1), withMs(4, null)]);
  assert.deepEqual(groups.map(g => g.title), ["v1", "v2", "Backlog", "No milestone"]);
  assert.deepEqual(groups.map(g => g.id), ["m1", "m2", "m3", NONE]);
});

test("assignee view", () => {
  const groups = grouped("assignee", [withMs(1, null, { assignees: ["cy", "ana"] }), withMs(2, null, { assignees: ["bo"] }), withMs(3, null, { assignees: [] })]);
  assert.deepEqual(groups.map(g => [g.title, g.issues.map(i => i.number)]), [["ana", [1]], ["bo", [2]], ["cy", [1]], ["Unassigned", [3]]]);
});

test("milestone filter", () => {
  const list = [withMs(1, { number: 5, title: "v5", due: null }), withMs(2, null), withMs(3, { number: 6, title: "v6", due: null })];
  const pick = sel => filterMilestone(list, sel).map(i => i.number);
  assert.deepEqual([pick(null), pick(NONE), pick(5)], [[1, 2, 3], [2], [1]]);
});

test("the milestones of the repository come with the issues", async () => {
  const { result } = await reads([node(1, { milestone: { number: 4, title: "v4", dueOn: "2027-01-10T00:00:00Z" } })], { milestones: [ms(4, "v4", "2027-01-10T00:00:00Z"), ms(5, "Later")] });
  assert.deepEqual(result.milestones, [{ number: 4, title: "v4", due: Date.parse("2027-01-10T00:00:00Z") }, { number: 5, title: "Later", due: null }]);
  assert.deepEqual(result.issues[0].milestone, { number: 4, title: "v4", due: Date.parse("2027-01-10T00:00:00Z") });
});
