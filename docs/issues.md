# Issues

The GitHub issues of the project you are in (open, closed or all), in the right panel: what is ready to start, what waits on what, and what each one says. Copy one for an agent without opening a browser. The panel reads with [`gh`](https://cli.github.com), which must be installed and signed in (`gh auth login`). It writes nothing to GitHub.

![The Issues panel grouped by what is ready to start and what waits, beside an agent at work](images/issues.webp)

*The Flow view. The issues and names in the pictures are made up.*

- **Open it** with **Issues** (the dot in a circle), after Git on the Power Tools tab bar. The same button closes it. No button? Check that **Issues** is on in [Power Tools Settings → Features](powertools-settings.md).
- **The project.** The panel follows the active tab's terminal to its repository, on this computer or another machine. With the editor or a diff focused, it keeps the repository of the tab's terminal. A repository on another GitHub host is read from that host, which `gh` must be signed in to, and shows as `host/owner/name`.
- **Group by:**

  | View | Groups |
  |---|---|
  | Priority | P0 to P3, from labels such as `priority:P1`, `P1`, `priority: high`, `high priority` or Kubernetes' `priority/critical-urgent` |
  | Flow | Ready to start, Waiting on sub-issues, Waiting on other issues ("blocked by" on GitHub) and Marked as blocked (a label such as `blocked`, `blocked: upstream` or `status: blocked`) |
  | Area | `area:*`, `component:*` and `scope:*` labels, also with a `/`. Listed only when an open issue has one |
  | Type | GitHub's issue type, else `type:*` and `kind/*` labels and common ones such as `bug`, `feature` and `documentation` |
  | Milestone | One group per milestone, the soonest due date first, then those with none by title. Listed only when an issue has a milestone |
  | Assignee | One group per person. An issue with two assignees is in both. Unassigned is last |

  The choice is remembered per repository. Until you make one, a repository without priority labels starts on Type, any other on Priority.
- **Open, Closed, All.** Three buttons under the header. Closed shows the last 100 closed issues, and All the open ones and those. The choice is remembered. Closed issues are dimmed and say when they were closed.
- **Milestone filter.** When the repository has milestones, a **Milestone** button narrows the list to one milestone, to the issues with none, or all. It also reads open milestones that no issue is in yet.
- **Priority.** A repository that uses GitHub's own Priority field has its priority read from it (Urgent is P0, High P1, Medium P2, Low P3), and hovering the badge names the value. An issue with no value then has no priority, whatever its labels say. A repository without the field, or a GitHub host that has none, uses labels as above.
- **Labels** show as chips in the label's own colour.
- **In a window.** **Pop Out: Issues** in the command palette (Cmd+Alt+I on macOS, Alt+Shift+I on Windows and Linux) opens the issues of the focused terminal's project in a movable window, and the same command closes it. See [Pop Out](pop-out.md).
- **PRs.** The **PRs** tab, next to **Issues** under the header, lists the project's open pull requests, the last changed first within each group. It reads only while it is the tab on screen, and the choice is remembered.

  | Group | Holds |
  |---|---|
  | Failing checks | Some check on the last commit failed |
  | Checks running | None failed, some are still going |
  | Changes requested | Checks are fine and a reviewer asked for changes |
  | Ready | Checks passed, were all skipped or there are none, and it is not a draft |
  | Drafts | Drafts, whatever their checks say |

  Each card shows its checks as a chip: `✓ 12/12` all passed, `✗ 1/14` one of fourteen failed, `● 3/14` three of fourteen still running, `– 4 skipped` when every check was skipped, and `no CI` when the last commit has no checks (that is not an error). Skipped and neutral checks are not counted in the totals. Hover the chip for the counts. It also shows Draft, Approved or Changes requested, the labels and the issues it closes (`closes #12`: click to go to it in the Issues tab when it is in that list, else it opens on GitHub). Click a card to unfold its description and the list of its checks, failed first, each opening on GitHub. **Copy for agent** and **Open on GitHub** work as for an issue. Search works here too, on the title, labels, branch, number and `@author`, and the text you typed stays when you switch tab. Group by and the Milestone filter are for issues only. It only reads: it cannot re-run a check or merge.
- **CI.** The **CI** tab, after **PRs**, shows the latest GitHub Actions runs of the project (up to 100, newest first; with more, the line above says "last 100 of 230 runs"). Each workflow on each branch is one row, with its last run, in a group: Failing, Running, Passed, Other, and Pull requests (runs for a pull request, folded to start; a pull request's runs are a row of their own, apart from the branch's). Click a row to unfold it: **Open on GitHub** shows its last run, and the earlier runs below it each open on their own. Search works here on the workflow, branch and event. A project without Actions shows "No workflow runs". It reads only while the tab is on screen. It cannot re-run anything.
- **Search on GitHub.** The search below only looks at what was read. With text in the field, the last row of the Issues and PRs lists is **Search GitHub for "…"**: click it, or press Ctrl+Enter (Cmd+Enter on macOS) in the field, and GitHub looks for it among every issue (in the state chosen) or pull request of the project, the first 50. Pull requests are searched open only, unless the words name a state. The results replace the list, say how many GitHub found, and are not kept. In the field, Escape closes them and a second Escape clears the text; the field's × closes them and clears the text at once. If GitHub refuses the search, the header shows its error and no rows. A chip for what waits on what (blocked by, blocking, parent) goes to that issue among the results, else opens it on GitHub. To choose the state yourself, add `is:open`, `is:closed`, `is:merged`, `merged:`, `closed:` or `reason:` to the words (or their negated forms). `repo:`, `org:` and `user:` in the words are ignored: the search stays in the project.
- **Search** narrows every view to the issues that match all the words typed: in the title, the labels, the issue type, the assignees or the start of the number. `#12` is that issue, or the ones whose number starts with 12 when there is no open issue 12 in the list. `@name` is an assignee. Escape or × clears it.
- **Order in a group:** priority, then issues labelled `release`, bugs, those that hold up the most others, and the last changed.
- **What waits on what:** `waits #12` must be done first, `→ #12` waits on this one, and `parent #12` and `sub 1/3` are GitHub's sub-issues. Click a number to go to that issue in the list. One that is not in it opens on GitHub, and so does one of another repository, shown as `waits owner/name#12`.
- **Read an issue:** click it to unfold its description under it.
- **Conversation.** Under an unfolded issue or pull request comes its conversation, read when you unfold it: the last 30 comments and, on a pull request, the last 30 reviews, on one line oldest first. Each says who, what (commented, approved, requested changes, reviewed) and when. A long one is cut after 8 lines or 800 characters, with **Show more**. A review with comments on lines of code says how many (`· 3 on code ↗`, which opens it), and the pull request's code threads are counted at the end (`5 code threads ↗`, which opens its files on GitHub): they are not shown here. Comments hidden on GitHub are left out and counted, as are the earlier ones not read (`2 hidden · 10 earlier · Open on GitHub ↗`). It is read again when the issue or pull request changes and on refresh; an edit to a comment shows after a refresh. If it can't be read, the card says why, with **Retry**. It is kept only while Herdr runs. It cannot reply or react.
- **Copy for agent** copies an unfolded issue's title, description and URL, and its conversation once read (without hidden comments), ready to paste into an agent's prompt. On a folded card (the `C` key) the conversation is not read first: the text says so. Characters that a terminal would act on are left out. On a public repository anyone can write an issue: read one from a stranger before an agent does.
- **Open on GitHub** shows it in the browser.

## Keys

With the panel open, Cmd+Alt+Right goes to it as to a pane (Herdr's `pane.go`), and so does a click on an issue or a group. A border marks the row the keys act on. They act only while the list has the keyboard.

| Key | |
|---|---|
| Up, Down, Home, End | Move. Up on the first row goes to the search field |
| Enter, Space | Unfold or fold the issue or the group |
| Right, Left | Unfold, fold. Left on a folded issue goes to its group |
| `/` | Search. Enter there goes to the first result, Ctrl+Enter or Cmd+Enter asks GitHub |
| `G` | Group by |
| `M` | Milestone filter, when the repository has milestones. Up and Down move, Enter chooses |
| `C` | Copy for agent, and back to the pane to paste it |
| `O` | Open on GitHub |
| `R` | Refresh |
| Escape | Back to the pane |

## When it reads

While it is on screen and Herdr is the active app: every five minutes, when you go to another project, a few seconds after a commit, merge, pull or push moves a branch, and on the refresh button or **Issues: Refresh** in the command palette. Otherwise it starts nothing by itself, and catches up when you come back. A refresh you asked for is finished even if you hide the panel meanwhile. With **Issues** turned off nothing runs at all. A conversation is read when its card unfolds, and again when the list shows that the issue or pull request changed. Going back to a project seen before shows its issues at once, as that machine's `gh` last read them. Once GitHub says that your login can't see a repository, its issues are gone from the panel too.

After changing a project's remote, refresh once from any folder in the checkout. This updates all its folders on that machine. Until then the panel keeps reading the old repository.

Up to 200 open pull requests are read; with more, the line above the list says so ("200 of 230 open PRs"). Up to 500 open issues are read (and for Closed, the last 100), the last changed first. With more, the line above the list says so in Open and All ("500 of 812 open", or "· first 500 of 812 read" beside the count while a milestone is chosen), and the views and the search cover those 500.

To do without it, turn **Issues** off in [Power Tools Settings → Features](powertools-settings.md).

---

[Back to the README](../README.md)
