# Pop Out

`pop-out` opens the editor, Files or Git in a Herdr window (`openOverlay({ kind: "window" })`):
bigger than the side panel, dragged anywhere, closed by its bar's ✕ or by the same command again.
Not a clone.

## Files

- `main.js`: the view. One mod, three roles by props: `{ keys: true }` is the layout's 0 px
  `pop-out-keys` block, which takes the commands through `nextCommand()`; `{ bar, title }` is a
  window's title bar; opened alone (`mod.open pop-out`) it does what `toggle` does once and closes.
- `targets.js`: what a window shows, with no `herdr` import (tested under node): the kinds, the side
  panel's shown mod, the folder Git follows, the file the focused tab's editor shows, the window spec.
- `targets.test.mjs`: one test per rule of `targets.js`.

## Commands and keys

| Command | Does | macOS (`keys.json`) | Windows/Linux (`keys.windows.json`) |
|---|---|---|---|
| `pop-out.toggle` | The editor if an editor pane has the keyboard, else what the side panel shows | Cmd+Alt+W | Alt+W |
| `pop-out.editor` | The editor, on the file the focused tab's editor shows | Cmd+Alt+E | Alt+Shift+E |
| `pop-out.files` | Files | Cmd+Alt+F | Alt+Shift+X |
| `pop-out.git` | Git, pinned to the focused terminal's folder | Cmd+Alt+G | Alt+Shift+G |

Install the mod before adding its keys. A `keys.json` saved while `mods/pop-out` does not exist yet
leaves these keys doing nothing, with no error, until `keys.json` is saved again; the palette and
`herdr-app do pop-out.<command>` still work. Seen in Herdr 0.1.21 when the keys were written one
second before the mod was copied.

## State

Shared `pop-out.windows`: the open windows' overlay ids by key (`pop-out:<kind>`). Herdr keeps each
key's spot. Nothing else is stored.

## Behavior to preserve

- **Git gets `root`.** `git-panel` refreshes only while its layout block is on screen (`visible()`),
  unless `props.root` pins its folder. Without it a window's copy says "No folder" whenever the side
  panel shows another child. Tried in Herdr 0.1.21.
- **The editor gets a tab of its own** (`pop-out:editor`) and the file through shared
  `file-editor.open`, written before the window opens so its first draw finds it. Clicks in Files
  still open in the tab's editor, not in the window's.
- **Issues and Search can't float yet.** `issues` checks its own layout block the same way and takes
  no folder, so a window's copy stays empty; Search was not tried. `toggle` says so in a notification.
- **The close button stops its mouse down**, or the press would start dragging the window. Esc does
  not close a window (Herdr gives Esc to the mod).
- A layout switch closes windows without telling: a stale id in `pop-out.windows` costs one press.

## Tried by hand

Opening and closing each kind with its command, and `toggle` on Files in the panel (Herdr 0.1.21,
Linux). The keys and ✕ were tried by hand on Linux. Not tried: dragging, a remote space, macOS keys.
