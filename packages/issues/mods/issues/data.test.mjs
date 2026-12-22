// node --test packages/issues/mods/issues/data.test.mjs
// What labels say, the groups and their order, the search, and the text for an agent.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { data, app, open, node, pull, rollup, writes, comment, review, conversation } from "../../../../docs/tests/issues-host.mjs";

// Nothing a stub answers writes either: the host notes the program it runs, and a stub that answers by itself does too.
afterEach(() => { assert.deepEqual(app.violations ?? [], [], "a program that writes was run"); app.violations = []; });
const noted = (cmd, args) => { const wrote = writes(cmd, args); if (wrote) app.violations.push(wrote); };

const { grouped, forAgent, search, sorted, classify, priorityOf, typeOf, areaOf, isBlockedLabel, fetchIssues, fetchRuns, searchGitHub, fetchConversation, timeline, foldText, withState, runGroup, runsLabel, runBoard, searchRuns, priorityFromField, filterMilestone, NONE } = data;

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
  app.exec = async (cmd, args) => {
    noted(cmd, args);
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
  app.exec = async (cmd, args) => {
    noted(cmd, args);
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


// ---- Pull requests and their checks ----

const { checksOf, checksLabel, fetchPulls, searchPulls, pullGroups } = data;
const pulls = async (list, { total = null, more = false, go } = {}) => {
  await open({ pulls: list, pullsTotal: total, pullsMore: more });
  app.calls.length = 0;
  return fetchPulls("me/a", "/a", null, go);
};

test("checks roll up, skipped ones left out", () => {
  const cases = [
    [{ SUCCESS: 12, SKIPPED: 2 }, {}, "✓ 12/12", "passed"],
    [{ FAILURE: 1, SUCCESS: 13 }, {}, "✗ 1/14", "failed"],
    [{ IN_PROGRESS: 3, SUCCESS: 11 }, {}, "● 3/14", "running"],
    [{ FAILURE: 1, IN_PROGRESS: 2, SUCCESS: 11 }, {}, "✗ 1/14", "failed"],
    [{}, { ERROR: 1, SUCCESS: 1 }, "✗ 1/2", "failed"],
    [{ SKIPPED: 3 }, {}, "– 3 skipped", "skipped"],
  ];
  for (const [runs, contexts, label, state] of cases) {
    const c = checksOf(rollup({ runs, contexts }));
    assert.equal(checksLabel(c), label, label);
    assert.equal(c.state, state, label);
  }
});

test("the runs of a check rollup list failed ones first, then running, then the rest", () => {
  const c = checksOf(rollup({ runs: { SUCCESS: 1, FAILURE: 1, IN_PROGRESS: 1, SKIPPED: 1 }, contexts: { PENDING: 1 }, nodes: [
    { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://x/1" },
    { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SKIPPED", detailsUrl: "https://x/2" },
    { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://x/3" },
    { __typename: "CheckRun", name: "e2e", status: "IN_PROGRESS", conclusion: null, detailsUrl: "https://x/4" },
    { __typename: "StatusContext", context: "deploy", state: "PENDING", targetUrl: "https://x/5" },
  ] }));
  assert.deepEqual(c.runs.map(r => [r.name, r.result, r.url]), [["test", "failed", "https://x/3"], ["e2e", "running", "https://x/4"],
    ["deploy", "running", "https://x/5"], ["build", "passed", "https://x/1"], ["lint", "skipped", "https://x/2"]]);
});

test("a pull request without checks has no CI, and that is no error", async () => {
  for (const list of [[pull(1, { checks: null })], [pull(2)]]) {
    const { pulls: read } = await pulls(list);
    assert.equal(read[0].checks.total, 0);
    assert.equal(read[0].checks.state, "none");
    assert.equal(checksLabel(read[0].checks), "no CI");
  }
  assert.deepEqual(checksOf(null).runs, []);
});

test("fetchPulls asks only for open pull requests, with the host and -f", async () => {
  await pulls([pull(1)]);
  const calls = app.calls.filter(a => a[0] === "api");
  assert.equal(calls.length, 1);
  const args = calls[0];
  assert.ok(args.includes("graphql") && args.includes("--hostname") && args[args.indexOf("--hostname") + 1] === "github.com");
  const query = args.find(a => a.startsWith("query="));
  assert.match(query, /pullRequests\(/);
  assert.match(query, /states:OPEN/);
  assert.ok(args.includes("owner=me") && args.includes("name=a"));
  for (const k of ["owner=me", "name=a"]) assert.equal(args[args.indexOf(k) - 1], "-f");
  assert.ok(!args.includes("-F"));
});

test("fetchPulls stops at four pages and says how many are open", async () => {
  const list = Array.from({ length: 50 }, (_, k) => pull(k + 1));
  const result = await pulls(list, { total: 230, more: true });
  assert.equal(app.calls.filter(a => a[0] === "api").length, 4);
  assert.deepEqual([result.pulls.length, result.total], [200, 230]);
  let asked = 0;
  assert.equal(await pulls(list, { total: 230, more: true, go: () => ++asked < 1 }), null);
  assert.equal(app.calls.filter(a => a[0] === "api").length, 1);
});

test("pull requests normalize review, draft and what they close", async () => {
  const closes = [{ number: 5, title: "five", url: "https://x/5", repository: { nameWithOwner: "me/a" } }, { number: 9, title: "nine", url: "https://x/9", repository: { nameWithOwner: "me/other" } }];
  const { pulls: read } = await pulls([pull(1, { review: "CHANGES_REQUESTED", draft: true, closes, author: "ana", branch: "fix/x", names: ["bug"] }),
    pull(2, { review: "APPROVED", author: null }), pull(3, { review: "REVIEW_REQUIRED" }), pull(4)]);
  const [a, b, c, d] = read;
  assert.deepEqual([a.review, a.draft, a.author, a.branch, a.names], ["changes", true, "ana", "fix/x", ["bug"]]);
  assert.deepEqual([b.review, b.draft, c.review, d.review], ["approved", false, "required", null]);
  assert.deepEqual(a.closes.map(x => [x.number, x.elsewhere]), [[5, null], [9, "me/other"]]);
  assert.equal(b.author, null);
});

test("pull request groups", async () => {
  const failing = rollup({ runs: { FAILURE: 1, SUCCESS: 2 } }), running = rollup({ runs: { IN_PROGRESS: 1 } }), ok = rollup({ runs: { SUCCESS: 3 } });
  const { pulls: read } = await pulls([
    pull(1, { checks: failing }), pull(2, { checks: running }), pull(3, { review: "CHANGES_REQUESTED", checks: ok }),
    pull(4, { review: "APPROVED" }), pull(5, { draft: true, checks: failing }), pull(6, { checks: ok })]);
  const groups = pullGroups(read);
  assert.deepEqual(groups.map(g => [g.id, g.title, g.issues.map(p => p.number)]), [["failing", "Failing checks", [1]], ["running", "Checks running", [2]],
    ["changes", "Changes requested", [3]], ["ready", "Ready", [6, 4]], ["drafts", "Drafts", [5]]]);
  assert.deepEqual(pullGroups([read[3]]).map(g => g.id), ["ready"]);
});

test("searchPulls: the number, the author, the title, the branch and labels", async () => {
  const { pulls: read } = await pulls([pull(12, { title: "Cache tiles", author: "ana", branch: "feat/tiles" }), pull(120, { title: "Clock", author: "bo", names: ["bug"] }), pull(3, { title: "Docs", author: null })]);
  for (const [text, want] of [["", [12, 120, 3]], ["#12", [12]], ["@ana", [12]], ["@bo", [120]], ["feat", [12]], ["bug", [120]], ["clock", [120]], ["zzz", []]]) {
    assert.deepEqual(searchPulls(read, text).map(p => p.number), want, `search "${text}"`);
  }
});

test("the text for an agent names a pull request as one, without control characters", () => {
  const p = { number: 7, title: "Fix\u001b[201~ it", url: "https://github.com/me/a/pull/7", body: "One\r\nTwo\u0003\u009b" };
  assert.equal(forAgent("me/a", p, "pr"), "GitHub pull request me/a#7: Fix[201~ it\nhttps://github.com/me/a/pull/7\n\nOne\nTwo");
  assert.ok(!/[\u001b\u009b\u0003]/.test(forAgent("me/a", p, "pr")));
  assert.match(forAgent("me/a", p), /^GitHub issue /);
});

// A host that answers each page of pull requests with the nodes `pages` holds, by the cursor it was sent.
const paged = async (pages, repo = "me/a", root = "/a") => {
  await open({ pulls: [] });
  const base = app.exec, seen = [];
  app.exec = async (cmd, args, o) => {
    noted(cmd, args);
    if (!args.some(a => a.includes("pullRequests("))) return base(cmd, args, o);
    const cursor = args.find(a => a.startsWith("cursor="))?.slice(7) ?? null;
    seen.push(args);
    const k = cursor ? Number(cursor.slice(1)) : 0;
    return { code: 0, stderr: "", stdout: JSON.stringify({ data: { repository: { nameWithOwner: "me/a", pullRequests: { totalCount: 99, pageInfo: { hasNextPage: k + 1 < pages.length, endCursor: `c${k + 1}` }, nodes: pages[k] } } } }) };
  };
  return { result: await fetchPulls(repo, root, null), seen };
};

test("a pull request whose checks were all skipped says so, not no CI", () => {
  const all = checksOf(rollup({ runs: { SKIPPED: 3 } }));
  assert.deepEqual([all.state, all.skipped, all.total], ["skipped", 3, 0]);
  const mixed = checksOf(rollup({ runs: { SKIPPED: 1, NEUTRAL: 1, SUCCESS: 2 } }));
  assert.deepEqual([checksLabel(mixed), mixed.skipped], ["✓ 2/2", 2]);
  for (const r of [null, rollup()]) {
    const none = checksOf(r);
    assert.deepEqual([checksLabel(none), none.state, none.skipped], ["no CI", "none", 0]);
  }
  assert.deepEqual(pullGroups([{ number: 1, updated: 1, draft: false, review: null, checks: all }]).map(g => g.id), ["ready"]);
});

test("fetchPulls sends each page's cursor", async () => {
  const { result, seen } = await paged([[pull(1), pull(2)], [pull(3), pull(4)], [pull(5)]]);
  assert.deepEqual(seen.map(a => a.find(x => x.startsWith("cursor="))), [undefined, "cursor=c1", "cursor=c2"]);
  assert.deepEqual(result.pulls.map(p => p.number), [1, 2, 3, 4, 5]);
});

test("a pull request repeated across pages is listed once", async () => {
  const { result } = await paged([[pull(1), pull(2)], [pull(2), pull(3)]]);
  assert.deepEqual(result.pulls.map(p => p.number), [1, 2, 3]);
});

test("fetchPulls asks the repository's own host", async () => {
  const { seen } = await paged([[pull(1)]], "git.example.com/me/a");
  assert.equal(seen[0][seen[0].indexOf("--hostname") + 1], "git.example.com");
});

test("check states: timed out and cancelled fail, queued runs, neutral and stale stay out of the total", () => {
  for (const [runs, label, state] of [[{ TIMED_OUT: 1, SUCCESS: 1 }, "✗ 1/2", "failed"], [{ CANCELLED: 1 }, "✗ 1/1", "failed"], [{ QUEUED: 2, SUCCESS: 1 }, "● 2/3", "running"],
    [{ NEUTRAL: 1, STALE: 1, SUCCESS: 2 }, "✓ 2/2", "passed"]]) {
    const c = checksOf(rollup({ runs }));
    assert.deepEqual([checksLabel(c), c.state], [label, state], label);
  }
});

test("a pull request with running checks and changes requested is in Checks running", () => {
  const p = { number: 1, updated: 1, draft: false, review: "changes", checks: checksOf(rollup({ runs: { IN_PROGRESS: 1 } })) };
  assert.deepEqual(pullGroups([p]).map(g => g.id), ["running"]);
});

// ---- CI runs ----

const run = (id, { workflow = "Checks", branch = "main", event = "push", status = "completed", conclusion = "success", at = id } = {}) =>
  ({ id, workflow, branch, event, status, conclusion, url: `https://x/runs/${id}`, at });
const raw = (id, over = {}) => ({ id, name: "Checks", head_branch: "main", event: "push", status: "completed", conclusion: "success", html_url: `https://x/runs/${id}`,
  created_at: "2026-01-02T03:04:05Z", run_number: 9, actor: { login: "ana" }, ...over });
const answering = answer => { app.exec = async (cmd, args, opts) => { noted(cmd, args); app.calls.push(Object.assign([...args], opts)); return answer(args); }; };

test("fetchRuns reads one page of runs with the parameters in the URL", async () => {
  await open();
  answering(() => ({ code: 0, stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" }));
  app.calls = [];
  await fetchRuns("me/a", "/a", null);
  await fetchRuns("git.example.com/me/a", "/a", null);
  assert.deepEqual(app.calls.map(a => [...a]), [
    ["api", "--hostname", "github.com", "repos/me/a/actions/runs?per_page=100"],
    ["api", "--hostname", "git.example.com", "repos/me/a/actions/runs?per_page=100"]]);
});

test("fetchRuns keeps eight fields of each run", async () => {
  await open();
  answering(() => ({ code: 0, stdout: JSON.stringify({ total_count: 120, workflow_runs: [raw(1), raw(2, { head_branch: null, conclusion: null, status: "queued" })] }), stderr: "" }));
  const { runs, total } = await fetchRuns("me/a", "/a", null);
  assert.equal(total, 120);
  assert.deepEqual(Object.keys(runs[0]), ["id", "workflow", "branch", "event", "status", "conclusion", "url", "at"]);
  assert.deepEqual(runs[0], { id: 1, workflow: "Checks", branch: "main", event: "push", status: "completed", conclusion: "success", url: "https://x/runs/1", at: Date.parse("2026-01-02T03:04:05Z") });
  assert.equal(runs[1].branch, "");
  assert.equal(runs[1].conclusion, null);
});

test("fetchRuns treats a 404 as no runs", async () => {
  await open();
  answering(() => ({ code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }));
  assert.deepEqual(await fetchRuns("me/a", "/a", null), { runs: [], total: 0 });
});

test("fetchRuns throws on a refused read", async () => {
  await open();
  answering(() => ({ code: 1, stdout: "", stderr: "gh: Bad credentials (HTTP 401)" }));
  await assert.rejects(fetchRuns("me/a", "/a", null), /HTTP 401/);
});

test("runGroup sorts a run by what it says, pull request runs first", () => {
  const table = [
    [{ status: "in_progress", conclusion: null }, "running"], [{ status: "queued", conclusion: null }, "running"],
    [{ conclusion: "failure" }, "failing"], [{ conclusion: "timed_out" }, "failing"], [{ conclusion: "startup_failure" }, "failing"],
    [{ conclusion: "success" }, "passed"],
    [{ conclusion: "cancelled" }, "other"], [{ conclusion: "skipped" }, "other"], [{ conclusion: "neutral" }, "other"], [{ conclusion: "stale" }, "other"],
    [{ conclusion: "action_required" }, "other"], [{ conclusion: null }, "other"],
    [{ branch: "refs/pull/129/head", event: "dynamic", conclusion: "success" }, "pulls"],
    [{ event: "pull_request", conclusion: "failure" }, "pulls"], [{ event: "pull_request_target" }, "pulls"],
  ];
  for (const [over, group] of table) assert.equal(runGroup(run(1, over)), group, JSON.stringify(over));
});

test("runsLabel marks a run by its group, and a pull request run by its conclusion", () => {
  assert.equal(runsLabel(run(1)), "✓");
  assert.equal(runsLabel(run(1, { conclusion: "failure" })), "✗");
  assert.equal(runsLabel(run(1, { status: "in_progress", conclusion: null })), "●");
  assert.equal(runsLabel(run(1, { conclusion: "cancelled" })), "–");
  assert.equal(runsLabel(run(1, { event: "pull_request", conclusion: "failure" })), "✗");
});

test("runBoard keeps the last run of each workflow and branch", () => {
  const board = runBoard([run(1, { at: 1 }), run(2, { at: 3 }), run(3, { at: 2, conclusion: "failure" }), run(4, { workflow: "Nightly", at: 5, conclusion: "failure" })]);
  assert.deepEqual(board.map(g => [g.id, g.rows.map(r => r.last.workflow)]), [["failing", ["Nightly"]], ["passed", ["Checks"]]]);
  assert.deepEqual(board[1].rows[0].history.map(r => r.at), [2, 1]);
  assert.equal(board[1].rows[0].key, "Checks\nmain");
});

test("runBoard orders groups failing, running, passed, other, pulls and drops empty ones", () => {
  const runs = [run(1, { event: "pull_request" }), run(2, { workflow: "A", conclusion: "cancelled" }), run(3, { workflow: "B" }),
    run(4, { workflow: "C", status: "in_progress", conclusion: null }), run(5, { workflow: "D", conclusion: "failure" })];
  assert.deepEqual(runBoard(runs).map(g => g.id), ["failing", "running", "passed", "other", "pulls"]);
  assert.deepEqual(runBoard([run(1)]).map(g => g.id), ["passed"]);
  assert.deepEqual(runBoard([]), []);
});

test("runBoard sorts rows in a group by their last run, newest first", () => {
  const board = runBoard([run(1, { workflow: "A", at: 10 }), run(2, { workflow: "B", at: 30 }), run(3, { workflow: "C", at: 20 })]);
  assert.deepEqual(board[0].rows.map(r => r.last.workflow), ["B", "C", "A"]);
});

test("runBoard keeps the same workflow on two branches apart", () => {
  const board = runBoard([run(1, { branch: "main" }), run(2, { branch: "dev" })]);
  assert.equal(board[0].rows.length, 2);
});

test("runBoard keeps a pull request's run apart from the same branch", () => {
  const board = runBoard([run(1, { at: 1, conclusion: "failure" }), run(2, { at: 2, event: "pull_request" })]);
  assert.deepEqual(board.map(g => [g.id, g.rows.map(r => r.last.id)]), [["failing", [1]], ["pulls", [2]]]);
});

test("a run with no name is kept and searchable", async () => {
  await open();
  answering(() => ({ code: 0, stdout: JSON.stringify({ total_count: 1, workflow_runs: [raw(1, { name: null, event: null })] }), stderr: "" }));
  const { runs } = await fetchRuns("me/a", "/a", null);
  assert.equal(runs[0].workflow, "");
  assert.equal(searchRuns(runBoard(runs).flatMap(g => g.rows), "main").length, 1);
});

test("searchRuns matches workflow, branch and event", () => {
  const rows = runBoard([run(1, { workflow: "Nightly", event: "schedule" }), run(2, { workflow: "Checks", branch: "dev" })])[0].rows;
  assert.deepEqual(searchRuns(rows, "nightly").map(r => r.last.workflow), ["Nightly"]);
  assert.deepEqual(searchRuns(rows, "dev").map(r => r.last.workflow), ["Checks"]);
  assert.deepEqual(searchRuns(rows, "schedule").map(r => r.last.workflow), ["Nightly"]);
  assert.equal(searchRuns(rows, "").length, 2);
});

// ---- Search on GitHub ----

const found = async (nodes, { total = nodes.length, text = "bug", kind = "issue", state = "open", fielded = false, repo = "me/a", answer } = {}) => {
  await open({ found: nodes, foundTotal: total });
  app.calls.length = 0;
  if (answer) answering(answer);
  return { result: await searchGitHub(repo, "/a", null, text, { kind, state, fielded }), calls: app.calls.map(a => [...a]) };
};

test("withState adds the state the selector says, unless the text already says one", () => {
  const table = [["bug", "open", "bug is:open"], ["bug", "closed", "bug is:closed"], ["bug", "all", "bug"],
    ["is:closed bug", "open", "is:closed bug"], ["state:open x", "closed", "state:open x"], ["IS:OPEN x", "closed", "IS:OPEN x"]];
  for (const [text, state, want] of table) assert.equal(withState(text, state), want, `${text} / ${state}`);
});

test("withState leaves state-implying qualifiers alone", () => {
  for (const text of ["fix is:merged", "merged:>2024-01-01", "closed:>2024-01-01", "reason:completed", "-is:open bug", "is:unmerged x", "-state:closed x", "IS:MERGED x"]) assert.equal(withState(text, "open"), text, text);
  assert.equal(withState("bug", "open"), "bug is:open");
});

test("searchGitHub keeps the search in this repository", async () => {
  const { calls } = await found([], { text: "repo:x/y -repo:z/w org:o user:u bug" });
  const search = calls[0].find(x => x.startsWith("search="));
  assert.equal(search, "search=repo:me/a is:issue bug is:open");
});

test("searchGitHub sends the user's text only as the search variable", async () => {
  const evil = 'x") { mutation';
  const a = await found([], { text: evil }), b = await found([], { text: "" });
  const queryOf = calls => calls[0].find(x => x.startsWith("query="));
  assert.equal(queryOf(a.calls), queryOf(b.calls));
  assert.ok(!queryOf(a.calls).includes("mutation"));
  assert.equal(a.calls[0].slice(0, 4).join(" "), "api graphql --hostname github.com");
  assert.ok(a.calls[0].find(x => x.startsWith("search=")).endsWith(evil + " is:open"));
  assert.ok(!a.calls[0].includes("-F"));
  assert.deepEqual(a.calls[0].filter((x, i) => a.calls[0][i - 1] === "-f").map(x => x.split("=")[0]), ["query", "search"]);
});

test("searchGitHub asks for issues or pull requests and the state", async () => {
  const search = async opts => (await found([], opts)).calls[0].find(x => x.startsWith("search="));
  assert.equal(await search({ text: "bug" }), "search=repo:me/a is:issue bug is:open");
  assert.equal(await search({ text: "bug", kind: "pr", state: "closed" }), "search=repo:me/a is:pr bug is:closed");
  assert.equal(await search({ text: "bug", state: "all" }), "search=repo:me/a is:issue bug");
  const other = (await found([], { repo: "git.example.com/me/a" })).calls[0];
  assert.deepEqual([other[other.indexOf("--hostname") + 1], other.find(x => x.startsWith("search="))], ["git.example.com", "search=repo:me/a is:issue bug is:open"]);
  const issueQuery = (await found([])).calls[0].find(x => x.startsWith("query="));
  const prQuery = (await found([], { kind: "pr" })).calls[0].find(x => x.startsWith("query="));
  assert.match(issueQuery, /\.\.\. on Issue\{/);
  assert.match(prQuery, /\.\.\. on PullRequest\{/);
  assert.match(issueQuery, /search\(type:ISSUE, query:\$search, first:50\)/);
});

test("searchGitHub returns issues shaped like fetchIssues", async () => {
  const n = node(7, { title: "Crash", names: ["bug", "P1"], milestone: { number: 2, title: "v2", dueOn: null } });
  const { result } = await found([{}, n], { total: 120 });
  assert.equal(result.total, 120);
  assert.equal(result.items.length, 1);
  const [i] = result.items;
  assert.deepEqual([i.number, i.title, i.names, i.milestone, i.priority, i.state], [7, "Crash", ["bug", "P1"], { number: 2, title: "v2", due: null }, 1, "open"]);
  const read = (await reads([n])).result.issues[0];
  assert.deepEqual(i, read);
});

test("searchGitHub returns pull requests shaped like fetchPulls", async () => {
  const p = pull(4, { title: "Fix", review: "APPROVED", checks: rollup({ runs: { FAILURE: 1, SUCCESS: 2 } }) });
  const { result } = await found([p], { kind: "pr", total: 1 });
  assert.equal(result.total, 1);
  const [x] = result.items;
  assert.deepEqual([x.number, x.review, x.checks.state, checksLabel(x.checks)], [4, "approved", "failed", "✗ 1/3"]);
  assert.deepEqual(x, (await pulls([p])).pulls[0]);
});

test("searchGitHub retries without issue fields on an old host", async () => {
  const queries = [];
  const { result } = await found([], { answer: args => {
    const q = args.find(a => a.startsWith("query="));
    queries.push(q);
    return q.includes("issueFieldValues") ? { code: 1, stdout: "", stderr: "Field 'issueFieldValues' doesn't exist on type 'Issue'" }
      : { code: 0, stderr: "", stdout: JSON.stringify({ data: { search: { issueCount: 1, nodes: [node(1)] } } }) };
  } });
  assert.equal(queries.length, 2);
  assert.ok(queries[0].includes("issueFieldValues") && !queries[1].includes("issueFieldValues"));
  assert.deepEqual(result.items.map(i => i.number), [1]);
});

test("searchGitHub takes the priority from the field alone when the repository uses it", async () => {
  const nodes = [node(1, { names: ["P0"] }), node(2, { names: ["P1"], ...field("Medium") })];
  const [a, b] = (await found(nodes, { fielded: true })).result.items;
  assert.deepEqual([a.priority, a.priorityFrom, b.priority, b.priorityFrom], [null, null, 2, "field"]);
  const [c] = (await found([node(3, { names: ["P1"] })], { fielded: false })).result.items;
  assert.deepEqual([c.priority, c.priorityFrom], [1, "label"]);
});

test("searchGitHub throws on a failed read", async () => {
  await assert.rejects(found([], { answer: () => ({ code: 1, stdout: "", stderr: "GraphQL: Something broke" }) }), /Something broke/);
});

test("every read the mod runs passes the read-only guard, the runs and the search included", async () => {
  await open({ found: [node(1)], runs: [raw(1)] });
  await fetchIssues("me/a", "/a", null);
  await fetchPulls("me/a", "/a", null);
  await fetchRuns("me/a", "/a", null);
  await searchGitHub("me/a", "/a", null, "x", { kind: "issue", state: "open" });
  app.found = [pull(2)];
  await searchGitHub("me/a", "/a", null, "x", { kind: "pr", state: "all" });
  assert.deepEqual(app.violations, []);
  const { readFileSync } = await import("node:fs");
  assert.doesNotMatch(readFileSync(new URL("data.js", import.meta.url), "utf8"), /mutation|"-F"|"--paginate"|"--input"/);
});

// ---- The conversation of an unfolded issue or pull request ----

const talked = async (number, talk, { kind = "issue", repo = "me/a" } = {}) => {
  await open({ talks: { [number]: talk } });
  app.calls.length = 0;
  return { result: await fetchConversation(repo, "/a", null, kind, number), calls: app.calls.map(a => [...a]) };
};

test("fetchConversation is one read-only query with the number written into it", async () => {
  const { calls } = await talked(42, conversation(), { repo: "git.example.com/me/a" });
  assert.equal(calls.length, 1);
  const [args] = calls;
  assert.deepEqual(args.slice(0, 4), ["api", "graphql", "--hostname", "git.example.com"]);
  assert.ok(args.find(a => a.startsWith("query=")).includes("issueOrPullRequest(number:42)"));
  assert.ok(args.includes("owner=me") && args.includes("name=a"));
  assert.equal(writes("gh", args), null);
  assert.deepEqual(app.violations, []);
});

test("fetchConversation refuses a number that isn't a positive whole one, and runs nothing", async () => {
  await open();
  app.calls.length = 0;
  for (const n of ["42; mutation", 0, -1, 1.5, "7"]) await assert.rejects(fetchConversation("me/a", "/a", null, "issue", n), /bad number/, String(n));
  assert.equal(app.calls.length, 0);
});

test("an issue's comments in date order, the hidden ones left out and counted", async () => {
  const { result } = await talked(3, conversation({ comments: [comment(5, { body: "late" }), comment(2, { hidden: true }), comment(1, { author: null, body: "first" })] }));
  assert.deepEqual(result.entries.map(e => [e.author, e.kind, e.verb, e.tone, e.body]), [[null, "comment", "commented", null, "first"], ["ana", "comment", "commented", null, "late"]]);
  assert.equal(result.entries[0].at, Date.parse("2026-02-01T10:00:00Z"));
  assert.deepEqual([result.hidden, result.earlier, result.threads, result.url], [1, 0, null, "https://x/1"]);
});

test("a pull request's comments and reviews on one line, with what came before and its code threads", async () => {
  const comments = Array.from({ length: 30 }, (_, k) => comment(k % 28 + 1));
  const reviews = [review(3, "CHANGES_REQUESTED", { body: "fix it", onCode: 4 }), review(4, "PENDING"), review(5, "APPROVED"), review(6, "COMMENTED"), review(7, "DISMISSED")];
  const { result } = await talked(9, conversation({ comments, commentsTotal: 40, reviews: reviews.slice(0, 2), reviewsTotal: 2, threads: 5 }), { kind: "pr" });
  assert.deepEqual([result.earlier, result.threads, result.hidden], [10, 5, 0]);
  const changes = result.entries.find(e => e.kind === "review");
  assert.deepEqual([changes.verb, changes.body, changes.onCode, changes.at], ["requested changes", "fix it", 4, Date.parse("2026-02-03T12:00:00Z")]);
  assert.equal(result.entries.filter(e => e.kind === "review").length, 1, "the pending review is left out");
  assert.deepEqual(timeline([], reviews.slice(2)).map(e => [e.verb, e.tone]), [["approved", "done"], ["reviewed", null], ["reviewed (dismissed)", null]]);
  assert.equal(changes.tone, "blocked");
});

test("a pending review is left out once, and a minimized review is counted as hidden", async () => {
  const { result } = await talked(9, conversation({ reviews: [review(3, "COMMENTED", { hidden: true }), review(4, "PENDING"), review(5, "APPROVED")], reviewsTotal: 3 }), { kind: "pr" });
  assert.deepEqual([result.entries.length, result.hidden], [1, 1]);
});

test("fetchConversation throws gh's error, and when GitHub answers no conversation", async () => {
  await open({ talkFails: "HTTP 502: Bad gateway" });
  await assert.rejects(fetchConversation("me/a", "/a", null, "issue", 1), /Bad gateway/);
  await open({ talks: { 1: null } });
  await assert.rejects(fetchConversation("me/a", "/a", null, "issue", 1), /GitHub returned no conversation/);
});

test("foldText cuts a long body at a line, and closes a code block it cuts open", () => {
  const nine = Array.from({ length: 9 }, (_, k) => `line ${k}`).join("\n");
  assert.deepEqual(foldText(nine), { short: nine.split("\n").slice(0, 8).join("\n"), long: true });
  assert.deepEqual(foldText("a\nb"), { short: "a\nb", long: false });
  const wide = foldText("x".repeat(801));
  assert.equal(wide.long, true);
  assert.ok(wide.short.length <= 800);
  assert.equal(foldText("x".repeat(800)).long, false);
  const code = foldText(["text", "```js", "1", "2", "3", "4", "5", "6", "7"].join("\n"));
  assert.equal(code.long, true);
  assert.equal((code.short.match(/^```/gm) ?? []).length, 2);
  assert.ok(code.short.endsWith("```"));
});

test("Copy for agent adds the conversation once read, without control characters, or says it isn't loaded", () => {
  const i = { number: 4, title: "t", url: "https://x/4", body: "b" };
  const talk = { entries: [
    { at: Date.parse("2026-02-01T10:00:00Z"), author: "ana", kind: "comment", verb: "commented", tone: null, body: "see \u001b[31mthis\u0007", url: "u1", onCode: 0 },
    { at: Date.parse("2026-02-02T10:00:00Z"), author: null, kind: "review", verb: "requested changes", tone: "blocked", body: "", url: "u2", onCode: 0 }], hidden: 1, earlier: 0, threads: 0, url: "https://x/4" };
  const text = forAgent("me/a", i, "pr", talk);
  assert.match(text, /@ana commented 2026-02-01/);
  assert.match(text, /@ghost requested changes 2026-02-02/);
  assert.match(text, /see \[31mthis/);
  assert.doesNotMatch(text, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  assert.match(forAgent("me/a", i, "issue", null), /\(conversation not loaded\)/);
  assert.doesNotMatch(forAgent("me/a", i, "issue"), /conversation/);
});
