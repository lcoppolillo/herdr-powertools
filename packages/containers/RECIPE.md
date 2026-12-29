# Containers

See every Docker container of the machine you work on beside your terminals: the project's stack first, with logs, a shell and start or stop one click away.

![The Containers panel with a project's stack first, and a container's right-click menu](preview.png)

## What you see

A 32 px header with **Containers**, a count such as `9 running · 2 stopped` and a refresh button. A search field under it. Then foldable groups, each with a heading in 11 px capitals and a line above all but the first: `STACK atlas-api 4 of 5` for each Compose project, `CONTAINERS` for those in none, and `TESTCONTAINERS`, folded at first.

A container is one 26 px row in 12.5 px type: a dot, the name, the image without its registry, and at the right end the published ports, or a word such as `unhealthy`. A full green dot runs, a ring is stopped, red is unhealthy. A click unfolds its status, image, stack, ports and short ID, with buttons under them.

## How it behaves

Follow the focused terminal's machine. Put the stack whose folder holds the terminal's, or is inside it, first. Order everything else by name, never by age. Search names, images, stacks and ports, all words needed, with every group open.

A right-click opens **Logs**, **Shell**, **Stop** and **Restart** or **Start**, **Open localhost:PORT** for each published TCP port, **Copy name**, **Copy ID**, and **Remove…** for a stopped one. Logs and Shell open a tab named after the container, or go to it. When a container stops, its logs stay on screen and Enter follows again. Start, Stop and Restart act at once, with a spinner in the place of the dot. Remove asks first, with the container's name and where it comes from, and a red button.

Go to the panel with `pane.go` or a click. Arrows move, Enter unfolds, `L` logs, `S` shell, `C` copies the name, `M` opens the menu, `/` searches, `R` reads again, Esc gives the keyboard back.

Read every 5 seconds while the panel is on screen and Herdr is the active app. A failed read keeps the list under the error.

## Built from

Install `mods/containers/` and give it a block with `{ "mod": "containers" }`, as a child of the Files/Changes stack. It needs `docker` on the machine. The list is `docker ps -a --no-trunc` with a JSON format of its own, run with `exec`, and the actions are `docker start`, `stop`, `restart` and `rm` with the full ID. The tabs are terminals started with `hc run` and the labels `herdr.space` and `herdr.tab`, then named with `tab.rename` and shown with `tab.select`. The menu and the question are the mod itself as a popup and a dialog, which leave their choice in shared `containers.request`. In the full layout the block is optional: **Containers** in Power Tools Settings → Features shows and hides it.

## Watch out

Know a container by its ID, not by its row: rows move under the pointer while tests run. Ask Docker for each label by itself, since `.Labels` joins them with commas. Pass a name as an argument, never inside a script's text. Do not open the logs with `tab.new`: it goes through the login shell, which may stop at a question of its own. Give Remove neither `-f` nor `-v`. Do not add `docker stats` to the read: it takes seconds. Redraw only when the list changed, or a status that counts seconds redraws the window all the time. An address on another machine is not on this one's localhost.

## Done when

With a throwaway container that prints a line each second: it shows under Containers within 5 seconds. **Logs** opens a tab with its lines, and again goes to that tab. **Stop** empties the dot and the text stays in the tab. **Start**, then Enter in the tab, follows again. **Shell** opens a prompt inside. **Remove…** is there only while it is stopped, and removes it after the question. With Docker stopped the panel says so and keeps the last list. With the panel closed no `docker` runs.
