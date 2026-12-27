'use strict';

// Quick Tasks: capture a task from any app with one shortcut. No build step, edit this file directly.
//
// - A system-wide shortcut opens a small floating "New task" window over any app.
// - Option+Enter (Alt+Enter) in that window sends the text to a new Claude session instead of the board.
// - Every task is one note in the task folder. The board file in that folder shows them as a Kanban board.

const { Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, moment, normalizePath } = require('obsidian');

const BOARD_NAME = 'Tasks.base';
const STATUSES = ['To do', 'In progress', 'Waiting', 'Done']; // the columns of the board
const STATUS_NEW = STATUSES[0];
const STATUS_DONE = STATUSES[3];
const CLAUDE_PROMPT_LIMIT = 14336; // the Claude app cuts longer prompts without a warning
const DEFAULT_SETTINGS = { globalShortcut: 'Control+Alt+T', taskFolder: 'Tasks' };

/**
 * Draws the form into `root` and returns { next, fail, reset }.
 * It runs in two places: inside the Obsidian modal, and (as source text) inside the floating
 * window, which is a separate page. So it must not use anything defined outside itself.
 */
function taskForm(root, options) {
  const doc = root.ownerDocument;
  const el = (tag, props, parent) => {
    const node = doc.createElement(tag);
    Object.assign(node, props);
    if (parent) parent.appendChild(node);
    return node;
  };

  const form = el('div', { className: 'qt-form' }, root);
  const title = el('input', { className: 'qt-title', type: 'text', placeholder: 'What needs to be done?' }, form);
  title.setAttribute('aria-label', 'Task title');
  const notes = el('textarea', { className: 'qt-notes', rows: 2, placeholder: 'Notes (optional)' }, form);
  notes.setAttribute('aria-label', 'Notes');

  const row = el('div', { className: 'qt-row' }, form);
  const field = (label) => {
    const wrap = el('label', { className: 'qt-field' }, row);
    el('span', { textContent: label }, wrap);
    return wrap;
  };
  const priority = el('select', {}, field('Priority'));
  for (const value of ['High', 'Medium', 'Low']) el('option', { value, textContent: value }, priority);
  const due = el('input', { type: 'date' }, field('Due'));
  const project = el('input', { type: 'text', placeholder: 'None' }, field('Project'));
  const list = el('datalist', { id: 'qt-projects' }, form);
  for (const value of options.projects) el('option', { value }, list);
  project.setAttribute('list', list.id);

  const footer = el('div', { className: 'qt-footer' }, form);
  const message = el('div', { className: 'qt-message' }, footer);
  message.setAttribute('role', 'status');
  const buttons = el('div', { className: 'qt-buttons' }, footer);
  const button = (label, keys, action, className) => {
    const node = el('button', { className, type: 'button', textContent: label }, buttons);
    el('kbd', { textContent: keys }, node);
    node.addEventListener('click', () => send(action));
  };
  if (options.claude) button('Send to Claude', options.mac ? '⌥⏎' : 'Alt+Enter', 'claude', 'qt-secondary');
  button('Create', options.mac ? '⏎' : 'Enter', 'create', 'mod-cta');

  const HINT = 'Shift+Enter: create and add another · Esc: close';
  const say = (text, kind) => {
    message.textContent = text;
    message.dataset.kind = kind || '';
  };
  const reset = (text) => {
    title.value = '';
    notes.value = '';
    due.value = '';
    priority.value = 'Medium';
    say(text || HINT, text ? 'ok' : '');
    title.focus();
  };

  let resolveNext = null;
  let busy = false;
  const finish = (result) => {
    if (!resolveNext) return;
    const resolve = resolveNext;
    resolveNext = null;
    resolve(result);
  };
  // action: 'create' (board), 'another' (board, keep the form open) or 'claude' (new Claude session)
  const send = (action) => {
    if (busy) return;
    if (!title.value.trim()) {
      say('Type a title first', 'error');
      title.focus();
      return;
    }
    busy = true;
    finish({
      title: title.value.trim(),
      notes: notes.value.trim(),
      priority: priority.value,
      due: due.value,
      project: project.value.trim(),
      action,
    });
  };

  title.addEventListener('input', () => { if (message.dataset.kind) say(HINT); });
  form.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(null);
      return;
    }
    if (event.key !== 'Enter' || event.target.tagName === 'BUTTON') return;
    const toClaude = options.claude && event.altKey;
    const inNotes = event.target === notes;
    if (inNotes && !toClaude && !event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    if (toClaude) send('claude');
    else send(!inNotes && event.shiftKey ? 'another' : 'create');
  });

  reset();
  return {
    next: () => new Promise((resolve) => { busy = false; resolveNext = resolve; }),
    fail: (text) => { say(text, 'error'); title.focus(); },
    reset,
  };
}

/** Shows one form until it is closed, or until a task is saved or sent without "add another". */
async function runForm(ui, plugin) {
  for (;;) {
    const data = await ui.next();
    if (!data) return;
    try {
      if (data.action === 'claude') {
        await plugin.sendToClaude(data);
        return;
      }
      const file = await plugin.createTask(data);
      if (data.action !== 'another') return;
      await ui.reset(`Added "${file.basename}"`);
    } catch (error) {
      console.error('Quick Tasks: could not save or send the task', error);
      await ui.fail(`${data.action === 'claude' ? 'Not sent' : 'Not saved'}: ${error.message}`);
    }
  }
}

class TaskModal extends Modal {
  constructor(plugin) {
    super(plugin.app);
    this.plugin = plugin;
  }

  onOpen() {
    this.titleEl.setText('New task');
    this.modalEl.addClass('qt-modal');
    // The modal can open in any Obsidian window, so it carries its own styles.
    this.contentEl.createEl('style', { text: FORM_CSS });
    const ui = taskForm(this.contentEl, this.plugin.formOptions());
    runForm(ui, this.plugin).then(() => this.close());
  }

  onClose() {
    this.contentEl.empty();
  }
}

/** The small always-on-top window that the system-wide shortcut opens. */
class CapturePanel {
  constructor(plugin, remote) {
    this.plugin = plugin;
    this.remote = remote;
    this.win = null;
  }

  isOpen() {
    return !!this.win && !this.win.isDestroyed();
  }

  async open() {
    if (this.isOpen()) {
      this.win.focus();
      return;
    }
    const { BrowserWindow, screen } = this.remote;
    const width = 600;
    const height = 226;
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const win = new BrowserWindow({
      width,
      height,
      x: Math.round(workArea.x + (workArea.width - width) / 2),
      y: Math.round(workArea.y + workArea.height * 0.22),
      title: 'New task',
      type: Platform.isMacOS ? 'panel' : undefined,
      frame: false,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: themeColors()['--background-primary'],
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    this.win = win;
    try {
      if (Platform.isMacOS) {
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      }
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(panelHtml())}`);
      const run = (code) => win.webContents.executeJavaScript(code, true);
      const options = JSON.stringify(this.plugin.formOptions());
      await run(`window.ui = (${taskForm.toString()})(document.body, ${options}); undefined`);
      win.show();
      win.focus();
      await run('ui.reset(); undefined');
      await runForm({
        next: () => run('ui.next()'),
        fail: (text) => run(`ui.fail(${JSON.stringify(text)}); undefined`),
        reset: (text) => run(`ui.reset(${JSON.stringify(text)}); undefined`),
      }, this.plugin);
    } catch (error) {
      // Closing the window while the form waits for input also ends up here.
      if (this.isOpen()) {
        console.error('Quick Tasks: the capture window failed', error);
        new Notice(`Quick Tasks: the capture window failed (${error.message})`);
      }
    } finally {
      this.close();
    }
  }

  close() {
    if (this.isOpen()) this.win.destroy();
    this.win = null;
  }
}

function themeColors() {
  const style = getComputedStyle(document.body);
  const names = [
    '--background-primary', '--background-modifier-form-field', '--background-modifier-border',
    '--text-normal', '--text-muted', '--text-error', '--text-success', '--text-on-accent',
    '--interactive-accent', '--font-interface',
  ];
  return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name).trim()]));
}

function panelHtml() {
  const vars = Object.entries(themeColors()).map(([name, value]) => `${name}:${value}`).join(';');
  const scheme = document.body.classList.contains('theme-dark') ? 'dark' : 'light';
  return `<!doctype html><html><head><meta charset="utf-8"><title>New task</title><style>
    :root { ${vars}; color-scheme: ${scheme}; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 18px 20px; background: var(--background-primary); color: var(--text-normal);
      font: 14px/1.4 var(--font-interface), -apple-system, sans-serif; -webkit-app-region: drag; overflow: hidden; }
    input, textarea, select, button { -webkit-app-region: no-drag; font: inherit; color: inherit;
      background: var(--background-modifier-form-field); border: 1px solid var(--background-modifier-border);
      border-radius: 6px; padding: 5px 8px; outline: none; }
    input:focus, textarea:focus, select:focus { border-color: var(--interactive-accent); }
    button { border: 0; padding: 6px 14px; }
    button.mod-cta { background: var(--interactive-accent); color: var(--text-on-accent); }
    button:focus-visible { outline: 2px solid var(--text-normal); outline-offset: 1px; }
    ${FORM_CSS}
  </style></head><body></body></html>`;
}

// Form layout, shared by the modal and the floating window. styles.css only styles the board cards.
const FORM_CSS = `
    .qt-form { display: flex; flex-direction: column; gap: 10px; }
    .qt-form .qt-title { width: 100%; height: auto; font-size: 17px; padding: 8px 10px; }
    .qt-form .qt-notes { width: 100%; resize: none; }
    .qt-row { display: flex; gap: 12px; }
    .qt-field { display: flex; align-items: center; gap: 6px; color: var(--text-muted); font-size: 12px; }
    .qt-field:last-child { flex: 1; }
    .qt-field > input, .qt-field > select { color: var(--text-normal); font-size: 13px; }
    .qt-field:last-child > input { flex: 1; min-width: 0; width: 100%; }
    .qt-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .qt-buttons { display: flex; gap: 8px; flex-shrink: 0; }
    .qt-buttons kbd { margin-left: 8px; padding: 0; background: none; font: inherit; font-size: 12px; opacity: 0.65; }
    .qt-message { font-size: 12px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .qt-message[data-kind="error"] { color: var(--text-error); }
    .qt-message[data-kind="ok"] { color: var(--text-success); }
`;

class QuickTasksPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.registeredShortcut = null;
    this.remote = Platform.isDesktopApp ? require('electron').remote : null;
    this.panel = this.remote ? new CapturePanel(this, this.remote) : null;

    this.addCommand({ id: 'new-task', name: 'New task', icon: 'lucide-circle-plus', callback: () => new TaskModal(this).open() });
    this.addCommand({ id: 'open-board', name: 'Open task board', icon: 'lucide-square-kanban', callback: () => this.openBoard() });
    this.addRibbonIcon('lucide-square-kanban', 'Open task board', () => this.openBoard());
    this.addSettingTab(new QuickTasksSettingTab(this));

    this.app.workspace.onLayoutReady(() => {
      if (this.remote) this.applyShortcut();
      this.registerEvent(this.app.metadataCache.on('changed', (file, _data, cache) => this.stampDates(file, cache)));
    });
    // A reload of the Obsidian window does not call onunload, and would leave a dead shortcut behind.
    this.registerDomEvent(window, 'beforeunload', () => this.releaseDesktop());
  }

  onunload() {
    this.releaseDesktop();
  }

  releaseDesktop() {
    this.dropShortcut();
    if (this.panel) this.panel.close();
  }

  // --- system-wide shortcut ---

  applyShortcut() {
    this.dropShortcut();
    const shortcut = this.settings.globalShortcut.trim();
    if (!shortcut) return true;
    const { globalShortcut } = this.remote;
    let ok = false;
    try {
      if (globalShortcut.isRegistered(shortcut)) globalShortcut.unregister(shortcut);
      ok = globalShortcut.register(shortcut, () => this.capture());
    } catch (error) {
      console.error('Quick Tasks: invalid shortcut', error);
    }
    if (ok) this.registeredShortcut = shortcut;
    else new Notice(`Quick Tasks: could not register the shortcut "${shortcut}". Choose another one in the plugin settings.`, 10000);
    return ok;
  }

  dropShortcut() {
    if (!this.registeredShortcut) return;
    this.remote.globalShortcut.unregister(this.registeredShortcut);
    this.registeredShortcut = null;
  }

  capture() {
    if (activeDocument.hasFocus()) new TaskModal(this).open();
    else this.panel.open();
  }

  // --- the form ---

  formOptions() {
    return { projects: this.projectNames(), claude: !!this.remote, mac: Platform.isMacOS };
  }

  /** Opens a new session in the Claude app with the task as its prompt. Nothing goes to the board. */
  async sendToClaude({ title, notes, due, project }) {
    const details = [project && `Project: ${project}`, due && `Due: ${due}`].filter(Boolean).join('\n');
    const prompt = [title, notes, details].filter(Boolean).join('\n\n');
    if (prompt.length > CLAUDE_PROMPT_LIMIT) {
      throw new Error(`${prompt.length - CLAUDE_PROMPT_LIMIT} characters too long`);
    }
    await this.remote.shell.openExternal(`claude://code/new?q=${encodeURIComponent(prompt)}`);
  }

  // --- tasks ---

  async createTask({ title, notes, priority, due, project }) {
    await this.ensureBoard();
    const name = this.uniqueName(title);
    const lines = [
      '---',
      `status: ${STATUS_NEW}`,
      `priority: ${priority}`,
      `project: ${this.projectValue(project)}`.trimEnd(),
      `due: ${due}`.trimEnd(),
      `created: ${today()}`,
      'completed:',
    ];
    // A file name cannot hold every character, so keep the exact title when it had to change.
    if (name !== title) lines.push(`aliases: [${JSON.stringify(title)}]`);
    lines.push('---', '', notes ? `${notes}\n` : '');
    const file = await this.app.vault.create(`${this.folder}/${name}.md`, lines.join('\n'));
    new Notice(`Added to ${STATUS_NEW}: ${file.basename}`);
    return file;
  }

  /** Names stay unique in the whole vault, because links go by name. */
  uniqueName(title) {
    const base = title
      .replace(/[\\/:*?"<>|#^[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+/, '')
      .slice(0, 120)
      .trim() || `Task ${moment().format('YYYY-MM-DD HHmmss')}`;
    const taken = new Set(this.app.vault.getMarkdownFiles().map((file) => file.basename.toLowerCase()));
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} (${n})`;
    return name;
  }

  /** Every project already used on a task. */
  projectNames() {
    const names = new Set();
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!file.path.startsWith(`${this.folder}/`)) continue;
      const project = this.app.metadataCache.getFileCache(file)?.frontmatter?.project;
      if (typeof project === 'string') names.add(project.replace(/^\[\[|\]\]$/g, ''));
    }
    names.delete('');
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  projectValue(project) {
    if (!project) return '';
    const isNote = this.app.metadataCache.getFirstLinkpathDest(project, '');
    return JSON.stringify(isNote ? `[[${project}]]` : project);
  }

  /** Keeps `created` and `completed` right however a task was made or moved (board, table, by hand). */
  stampDates(file, cache) {
    const data = cache.frontmatter;
    if (!data || !STATUSES.includes(data.status) || !file.path.startsWith(`${this.folder}/`)) return;
    const wrong = (fm) => !fm.created || (fm.status === STATUS_DONE) !== !!fm.completed;
    if (!wrong(data)) return;
    this.app.fileManager.processFrontMatter(file, (fm) => {
      if (!wrong(fm)) return;
      if (!fm.created) fm.created = today();
      if (fm.status !== STATUS_DONE) fm.completed = null;
      else if (!fm.completed) fm.completed = today();
    }).catch((error) => console.error(`Quick Tasks: could not update dates in ${file.path}`, error));
  }

  // --- the board ---

  get folder() {
    return normalizePath(this.settings.taskFolder.trim() || DEFAULT_SETTINGS.taskFolder);
  }

  /** Returns the board file. Creates it, and the task folder, when missing; never changes an existing one. */
  async ensureBoard() {
    const { vault } = this.app;
    const path = `${this.folder}/${BOARD_NAME}`;
    const board = vault.getFileByPath(path);
    if (board) return board;
    if (!vault.getFolderByPath(this.folder)) await vault.createFolder(this.folder);
    return vault.create(path, boardFile(this.folder));
  }

  async openBoard() {
    const board = await this.ensureBoard();
    const open = this.app.workspace.getLeavesOfType('bases').find((leaf) => leaf.view.getState().file === board.path);
    const leaf = open || this.app.workspace.getLeaf('tab');
    if (!open) await leaf.openFile(board);
    await this.app.workspace.revealLeaf(leaf);
  }
}

/** The board as Obsidian Bases YAML. Users can edit the created file freely. */
function boardFile(folder) {
  const inFolder = `file.inFolder(${JSON.stringify(folder)})`.replaceAll("'", "''");
  const columns = STATUSES.map((status) => `      - ${status}`).join('\n');
  return `filters:
  and:
    - '${inFolder}'
    - status
formulas:
  priority_rank: if(priority == "High", 1, if(priority == "Low", 3, 2))
  flag: if(priority == "High", "🔴", if(priority == "Low", "Low", ""))
  when: if(due, if(status != "Done" && date(due) < today(), "⚠️ ", "") + date(due).format("DD MMM"), "")
  details: "[formula.flag, formula.when, project].filter(value)"
properties:
  file.name:
    displayName: Task
  formula.details:
    displayName: Details
views:
  - type: kanban
    name: Board
    filters:
      or:
        - status != "Done"
        - "!completed"
        - date(completed) > today() - "14d"
    groupBy:
      property: status
      direction: ASC
    groupOrder:
${columns}
    order:
      - file.name
      - formula.details
    sort:
      - property: formula.priority_rank
        direction: ASC
      - property: due
        direction: ASC
  - type: table
    name: Due
    filters:
      and:
        - status != "Done"
        - due
    order:
      - file.name
      - due
      - status
      - priority
      - project
    sort:
      - property: due
        direction: ASC
  - type: table
    name: By project
    filters:
      and:
        - status != "Done"
    groupBy:
      property: project
      direction: ASC
    order:
      - file.name
      - status
      - priority
      - due
    sort:
      - property: formula.priority_rank
        direction: ASC
  - type: table
    name: Completed
    filters:
      and:
        - status == "Done"
    order:
      - file.name
      - completed
      - project
      - created
    sort:
      - property: completed
        direction: DESC
newItemFolder: ${JSON.stringify(folder)}
`;
}

function today() {
  return moment().format('YYYY-MM-DD');
}

class QuickTasksSettingTab extends PluginSettingTab {
  constructor(plugin) {
    super(plugin.app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl, plugin } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName('Shortcut from any app')
      .setDesc('Works while Obsidian is running. Join keys with +, for example Control+Alt+T (Alt is Option) or Command+Shift+Space. Leave empty to turn it off.')
      .addText((text) => {
        text.setValue(plugin.settings.globalShortcut);
        text.inputEl.addEventListener('change', async () => {
          plugin.settings.globalShortcut = text.getValue().trim();
          await plugin.saveData(plugin.settings);
          if (plugin.applyShortcut()) new Notice(plugin.settings.globalShortcut ? 'Shortcut is on' : 'Shortcut is off');
        });
      })
      .setDisabled(!plugin.remote);
    new Setting(containerEl)
      .setName('Task folder')
      .setDesc('Tasks and the board file go here. After a change, move your existing tasks yourself.')
      .addText((text) => {
        text.setPlaceholder(DEFAULT_SETTINGS.taskFolder).setValue(plugin.settings.taskFolder);
        text.inputEl.addEventListener('change', async () => {
          plugin.settings.taskFolder = text.getValue().trim() || DEFAULT_SETTINGS.taskFolder;
          await plugin.saveData(plugin.settings);
        });
      });
  }
}

module.exports = QuickTasksPlugin;
