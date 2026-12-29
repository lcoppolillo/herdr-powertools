# Containers

Every Docker container of the machine you are on, in the right panel: the project's Compose stack first, the other stacks, containers in no stack, and those Testcontainers left. Read a container's logs, open a shell in it, start or stop it, without leaving the window. The panel runs the `docker` command, which must be installed and running.

![The Containers panel with a project's stack first, and a container's right-click menu](images/containers.webp)

*The containers in the pictures are made up.*

- **Open it** with **Containers** (the box), last on the Power Tools tab bar, or with Ctrl+Cmd+O (Alt+Shift+O on Windows and Linux). The same button and key close it. No button? Check that **Containers** is on in [Power Tools Settings → Features](powertools-settings.md).
- **The groups.** A stack is a Compose project. The one whose folder you are in, or that is inside it, comes first. **Containers** are in no stack. **Testcontainers** are those a test run started, folded at first. A click on a heading folds it, and the panel remembers that. The count reads `4 of 5` when some are stopped.
- **A row** has the container's state, its name, its image and the ports it publishes. A full dot runs, a ring is stopped. A failing health check says `unhealthy` in the place of the ports. The order within a group is by name, so rows stay where they are when containers start and stop.
- **Search** names, images, stacks and ports. Several words must all match.
- **Click a container** to unfold it: its status, image, stack, ports and ID, and its buttons. **Right-click** it for the same actions, and to copy its name or ID.

| Action | What it does |
|---|---|
| Logs | Follows its logs from the last 300 lines, in a tab named `logs <name>`. When the container stops the text stays: press Enter to follow it again, also after Compose made it anew |
| Shell | Opens `bash` in it, or `sh` where there is none, in a tab named `sh <name>`. An image with no shell says so |
| Start, Stop, Restart | At once, with no question. One at a time for a container. What Docker answers to a failed one stays under its row |
| Open localhost:8080 | Opens a published TCP port in the browser. Only for this computer's containers |
| Remove… | Only for a stopped container, after a question. Its volumes stay, also the ones with no name. Nothing is ever removed by force |

Logs and Shell go to their tab when the space has one with that name. A tab you rename is not found again: the next click opens another.

## Keys

With the panel focused (click it, or go to it with the pane keys): the arrows move, Enter unfolds, `L` opens the logs, `S` a shell, `C` copies the name, `M` opens the menu, `/` searches, `R` reads again and Esc goes back to the pane. No key stops or removes a container by itself.

## Good to know

- It reads every 5 seconds, and only while the panel is on screen and Herdr is the active app.
- When a read fails, the last list stays under what went wrong.
- In a space on another machine it shows that machine's containers, with the `docker` there. This was not tried on another machine yet, nor on Windows or macOS.
- There are no images, volumes, networks, or CPU and memory figures. Starting and stopping a whole stack is in the [Spaces sidebar](spaces-sidebar.md).
- With [Hide Names](hide-names.md) on, containers, images and stacks have made-up names, and Docker's own error text is not shown. The terminal of Logs and Shell shows what it shows, and Copy name copies the real one.
