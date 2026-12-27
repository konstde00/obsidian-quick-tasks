# Quick Tasks for Obsidian

Press one shortcut in any app, type a task, press Enter. The task becomes a note on a Kanban board in your Obsidian vault, or the first message of a new Claude session.

<img src="docs/new-task.png" width="600" alt="The New task window with a title, notes, priority, due date and project, and the buttons Send to Claude and Create">

![The board in Obsidian with the columns To do, In progress, Waiting and Done](docs/board.png)

| Keys in the "New task" window | What happens |
|---|---|
| Enter | Adds the task to the board, in "To do" |
| Shift+Enter | Adds it and keeps the window open for the next one |
| Option+Enter (Alt+Enter on Windows and Linux) | Opens a new session in the Claude desktop app with the text filled in; press Enter there to start it |
| Esc | Closes the window |

The default shortcut is **Control+Option+T** (Control+Alt+T on Windows and Linux).

## Requirements

- Obsidian 1.14 or newer on a computer, running with its window open (it can be behind other apps).
- The core plugin "Bases" turned on (it is on by default). It draws the board.
- For Option+Enter only: the Claude desktop app.

Tested on macOS with Obsidian 1.15.1 and 1.16.2. Windows and Linux are not tested.

## Install

1. Find your vault folder. Obsidian lists its vaults in `obsidian.json`:
   - macOS: `~/Library/Application Support/obsidian/obsidian.json`
   - Windows: `%APPDATA%\obsidian\obsidian.json`
   - Linux: `~/.config/obsidian/obsidian.json`
2. Create the folder `<vault>/.obsidian/plugins/konstde00-quick-tasks/`.
3. Copy `main.js`, `manifest.json` and `styles.css` from this repository into it. There is no build step.
4. In Obsidian open Settings > Community plugins. If it shows "Turn on community plugins", turn them on.
5. Press the reload icon next to "Installed plugins", then turn on "Quick Tasks".

Do steps 4 and 5 in Obsidian, not by editing `community-plugins.json`: a running Obsidian overwrites that file.

## Check that it works

1. Switch to another app and press the shortcut. The "New task" window opens on top of it.
2. Type a title and press Enter. The note appears in the `Tasks` folder of the vault.
3. In Obsidian run the command "Quick Tasks: Open task board". The task is in the "To do" column.

If the shortcut does nothing, another app probably uses it. Choose a different one in Settings > Quick Tasks.

## Good to know

- Settings: the shortcut, and the folder for tasks (default `Tasks`).
- The plugin creates the folder and the board file `Tasks.base` with the first task, or when you open the board. It never changes a board file that exists, so you can edit it freely.
- A task is a normal note with these properties: `status` (To do, In progress, Waiting, Done), `priority` (High, Medium, Low), `project`, `due`, `created`, `completed`. The plugin fills `created` and `completed`.
- The board hides Done tasks after 14 days. The "Completed" view keeps all of them.
- `styles.css` makes Kanban cards compact in every Bases Kanban view of the vault. Delete that file if you do not want this.
- To have the shortcut after a restart, add Obsidian to the apps that open at login.
- The plugin sends nothing over the network and collects no data. Option+Enter opens a `claude://` link on your computer.

## Uninstall

Turn the plugin off and delete its folder. Your tasks stay in the vault as normal notes.

## License

MIT
