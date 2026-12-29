# Containers

`packages/containers/mods/containers/` is the panel with every Docker container of the shown space's machine. Not a clone. The Spaces sidebar's Docker part is another thing: it finds a space's Compose or DDEV project and starts or stops it whole (`container_discovery` in `powertools.features`). This mod's switch is `containers`.

- `data.js`: what `docker ps` is asked and what its answer means, groups, search, ports, the arguments of each action and terminal, and Docker's usual failures in words. No app in it: `data.test.mjs` runs it under `node`.
- `main.js`: the panel. `read()` reads a machine, `change()` starts, stops, restarts and removes, `terminal()` opens Logs and Shell, `act()` does what the menu or the question asked for, `listKey()` has the list's keys.
- `menu.js`: the right-click menu and the question before Remove. Both are this mod again, as a popup (`props.menu`) and a dialog (`props.remove`). What needs Docker goes back to the panel through shared `containers.request`, by the panel's token. `actions()` says what a state allows, for the menu, the card's buttons and `act()`.
- `panel.test.mjs` runs the real modules under `node` with the stand-ins of `docs/tests/containers-host.mjs`.
- `alias.js` and `controls.js` are shared files (`AGENTS.md`).

State: `turned` in the mod's `localStorage`, the groups that are not folded or unfolded as they start. The lists are in memory, one for each machine. Nothing else is kept.

## Behavior to preserve

- **Nothing runs out of sight.** One `docker ps -a` every 5 s, only while the block is on screen, the window is visible and Herdr is the active app, and none with the feature off. It took about 70 ms with 23 containers. `docker stats` took over 3 s and `docker images` 1 s on the same machine, so neither is part of a read.
- **A read draws only when something changed.** Each draw of a mod is one of the whole window. Seconds in a status are dropped for that (`parse()`).
- **A container is its id.** What is unfolded, the row with the keyboard, requests and actions go by it, never by its place in the list: containers come and go while tests run. Only the two terminals go by name, so that a logs tab goes on with the container Compose made anew.
- **A read that failed keeps the list**, and a slow one never replaces a later one's (`turn`).
- **Remove is `docker rm`**, with no `-f` and no `-v`. Docker refuses it for a container that runs, so one that started again behind the question is safe with no check of ours, which would only leave a gap. Tried: `cannot remove container … container is running`. Volumes stay, also the anonymous ones.
- **Each label is asked for by itself.** `.Labels` joins all with commas, and a folder's name may have one.
- **Ids and names are checked against what Docker allows** before they get near a command line, and a terminal's script takes the name as an argument, never in its text.
- **Terminals are started with `hc run`, not `tab.new`.** `tab.new` runs `argv` inside an interactive login shell. Oh My Zsh's "Would you like to update?" then held the logs back, and when the program ended a shell of the machine stayed in the tab where the container's was. With `hc run` and the labels `herdr.space` and `herdr.tab`, Herdr makes the tab by itself when it sees an id it does not know. The mod waits for it, names it and shows it. A reload of the mod in between leaves the tab with no name.
- **Testcontainers win over Compose**: a container with both labels is in Testcontainers.
- A stack is its Compose project's name, as it is for Compose, also when it was started from two worktrees. The project's stack is found by folders alone, with no `git`: a terminal in `repo/src` with the Compose file in `repo/deploy` does not find it.
- **While names are hidden**, names, images, stacks and services go through `project()`, and Docker's error text is not drawn. The tab's real name is Hide Names' to mask.

## Trying it

`docker run -d --name try alpine sh -c 'while :; do date; sleep 1; done'` gives one to play with. Never try an action on a container you did not start. Focus nothing else while the panel is open, or it stops reading: a shell command in another window is enough.

The picture comes from a stand-in `docker` in the sandbox: `./shoot.sh containers`, then `./make.sh containers`.

Tried on Linux with Herdr's own window: the list, the unfolded card, the menu and the question drawn, Logs and Shell opened from the panel's code (twice at once gives one tab), the text that stays when the container stops, Enter that follows again after a start, Stop, and Docker's refusal of Remove. Not tried: clicks and keys by hand, Start, Restart and Remove from the panel in the app (their commands ran, or have tests), another machine, macOS, Windows, Podman.
