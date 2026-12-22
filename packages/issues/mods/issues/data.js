// What GitHub knows about the open issues of the repository the focused pane is in, read
// with `gh` (its own login) in one GraphQL query per 100 issues, and the ways to group them.
// Nothing here writes to GitHub, and nothing touches the app but `exec`, so it runs under `node`.
//
// Any repository works without settings: GitHub's own issue types, "blocked by" relations and
// sub-issues come first, and labels are read by the spellings repositories commonly use
// (priorityOf, typeOf, areaOf, isBlockedLabel below).

import { exec } from "herdr";

const TIMEOUT = 30000;
const HOST = "github.com";
const PAGES = 5;
const PULL_PAGES = 4;

// As many of each as GitHub lets an issue have (10 assignees, 100 labels, 50 issues a relation), so
// that nothing goes missing unsaid: a blocker left out would make a blocked issue look ready.
// A related issue can be another repository's, so each says which one it is in.
// `states` is one of STATES below, never text from outside; `fields` asks for the organization's issue
// fields (the native Priority), which a host that predates them refuses (see fetchIssues).
const STATES = { open: "OPEN", closed: "CLOSED" };
const FIELDS = "issueFieldValues(first:20){nodes{__typename ... on IssueFieldSingleSelectValue{name field{... on IssueFieldSingleSelect{name}}}}}";

// The fields of an issue, shared by the list read and the search.
const issueNode = fields => `number title url body createdAt updatedAt state closedAt
milestone{number title dueOn}
issueType{name}
${fields ? FIELDS + "\n" : ""}comments{totalCount}
assignees(first:10){nodes{login}}
labels(first:100){nodes{name color}}
blockedBy(first:50){nodes{number state title url repository{nameWithOwner}}}
blocking(first:50){nodes{number state title url repository{nameWithOwner}}}
parent{number title state url repository{nameWithOwner}}
subIssuesSummary{total completed}`;

const query = (states, fields) => `query($owner:String!,$name:String!,$cursor:String){repository(owner:$owner,name:$name){
nameWithOwner
labels(first:100){nodes{name}}
milestones(first:50,states:OPEN,orderBy:{field:DUE_DATE,direction:ASC}){nodes{number title dueOn}}
issues(first:100,after:$cursor,states:${states},orderBy:{field:UPDATED_AT,direction:DESC}){
totalCount pageInfo{hasNextPage endCursor}
nodes{${issueNode(fields)}
}}}}`;

// The arguments of one `gh api graphql` read. `-f`, never `-F`, which sends a repository called `2048` as a
// number and is refused. The host is always named: without it `gh api` asks its default one, whatever
// the checkout's is.
const graphqlArgs = (host, q, owner, name, cursor) => {
  const args = ["api", "graphql", "--hostname", host, "-f", `query=${q}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
  if (cursor) args.push("-f", `cursor=${cursor}`);
  return args;
};

// The GitHub repository of a git root: `owner/name`, with the host before it when that isn't github.com
// (`git.example.com/owner/name`, as `gh` writes it), or null (with gh's error) when it is not on GitHub.
export async function repoOf(root, on) {
  const view = await exec("gh", ["repo", "view", "--json", "url", "-q", ".url"], { cwd: root, on, timeout: TIMEOUT });
  const [, host, repo] = /^https?:\/\/([^/]+)\/([^/]+\/[^/]+?)\/?$/.exec(view.stdout.trim()) ?? [];
  return { repo: view.code === 0 && repo ? (host === HOST ? repo : `${host}/${repo}`) : null, error: view.code === 0 ? null : (view.stderr || view.stdout).trim() };
}

// Does gh's error say that its login can't see the repository (any more), or that it has none? Not when
// GitHub is out of reach or the rate limit is used up: that passes, and says nothing about access.
export function isDenied(error) {
  return !/rate limit/i.test(error) && /could not resolve to a repository|bad credentials|http 40[13]\b|gh auth login|saml enforcement|not accessible by/i.test(error);
}

// A repository that uses the Priority field (`forced`, or any issue has a value) takes its priority from
// it alone: an issue with no value has none. Returns whether it does.
function onlyField(list, forced = false) {
  const fielded = forced || list.some(i => i.priorityFrom === "field");
  if (fielded) for (const i of list) if (i.priorityFrom !== "field") Object.assign(i, { priority: null, priorityFrom: null });
  return fielded;
}

// The issues of one state (the last changed; open ones at most 500, closed ones one page of 100), how
// many there are in all (`total`) and how many of them are open (`openTotal`), whether the repository has priority labels (`ranked`): among its first
// 100, also the ones no open issue carries, or on an open issue, the open milestones (`milestones`) and
// whether the repository uses a native Priority field (`fielded`). `state` is open, closed, or all
// (the open ones, then the closed page). `go()` is asked before each page after the first: once it
// says no, nothing more is run and the answer is null.
export async function fetchIssues(repo, root, on, go = () => true, { state = "open" } = {}) {
  const [name, owner, host = HOST] = repo.split("/").reverse();
  const all = [];
  let ranked = false, total = 0, openTotal = 0, milestones = [], fields = true, first = true;
  for (const states of state === "all" ? ["open", "closed"] : [state]) {
    let cursor = null, count = 0;
    for (let page = 0; page < (states === "open" ? PAGES : 1); page++) {
      if (!first && !go()) return null;
      first = false;
      const run = () => exec("gh", graphqlArgs(host, query(STATES[states], fields), owner, name, cursor), { cwd: root, on, timeout: TIMEOUT });
      let r = await run();
      // A host that predates issue fields (an old GitHub Enterprise Server) refuses the block with a
      // schema error: read the same page without it, and go on without it, rather than lose the list.
      if (r.code !== 0 && fields && /issueFieldValues/.test(r.stderr + r.stdout)) { fields = false; r = await run(); }
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`);
      const { issues, labels, nameWithOwner, milestones: ms } = JSON.parse(r.stdout)?.data?.repository ?? {};
      if (!issues) throw new Error("GitHub returned no issues");
      all.push(...issues.nodes.map(n => normalize(n, nameWithOwner)));
      count = issues.totalCount;
      ranked ||= Boolean(labels?.nodes.some(l => isPriority(l.name)));
      if (!milestones.length && ms?.nodes.length) milestones = ms.nodes.map(m => ({ number: m.number, title: m.title, due: dueOf(m.dueOn) }));
      if (!issues.pageInfo.hasNextPage) break;
      cursor = issues.pageInfo.endCursor;
    }
    total += count;
    if (states === "open") openTotal = count;
  }
  // A repository that uses the field takes its priority from it alone: an issue with no value has none,
  // whatever its labels say, so the two sources never mix within one list.
  const fielded = onlyField(all);
  return { issues: all, total, openTotal, ranked: ranked || all.some(i => i.priority !== null), milestones, fielded };
}

// The latest runs of GitHub Actions workflows (one page of 100, newest first) and how many the repository
// has in all (`total`). One plain REST read, trimmed here to the eight fields the board uses. A repository
// with Actions off, or whose login can't see them, answers 404: that is no runs, not an error.
export async function fetchRuns(repo, root, on) {
  const [name, owner, host = HOST] = repo.split("/").reverse();
  const r = await exec("gh", ["api", "--hostname", host, `repos/${owner}/${name}/actions/runs?per_page=100`], { cwd: root, on, timeout: TIMEOUT });
  const text = (r.stderr || r.stdout).trim();
  if (r.code !== 0) {
    if (/HTTP 404/.test(text)) return { runs: [], total: 0 };
    throw new Error(text || `gh exited ${r.code}`);
  }
  const { workflow_runs, total_count } = JSON.parse(r.stdout) ?? {};
  if (!Array.isArray(workflow_runs)) throw new Error("GitHub returned no workflow runs");
  const runs = workflow_runs.map(w => ({ id: w.id, workflow: w.name ?? "", branch: w.head_branch ?? "", event: w.event ?? "", status: w.status, conclusion: w.conclusion ?? null, url: w.html_url, at: Date.parse(w.created_at) }));
  return { runs, total: total_count ?? runs.length };
}

const FAILED_RUNS = ["failure", "timed_out", "startup_failure"];

// Where a run goes on the board. A run for a pull request comes first, whatever it says: its branch is
// `refs/pull/N/head` or its event is a pull request's (a merge queue or dynamic run has the branch only).
export function runGroup(run) {
  if (run.branch.startsWith("refs/pull/") || run.event === "pull_request" || run.event === "pull_request_target") return "pulls";
  if (run.status !== "completed") return "running";
  return FAILED_RUNS.includes(run.conclusion) ? "failing" : run.conclusion === "success" ? "passed" : "other";
}

// One mark for a run: ✓ passed, ✗ failed, ● running, – anything else. A pull request's run takes its conclusion's.
export function runsLabel(run) {
  const group = runGroup(run) === "pulls" ? runGroup({ ...run, branch: "", event: "" }) : runGroup(run);
  return { passed: "✓", failing: "✗", running: "●", other: "–" }[group];
}

const RUN_GROUPS = ["failing", "running", "passed", "other", "pulls"];

// The board: the last run of each workflow on each branch, a pull request's runs apart from the branch's own (`last`, with the earlier ones in `history`,
// newest first), in the group `last` falls in. Groups in order, empty ones left out, each newest first.
export function runBoard(runs) {
  const by = new Map();
  for (const r of [...runs].sort((a, b) => b.at - a.at)) {
    const key = `${r.workflow}\n${r.branch}${runGroup(r) === "pulls" ? "\npull" : ""}`;
    if (!by.has(key)) by.set(key, { key, last: r, history: [] });
    else by.get(key).history.push(r);
  }
  const rows = [...by.values()];
  return RUN_GROUPS.map(id => ({ id, rows: rows.filter(r => runGroup(r.last) === id) })).filter(g => g.rows.length);
}

// The board rows that match every word typed, in the workflow, the branch or the event.
export function searchRuns(rows, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(r => words.every(w => [r.last.workflow, r.last.branch, r.last.event].some(x => x.toLowerCase().includes(w))));
}

const dueOf = date => date ? Date.parse(date) : null;

// ---- What labels say, by common conventions ----

// Words that name a priority level, after a `priority` prefix or before a `priority` suffix.
// Kubernetes' names (`priority/critical-urgent`...) are among them.
const PRIORITY_WORDS = [
  ["critical", "urgent", "blocker", "highest", "showstopper", "critical-urgent"],
  ["high", "important", "major", "important-soon"],
  ["medium", "normal", "moderate", "mid", "important-longterm"],
  ["low", "lowest", "minor", "trivial", "backlog", "someday", "awaiting-more-evidence"],
];

function priorityWord(word) {
  const w = word.trim().replace(/\s+/g, "-");
  const n = /^p?([0-9])$/.exec(w);
  if (n) return Math.min(3, Number(n[1]));
  const k = PRIORITY_WORDS.findIndex(words => words.includes(w));
  return k < 0 ? null : k;
}

// The priority a label names, 0 (most urgent) to 3, or null: `priority:P1`, `P1`, `P1: High`,
// `priority-2`, `priority: high`, `priority/critical-urgent`, `high priority`, `prio:low`...
// Levels past 3 (`P4`) count as 3.
export function priorityOf(name) {
  const s = name.trim().toLowerCase();
  const bare = /^p([0-9])(?![a-z0-9])/.exec(s);
  if (bare) return Math.min(3, Number(bare[1]));
  const before = /^(?:priority|prio|pri)\s*[:/\-_ ]\s*(.+)$/.exec(s);
  if (before) return priorityWord(before[1]);
  const after = /^(.+?)[\s\-_]+priority$/.exec(s);
  if (after) return priorityWord(after[1]);
  return null;
}

// A type label's name without its prefix (`type:bug`, `kind/feature`, or one of the common
// bare type names), or null.
export const TYPE_ORDER = ["bug", "security", "performance", "feature", "enhancement", "task", "refactor", "tech-debt", "chore", "documentation", "question"];

export function typeOf(name) {
  const m = /^(?:type|kind)\s*[:/]\s*(.+)$/i.exec(name.trim());
  if (m) return m[1].trim();
  return TYPE_ORDER.includes(name.trim().toLowerCase()) ? name.trim() : null;
}

// An area label's name without its prefix (`area:ui`, `area/ui`, `component:api`, `scope:docs`), or null.
export function areaOf(name) {
  const m = /^(?:area|component|scope)\s*[:/]\s*(.+)$/i.exec(name.trim());
  return m ? m[1].trim() : null;
}

// Does a label say that an issue can't go on: `blocked`, `blocked: upstream`, `blocked by design`,
// `status: blocked`, `S-blocked`? Not `unblocked`, `blocker` or `blocked users`, which say something else.
export function isBlockedLabel(name) {
  const s = name.trim().toLowerCase().replace(/^(?:status|state|s)\s*[:/\-]\s*/, "");
  return /^blocked(?:$|\s*[:/(]|[\s\-_]+(?:by|on|upstream|external|externally)(?![a-z0-9]))/.test(s);
}

// What an issue's labels (and GitHub issue type, which wins over type labels) say.
export function classify(names, issueType = null) {
  const levels = names.map(priorityOf).filter(p => p !== null);
  return {
    priority: levels.length ? Math.min(...levels) : null,
    areas: [...new Set(names.map(areaOf).filter(Boolean))],
    types: issueType ? [issueType] : [...new Set(names.map(typeOf).filter(Boolean))],
  };
}

// The level a Priority field value names (`High`, `P2`, `Urgent`, `P1: High`), 0 to 3, or null when it
// is a word no level goes by.
export const priorityFromField = name => name ? priorityWord(name.toLowerCase()) ?? priorityOf(name) : null;

export const isPriority = name => priorityOf(name) !== null;

// `own` is the repository the issues are in, as GitHub names it now (it may have been renamed).
function normalize(n, own) {
  const open = list => list.nodes.filter(d => d.state === "OPEN").map(d => related(d, own));
  const labels = n.labels.nodes.map(l => ({ name: l.name, color: `#${l.color}` }));
  const names = labels.map(l => l.name);
  const issueType = n.issueType?.name ?? null;
  const set = n.issueFieldValues?.nodes.find(v => v.name && v.field?.name?.toLowerCase() === "priority");
  const classified = classify(names, issueType);
  const fromField = set ? { priority: priorityFromField(set.name), priorityFrom: "field", priorityName: set.name }
    : { priorityFrom: classified.priority === null ? null : "label", priorityName: null };
  return {
    number: n.number,
    title: n.title,
    url: n.url,
    body: (n.body ?? "").trim(),
    created: Date.parse(n.createdAt),
    updated: Date.parse(n.updatedAt),
    comments: n.comments.totalCount,
    assignees: n.assignees.nodes.map(a => a.login),
    labels,
    names,
    issueType,
    ...classified,
    ...fromField,
    state: n.state === "CLOSED" ? "closed" : "open",
    closed: n.closedAt ? Date.parse(n.closedAt) : null,
    milestone: n.milestone ? { number: n.milestone.number, title: n.milestone.title, due: dueOf(n.milestone.dueOn) } : null,
    blockedBy: open(n.blockedBy),
    blockedByDone: n.blockedBy.nodes.filter(d => d.state !== "OPEN").length,
    blocking: open(n.blocking),
    parent: n.parent && related(n.parent, own),
    sub: n.subIssuesSummary?.total ? n.subIssuesSummary : null,
  };
}

// An issue another one names: { number, title, url, elsewhere }, `elsewhere` its repository when that is
// not this one, where the number would be some other issue's.
function related({ number, title, url, repository }, own) {
  return { number, title, url, elsewhere: repository.nameWithOwner === own ? null : repository.nameWithOwner };
}

// Release work and things that are broken go first, then what holds up the most other work.
function weight(i) {
  return (i.priority ?? 4) * 100
    - (i.names.includes("release") ? 20 : 0)
    - (i.types.some(x => x.toLowerCase() === "bug") ? 10 : 0)
    - Math.min(9, i.blocking.length * 3);
}

export function sorted(list) {
  return [...list].sort((a, b) => weight(a) - weight(b) || b.updated - a.updated);
}

// The issues that match every word typed: in the title, a label, the issue type or an assignee, or
// at the start of the number. `#12` is that issue, or while there is none the numbers that start
// so; `@name` looks at assignees only.
export function search(issues, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return issues;
  const exact = new Set(words.filter(w => issues.some(i => w === `#${i.number}`)));
  return issues.filter(i => {
    const number = String(i.number), people = i.assignees.map(a => a.toLowerCase());
    const texts = [i.title, ...i.names, i.issueType ?? "", i.milestone?.title ?? ""].map(x => x.toLowerCase()).concat(people);
    return words.every(w => /^#\d+$/.test(w) ? (exact.has(w) ? w === `#${number}` : number.startsWith(w.slice(1)))
      : /^@./.test(w) ? people.some(a => a.includes(w.slice(1)))
      : number.startsWith(w) || texts.some(x => x.includes(w)));
  });
}

export const VIEWS = [
  { id: "priority", label: "Priority" },
  { id: "flow", label: "Flow" },
  { id: "area", label: "Area" },
  { id: "type", label: "Type" },
  { id: "milestone", label: "Milestone" },
  { id: "assignee", label: "Assignee" },
];

// The group of what has no priority, area or type. Labels make lowercase ids, so none can make this one.
export const NONE = "NONE";

// Groups for a view: [{ id, title, hint?, issues }], empty groups left out.
export function grouped(view, issues) {
  const by = (keys, pick, title, rest) => {
    const groups = keys.map(k => ({ id: k, title: title(k), issues: [] }));
    const other = { id: NONE, title: rest, issues: [] };
    for (const i of issues) {
      const ks = pick(i);
      if (!ks.length) other.issues.push(i);
      for (const k of ks) {
        let g = groups.find(x => x.id === k);
        if (!g) groups.push(g = { id: k, title: title(k), issues: [] });
        g.issues.push(i);
      }
    }
    return [...groups, other].filter(g => g.issues.length).map(g => ({ ...g, issues: sorted(g.issues) }));
  };
  if (view === "priority") {
    return by(["P0", "P1", "P2", "P3"], i => i.priority === null ? [] : [`P${i.priority}`],
      k => ({ P0: "P0 · Urgent", P1: "P1 · High", P2: "P2 · Medium", P3: "P3 · Low" })[k], "No priority");
  }
  if (view === "milestone") {
    const found = new Map();
    for (const i of issues) if (i.milestone) found.set(`m${i.milestone.number}`, i.milestone);
    // Those with a due date first, the soonest first, then the others by title.
    const keys = [...found.keys()].sort((a, b) => {
      const x = found.get(a), y = found.get(b);
      return (x.due === null) - (y.due === null) || (x.due ?? 0) - (y.due ?? 0) || x.title.localeCompare(y.title);
    });
    return by(keys, i => i.milestone ? [`m${i.milestone.number}`] : [], k => found.get(k).title, "No milestone");
  }
  if (view === "assignee") {
    const titles = new Map();
    for (const i of issues) for (const x of i.assignees) if (!titles.has(x.toLowerCase())) titles.set(x.toLowerCase(), x);
    return by([...titles.keys()].sort((a, b) => a.localeCompare(b)), i => [...new Set(i.assignees.map(x => x.toLowerCase()))], k => titles.get(k), "Unassigned");
  }
  if (view === "area" || view === "type") {
    // Grouped case-blind (an issue type "Bug" and a label "bug" are one group), titled as first seen.
    const field = view === "area" ? "areas" : "types";
    const titles = new Map();
    for (const i of issues) for (const x of i[field]) if (!titles.has(x.toLowerCase())) titles.set(x.toLowerCase(), x);
    const rank = k => view === "type" && TYPE_ORDER.includes(k) ? TYPE_ORDER.indexOf(k) : TYPE_ORDER.length;
    const keys = [...titles.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    return by(keys, i => [...new Set(i[field].map(x => x.toLowerCase()))], k => titles.get(k), view === "area" ? "No area" : "No type");
  }
  // flow, from GitHub's own relations: what can start now, what waits on its open sub-issues,
  // and what waits on the issues blocking it; then what only a label says is blocked.
  const blocked = issues.filter(i => i.blockedBy.length);
  const marked = issues.filter(i => !i.blockedBy.length && isBlocked(i));
  const split = issues.filter(i => !isBlocked(i) && hasOpenSubIssues(i));
  const ready = issues.filter(i => !isBlocked(i) && !hasOpenSubIssues(i));
  return [
    { id: "ready", title: "Ready to start", issues: sorted(ready) },
    { id: "sub", title: "Waiting on sub-issues", issues: sorted(split) },
    { id: "blocked", title: "Waiting on other issues", issues: sorted(blocked) },
    { id: "marked", title: "Marked as blocked", issues: sorted(marked) },
  ].filter(g => g.issues.length);
}

// The issues of one milestone: `sel` is null for all of them, NONE for those with none, or a milestone number.
export const filterMilestone = (issues, sel) => sel === null ? issues
  : issues.filter(i => sel === NONE ? !i.milestone : i.milestone?.number === sel);

// By an open issue, or by a label.
export const isBlocked = i => i.blockedBy.length > 0 || i.names.some(isBlockedLabel);

const hasOpenSubIssues = i => Boolean(i.sub && i.sub.completed < i.sub.total);

// An issue as text for an agent's prompt. Anyone can write an issue on a public repository, and this
// is pasted into a terminal: control characters go, since an escape sequence could end the paste
// early and have the rest taken as typed.
// `talk` is its conversation as read (fetchConversation), or null when it isn't read for the issue as it is now.
export function forAgent(repo, i, kind = "issue", talk = undefined) {
  const clean = s => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
  const parts = [`GitHub ${kind === "pr" ? "pull request" : "issue"} ${repo}#${i.number}: ${clean(i.title)}\n${i.url}`, clean(i.body).trim() || "(No description.)"];
  if (talk === null) parts.push("(conversation not loaded)");
  else if (talk) {
    if (talk.earlier) parts.push(`(${talk.earlier} earlier comment${talk.earlier === 1 ? "" : "s"} not included)`);
    for (const e of talk.entries) {
      const said = `@${e.author ?? "ghost"} ${verbOf(e)} ${new Date(e.at).toISOString().slice(0, 10)}:`;
      parts.push(e.body.trim() ? `${said}\n${clean(e.body).trim()}` : said);
    }
  }
  return parts.join("\n\n");
}

// ---- The conversation of one issue or pull request ----

const TALK_LAST = 30;
const TALK_COMMENTS = `comments(last:${TALK_LAST}){totalCount nodes{author{login} body createdAt url isMinimized}}`;
// The number is written into the query, checked first: `-f number=` sends it as a string, which an Int argument refuses.
const talkQuery = number => `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){issueOrPullRequest(number:${number}){
  __typename ... on Issue{url ${TALK_COMMENTS}}
  ... on PullRequest{url ${TALK_COMMENTS} reviews(last:${TALK_LAST}){totalCount nodes{author{login} body state submittedAt createdAt url isMinimized comments{totalCount}}} reviewThreads(first:1){totalCount}}}}}`;

const VERDICTS = { APPROVED: "approved", CHANGES_REQUESTED: "changes", COMMENTED: "commented", DISMISSED: "dismissed" };

// What an entry's header says its author did.
export const verbOf = e => e.kind === "comment" ? "commented"
  : { approved: "approved", changes: "requested changes", commented: "reviewed", dismissed: "reviewed (dismissed)" }[e.verdict] ?? "reviewed";

// Comments and reviews as one line, oldest first. Hidden ones (minimized) and a review not sent yet go.
export function timeline(comments, reviews) {
  const said = comments.filter(n => !n.isMinimized).map(n => ({ at: Date.parse(n.createdAt), author: n.author?.login ?? null, kind: "comment", verdict: null, body: n.body ?? "", url: n.url, onCode: 0 }));
  const judged = reviews.filter(n => !n.isMinimized && n.state !== "PENDING").map(n => ({ at: Date.parse(n.submittedAt ?? n.createdAt), author: n.author?.login ?? null, kind: "review",
    verdict: VERDICTS[n.state] ?? null, body: n.body ?? "", url: n.url, onCode: n.comments?.totalCount ?? 0 }));
  return [...said, ...judged].sort((a, b) => a.at - b.at);
}

// The last 30 comments (and a pull request's last 30 reviews) of one issue or pull request, in one query.
// `hidden`: minimized among those read; `earlier`: the ones before them, not read; `threads`: a pull
// request's code review threads (null for an issue).
export async function fetchConversation(repo, root, on, kind, number) {
  if (!Number.isInteger(number) || number <= 0) throw new Error("bad number");
  const [name, owner, host = HOST] = repo.split("/").reverse();
  const r = await exec("gh", graphqlArgs(host, talkQuery(number), owner, name), { cwd: root, on, timeout: TIMEOUT });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`);
  const n = JSON.parse(r.stdout)?.data?.repository?.issueOrPullRequest;
  if (!n) throw new Error("GitHub returned no conversation");
  const comments = n.comments?.nodes ?? [], reviews = (n.reviews?.nodes ?? []).filter(v => v.state !== "PENDING");
  const before = (c, read) => Math.max(0, (c?.totalCount ?? 0) - read);
  return { entries: timeline(comments, reviews), hidden: [...comments, ...reviews].filter(v => v.isMinimized).length,
    earlier: before(n.comments, comments.length) + before(n.reviews, n.reviews?.nodes?.length ?? 0),
    threads: n.reviewThreads ? n.reviewThreads.totalCount ?? 0 : null, url: n.url };
}

// A long body (over 8 lines or 800 characters) as its first part, cut at a line, with a code block it
// cuts open closed again.
export function foldText(body) {
  const LINES = 8, CHARS = 800;
  const lines = body.split("\n");
  if (lines.length <= LINES && body.length <= CHARS) return { short: body, long: false };
  let short = lines.slice(0, LINES).join("\n");
  if (short.length > CHARS) { const cut = short.lastIndexOf("\n", CHARS); short = short.slice(0, cut > 0 ? cut : CHARS); }
  if ((short.match(/^\s*```/gm) ?? []).length % 2) short += "\n```";
  return { short, long: true };
}

// ---- Pull requests and their checks ----

const CHECKS = "commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){totalCount checkRunCountsByState{state count} statusContextCountsByState{state count} nodes{__typename ... on CheckRun{name status conclusion detailsUrl} ... on StatusContext{context state targetUrl}}}}}}}";

// The fields of a pull request, shared by the list read and the search.
const PULL_NODE = `number title url body isDraft reviewDecision headRefName updatedAt
author{login}
milestone{number title dueOn}
labels(first:100){nodes{name color}}
assignees(first:10){nodes{login}}
closingIssuesReferences(first:50){nodes{number title url repository{nameWithOwner}}}
${CHECKS}`;

const pullQuery = `query($owner:String!,$name:String!,$cursor:String){repository(owner:$owner,name:$name){
nameWithOwner
pullRequests(first:50,after:$cursor,states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){
totalCount pageInfo{hasNextPage endCursor}
nodes{${PULL_NODE}
}}}}`;

// One search of the repository's issues or pull requests with GitHub's own syntax. The text goes only in
// the `search` variable, never into the query; the query is fixed, one of a few (by kind and fields).
const searchQuery = (kind, fields) => `query($search:String!){search(type:ISSUE, query:$search, first:50){
issueCount
nodes{... on ${kind === "pr" ? `PullRequest{${PULL_NODE}` : `Issue{${issueNode(fields)}`}}}
}}`;

// `text` with the state the selector says added (`is:open` or `is:closed`), unless it already names one
// (`is:open`, `is:closed`, `is:merged`, `is:unmerged`, `state:`, `merged:`, `closed:` or `reason:`, also
// negated, in any case); All adds nothing.
export function withState(text, state) {
  if (state === "all" || /(^|\s)-?(is:(open|closed|merged|unmerged)|state:|merged:|closed:|reason:)/i.test(text)) return text;
  return `${text} is:${state}`;
}

// What GitHub finds for `text` among the issues (`kind` issue) or pull requests (`kind` pr) of the
// repository, the first 50, normalized as fetchIssues and fetchPulls do, and how many it found in all
// (`total`). `fielded` says the repository takes its priority from the Priority field alone.
export async function searchGitHub(repo, root, on, text, { kind, state, fielded = false }) {
  const [name, owner, host = HOST] = repo.split("/").reverse();
  const typed = text.replace(/(^|\s)-?(repo|org|user):\S*/gi, "$1").replace(/\s+/g, " ").trim();
  const search = `repo:${owner}/${name} is:${kind} ${withState(typed, state)}`;
  const run = fields => exec("gh", ["api", "graphql", "--hostname", host, "-f", `query=${searchQuery(kind, fields)}`, "-f", `search=${search}`], { cwd: root, on, timeout: TIMEOUT });
  let r = await run(true);
  if (r.code !== 0 && kind !== "pr" && /issueFieldValues/.test(r.stderr + r.stdout)) r = await run(false);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`);
  const found = JSON.parse(r.stdout)?.data?.search;
  if (!found) throw new Error("GitHub returned no search results");
  const nodes = found.nodes.filter(n => n?.number);
  const own = `${owner}/${name}`;
  const items = nodes.map(n => kind === "pr" ? normalizePull(n, own) : normalize(n, own));
  if (kind !== "pr") onlyField(items, fielded);
  return { items, total: found.issueCount };
}

// The open pull requests (the last changed, at most four pages of 50) and how many are open in all
// (`total`). `go()` is asked before each page after the first: once it says no, nothing more is run and
// the answer is null.
export async function fetchPulls(repo, root, on, go = () => true) {
  const [name, owner, host = HOST] = repo.split("/").reverse();
  const all = [], seen = new Set();
  let total = 0, cursor = null;
  for (let page = 0; page < PULL_PAGES; page++) {
    if (page && !go()) return null;
    const r = await exec("gh", graphqlArgs(host, pullQuery, owner, name, cursor), { cwd: root, on, timeout: TIMEOUT });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`);
    const { pullRequests, nameWithOwner } = JSON.parse(r.stdout)?.data?.repository ?? {};
    if (!pullRequests) throw new Error("GitHub returned no pull requests");
    // A pull request that changes while the pages are read can show up on two of them, or be missed: each is listed once, and the count stays GitHub's.
    for (const n of pullRequests.nodes) if (!seen.has(n.number)) { seen.add(n.number); all.push(normalizePull(n, nameWithOwner)); }
    total = pullRequests.totalCount;
    if (!pullRequests.pageInfo.hasNextPage) break;
    cursor = pullRequests.pageInfo.endCursor;
  }
  return { pulls: all, total };
}

const REVIEWS = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "required" };

function normalizePull(n, own) {
  const labels = n.labels.nodes.map(l => ({ name: l.name, color: `#${l.color}` }));
  return {
    number: n.number,
    title: n.title,
    url: n.url,
    body: (n.body ?? "").trim(),
    draft: Boolean(n.isDraft),
    review: REVIEWS[n.reviewDecision] ?? null,
    author: n.author?.login ?? null,
    branch: n.headRefName,
    updated: Date.parse(n.updatedAt),
    milestone: n.milestone ? { number: n.milestone.number, title: n.milestone.title, due: dueOf(n.milestone.dueOn) } : null,
    labels,
    names: labels.map(l => l.name),
    assignees: n.assignees.nodes.map(a => a.login),
    closes: n.closingIssuesReferences.nodes.map(d => related(d, own)),
    checks: checksOf(n.commits?.nodes[0]?.commit?.statusCheckRollup ?? null),
  };
}

// What counts as a check that failed, is still going, or passed. Skipped, neutral and stale ones, and
// completed ones with no conclusion, are none of them and stay out of the total.
const FAILED = ["FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED", "ERROR"];
const RUNNING = ["IN_PROGRESS", "QUEUED", "PENDING", "WAITING", "REQUESTED", "EXPECTED"];
const resultOf = state => FAILED.includes(state) ? "failed" : RUNNING.includes(state) ? "running" : state === "SUCCESS" ? "passed" : "skipped";

// The checks of a commit, from GitHub's counts by state (`rollup` is its statusCheckRollup, or null when
// it has no checks): how many passed, failed or are running, the total of those, and what the first 100
// listed (failed first, then running, then the rest).
export function checksOf(rollup) {
  const counts = { passed: 0, failed: 0, running: 0 };
  let skipped = 0;
  const c = rollup?.contexts;
  for (const { state, count } of [...c?.checkRunCountsByState ?? [], ...c?.statusContextCountsByState ?? []]) {
    const result = resultOf(state);
    if (result === "skipped") skipped += count; else counts[result] += count;
  }
  const runs = (c?.nodes ?? []).map(x => x.__typename === "StatusContext"
    ? { name: x.context, result: resultOf(x.state), url: x.targetUrl ?? null }
    : { name: x.name, result: x.status === "COMPLETED" ? resultOf(x.conclusion) : "running", url: x.detailsUrl ?? null });
  const rank = { failed: 0, running: 1 };
  runs.sort((a, b) => (rank[a.result] ?? 2) - (rank[b.result] ?? 2));
  const total = counts.passed + counts.failed + counts.running;
  const state = counts.failed ? "failed" : counts.running ? "running" : counts.passed ? "passed" : skipped ? "skipped" : "none";
  return { state, ...counts, skipped, total, runs };
}

export function checksLabel({ state, passed, failed, running, skipped, total }) {
  return state === "skipped" ? `– ${skipped} skipped` : state === "failed" ? `✗ ${failed}/${total}` : state === "running" ? `● ${running}/${total}` : state === "passed" ? `✓ ${passed}/${total}` : "no CI";
}

// The pull requests that match every word typed, as `search()` does for issues: in the title, a label or
// the branch, or at the start of the number; `#12` is that pull request, `@name` its author.
export function searchPulls(pulls, text) {
  const as = pulls.map(p => ({ number: p.number, title: p.title, names: [...p.names, p.branch], assignees: p.author ? [p.author] : [], issueType: null, milestone: null, pull: p }));
  return search(as, text).map(x => x.pull);
}

// What asks for attention first: failing checks, running ones, changes requested, then what is ready,
// and the drafts, whatever their checks say. Empty groups are left out; each is the last changed first.
export function pullGroups(pulls) {
  const groups = [["failing", "Failing checks"], ["running", "Checks running"], ["changes", "Changes requested"], ["ready", "Ready"], ["drafts", "Drafts"]]
    .map(([id, title]) => ({ id, title, issues: [] }));
  const at = id => groups.find(g => g.id === id).issues;
  for (const p of [...pulls].sort((a, b) => b.updated - a.updated)) {
    at(p.draft ? "drafts" : p.checks.state === "failed" ? "failing" : p.checks.state === "running" ? "running" : p.review === "changes" ? "changes" : "ready").push(p);
  }
  return groups.filter(g => g.issues.length);
}

export function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return `${Math.floor(s / (86400 * 30))}mo ago`;
}
