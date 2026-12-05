// The Git section of a repository on the Hub: a click on the branch name in
// the repository's header opens it under the header, above the agents
// (which move down). It is laid out like TactileSVN:
//
// - The toolbar: Pull (with how many commits are new on the server), Commit
//   (commits the ticked files, on your computer), Push (opens the list of
//   commits it would send and where, grouped: yours, then each
//   merged branch's; Push there sends them) | Merge, Switch and Branch (merge a branch into this one,
//   switch to one, make a new one; while a merge waits for its conflicts,
//   Merge is Abort merge) | Revert (throw away the ticked files' changes) |
//   Refresh, in the order TactileSVN has them. The server is
//   asked for new commits (git fetch) when the section opens, every 3
//   minutes while it is open, and on Refresh, so Pull's count is current
//   without a Fetch button.
// - Working copy (left): the repository and its folders with changes, as a
//   tree with counts; a click on a folder shows only its files in Changes.
// - Changes (middle): each changed file with a tick box, its kind (M, A, D,
//   R, !), name and folder; a filter box and a sort (by status or by path);
//   ↶ throws one file's changes away (after you confirm; new files go to the
//   Trash). Under it, the commit box: a message (✦ Write asks Haiku to write
//   it from the ticked files' diff) and Commit, which commits only the
//   ticked files.
// - Diff (right): the clicked file's diff, or a commit's changes.
// - Output (bottom left): each command you ran here, with the git commands
//   it ran and what git printed.
// - Recent commits (bottom right): the last commits by day; ↑ marks the ones
//   not pushed yet. A click shows what the commit changed in Diff.
// - The status bar: the repository, branch, last commit, changes and
//   conflicts, and when the server was last asked.
//
// The commands run in the main process (src/gitpanel.js). Push and pull use
// your own git setup (credential helper or SSH key); nothing force-pushes.
// An SVN working copy gets the same section: src/svnpanel.js answers the
// same calls (Commit sends to the server and there is no Push, Pull is svn update, Branch copies
// the branch on the server), and a few words and the pace differ (get svn).

const GIT_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="12" r="2.4"/><path d="M6 8.4v7.2M15.6 12H12a6 6 0 0 1-6-6"/></svg>';
const GIT_KIND = { mod: ['M', 'Changed'], new: ['A', 'New'], del: ['D', 'Deleted'], ren: ['R', 'Renamed'], conflict: ['!', 'Conflict: fix it, then commit'] };
// The toolbar's icons, drawn like TactileSVN's (a line icon over the label).
const GIT_TOOL_ICON = (() => {
  const svg = d => `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  return {
    pull: svg('<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v3h16v-3"/>'),
    switch: svg('<path d="M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4"/>'),
    branch: svg('<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="16" cy="9" r="2"/><path d="M6 7v10M16 11c0 3-4 3-8.5 6"/><path d="M19 17v6M16 20h6"/>'),
    revert: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
    merge: svg('<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="12" r="2"/><path d="M6 7v10M6 7c0 4 6 5 10 5"/>'),
    commit: svg('<circle cx="12" cy="12" r="3.5"/><path d="M3 12h5.5M15.5 12H21"/>'),
    abort: svg('<circle cx="12" cy="12" r="8.5"/><path d="M9 9l6 6M15 9l-6 6"/>'),
    fetch: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>'),
    push: svg('<path d="M12 21V9M7 14l5-5 5 5"/><path d="M4 7V4h16v3"/>'),
    refresh: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>'),
    folder: svg('<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/>'),
  };
})();
// The Output panel's entries, per repository folder, kept while the app runs
// (closing and opening the section keeps them).
const GIT_OUTPUT = new Map();

class GitSection {
  // cwd: a folder inside the repository. onStatus(status): after each read,
  // for the count after the branch name.
  constructor(cwd, { onStatus } = {}) {
    this.cwd = cwd;
    this.onStatus = onStatus;
    this.status = null;
    this.ticked = null;       // paths ticked for the commit (null: all, until you untick one)
    this.folder = null;       // the Working copy folder that filters Changes (its subfolders too)
    this.collapsed = new Set(); // Working copy folders folded shut
    this.filter = '';         // the Changes filter box
    this.sort = 'status';     // Changes order: 'status' or 'path'
    this.preview = null;      // what Diff shows: { file } | { commit } | { all }
    this.busy = '';           // what runs now ("Pushing…")
    this.error = '';
    this.log = [];
    this.logAll = false;      // Recent commits: every branch's (true) or this branch's
    this.readAt = 0;         // when git was last read
    this.fetchedAt = 0;       // when the server was last asked for new commits (the status bar)
    this.fetching = false;
    this.fetchError = '';     // why the last fetch failed (no network, no access)
    this.el = el('div', 'git-section');
    // Clicks and drags in here are not clicks on the repository or its panels.
    for (const ev of ['click', 'pointerdown', 'dblclick']) this.el.addEventListener(ev, e => e.stopPropagation());
    this.toolbar = el('div', 'git-toolbar');
    this.msgBox = el('div', 'git-message');
    const panel = (parent, cls, title) => {
      const p = el('div', `git-panel ${cls}`);
      const head = el('div', 'git-panel-head');
      const titleEl = el('span', 'git-title', title);
      head.append(titleEl);
      const tools = el('div', 'git-panel-tools');
      head.append(tools);
      const body = el('div', 'git-panel-body');
      p.append(head, body);
      parent.append(p);
      return { el: p, head, title: titleEl, tools, body };
    };
    const main = el('div', 'git-main');
    const lower = el('div', 'git-lower');
    this.wc = panel(main, 'git-wc', 'Working copy');
    this.changes = panel(main, 'git-changes', 'Changes');
    this.diff = panel(main, 'git-diff', 'Diff');
    this.output = panel(lower, 'git-output', 'Output');
    this.commits = panel(lower, 'git-commits', 'Recent commits');
    this.statusBar = el('div', 'git-statusbar');
    // Changes: the file list, then the commit box.
    this.fileList = el('div', 'git-files');
    this.commitArea = el('div', 'git-commit');
    this.changes.body.append(this.fileList, this.commitArea);
    // The Changes head: tick all, the title and count, the filter, the sort.
    this.tickAll = document.createElement('input');
    this.tickAll.type = 'checkbox';
    this.tickAll.title = 'Tick or untick all the files listed';
    this.tickAll.onchange = () => {
      const files = this.shownFiles();
      if (!this.ticked) this.ticked = new Set(this.status.files.filter(f => this.isTicked(f)).map(f => f.path));
      for (const f of files) if (this.tickAll.checked) this.ticked.add(f.path); else this.ticked.delete(f.path);
      this.render();
    };
    this.changes.head.prepend(this.tickAll);
    this.changeCount = el('span', 'git-count');
    this.changes.title.after(this.changeCount);
    const filterBox = el('label', 'git-filter');
    this.filterInput = document.createElement('input');
    this.filterInput.type = 'search';
    this.filterInput.placeholder = 'Filter files…';
    this.filterInput.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') { this.filterInput.value = ''; this.filter = ''; this.render(); } });
    this.filterInput.addEventListener('input', () => { this.filter = this.filterInput.value.trim().toLowerCase(); this.render(); });
    filterBox.append(this.filterInput);
    this.sortBtn = el('button', 'git-sort');
    this.sortBtn.type = 'button';
    this.sortBtn.onclick = () => { this.sort = this.sort === 'status' ? 'path' : 'status'; this.render(); };
    this.changes.tools.append(filterBox, this.sortBtn);
    this.el.append(this.toolbar, this.msgBox, main, lower, this.statusBar);
    this.message = document.createElement('textarea');
    this.message.className = 'git-commit-text';
    this.message.placeholder = 'Commit message (⌘/Ctrl+Enter commits)';
    this.message.rows = 2;
    this.message.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.commit(); }
    });
    this.message.addEventListener('input', () => { this.renderCommitButton(); this.renderToolbar(); });
    const clear = this.button('Clear', 'small', () => { GIT_OUTPUT.set(this.outputKey(), []); this.renderOutput(); }, 'Empty the Output panel');
    this.output.tools.append(clear);
  }

  open() {
    this.refresh().then(() => this.sync());
    clearInterval(this.timer);
    // Reads again every 10 seconds while it shows, so agents' edits appear,
    // and asks the server every 3 minutes; the status bar's "… ago" counts
    // up in between.
    let tick = 0;
    this.timer = setInterval(() => {
      if (document.hidden || !this.el.isConnected) return;
      tick++;
      if (tick % 36 === 0) this.sync();
      else if (tick % (this.svn ? 6 : 2) === 0 && !this.busy) this.refresh(true);
      else this.renderStatusBar();
    }, 5000);
  }

  // Asks the server for its new commits and branches (git fetch: none of
  // your files change), then reads git again. Quiet: it does not block the
  // other buttons or write to Output; a failure (no network, no access)
  // shows in the status bar, not as an error.
  async sync() {
    if (this.fetching || this.busy) return;
    this.fetching = true;
    this.fetchStarted = new Date();
    this.renderToolbar();
    this.renderStatusBar();
    this.renderOutput();
    const r = await window.deck.git.fetch(this.cwd).catch(err => ({ error: String(err?.message || err) }));
    this.fetching = false;
    this.renderOutput();
    if (r?.error) this.fetchError = r.error.trim().split('\n').filter(Boolean).slice(-2).join(' ');
    else { this.fetchError = ''; this.fetchedAt = Date.now(); }
    this.dirty = true;
    await this.refresh(true);
    this.renderToolbar();
  }

  close() { clearInterval(this.timer); this.timer = null; }

  // An SVN working copy (src/svnpanel.js answers for it): some words and
  // the pace differ.
  get svn() { return this.status?.vcs === 'svn'; }

  outputKey() { return this.status?.root || this.cwd; }

  async refresh(quiet = false) {
    // Only the newest read counts: an older one that finishes later (one
    // started before Branch | All was switched) is dropped.
    const seq = (this.readSeq = (this.readSeq || 0) + 1);
    const [st, log] = await Promise.all([window.deck.git.status(this.cwd), window.deck.git.log(this.cwd, { all: this.logAll })]);
    if (seq !== this.readSeq) return;
    if (st?.error) { if (!quiet) { this.error = st.error; this.render(); } return; }
    this.readAt = Date.now();
    // A quiet read that found nothing new draws only the status bar, so the
    // diff, the menu and your typing in the message box stay as they are.
    const sig = JSON.stringify([st, log]);
    if (quiet && sig === this.sig && !this.dirty) { this.renderStatusBar(); return; }
    this.sig = sig;
    this.dirty = false;
    this.setStatus(st);
    if (Array.isArray(log)) this.log = log;
    this.render();
  }

  setStatus(st) {
    this.status = st;
    const paths = new Set(st.files.map(f => f.path));
    if (this.ticked) for (const p of [...this.ticked]) if (!paths.has(p)) this.ticked.delete(p);
    if (this.preview?.file && !paths.has(this.preview.file)) this.preview = null;
    if (this.folder && !st.files.some(f => inFolder(f.path, this.folder))) this.folder = null;
    this.onStatus?.(st);
  }

  isTicked(f) { return this.ticked ? this.ticked.has(f.path) : f.kind !== 'conflict'; }
  tickedPaths() { return (this.status?.files || []).filter(f => this.isTicked(f)).map(f => f.path); }
  // The files Changes lists: in the picked folder, matching the filter, in
  // the chosen order (by status: conflicts, changed, new, deleted, renamed;
  // then by path).
  shownFiles() {
    const order = { conflict: 0, mod: 1, new: 2, del: 3, ren: 4 };
    const files = (this.status?.files || []).filter(f => (this.folder === null || inFolder(f.path, this.folder)) && (!this.filter || f.path.toLowerCase().includes(this.filter)));
    return files.sort((a, b) => (this.sort === 'status' ? (order[a.kind] ?? 9) - (order[b.kind] ?? 9) : 0) || a.path.localeCompare(b.path));
  }

  // Runs one command (label: its name in Output, busy: what shows while it
  // runs); the result is the new status (with .log), or { error, log }.
  async run(label, busy, fn, done) {
    if (this.busy) return;
    this.busy = busy;
    this.error = '';
    this.render();
    // In Output at once, as running; it becomes ✓ or ✗ when it ends.
    const entry = { at: new Date(), label, busy, running: true, ok: true, error: '', steps: [] };
    GIT_OUTPUT.set(this.outputKey(), [...(GIT_OUTPUT.get(this.outputKey()) || []), entry].slice(-60));
    this.renderOutput();
    const r = await fn().catch(err => ({ error: String(err?.message || err) }));
    this.busy = '';
    Object.assign(entry, { running: false, ok: !r?.error, error: r?.error || '', steps: r?.log || [], took: Date.now() - entry.at });
    if (r?.error) this.error = r.error;
    else if (r?.files) this.setStatus(r);
    done?.(r);
    this.dirty = true;
    await this.refresh(true);
  }

  // ---------- drawing ----------

  render() {
    this.renderToolbar();
    this.msgBox.replaceChildren();
    if (this.error) {
      const m = el('div', 'git-error');
      m.append(el('pre', null, this.error));
      const x = el('button', 'git-error-close', '×');
      x.type = 'button';
      x.title = 'Hide';
      x.onclick = () => { this.error = ''; this.render(); };
      m.append(x);
      this.msgBox.append(m);
    }
    this.renderStatusBar();
    if (!this.status) { this.fileList.replaceChildren(el('div', 'git-note', 'Reading…')); return; }
    this.renderWorkingCopy();
    this.renderChanges();
    this.renderPreview();
    this.renderCommits();
    this.renderOutput();
  }

  button(label, cls, onclick, title) {
    const b = el('button', 'git-btn' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    b.innerHTML = label;
    if (title) b.title = title;
    b.disabled = !!this.busy;
    b.onclick = e => { e.stopPropagation(); onclick(b); };
    return b;
  }

  // A toolbar button: its icon over its label, with a count badge.
  tool(icon, label, onclick, { title = '', badge = 0, disabled = false, hot = false } = {}) {
    const b = el('button', 'git-tool' + (hot ? ' hot' : ''));
    b.type = 'button';
    b.innerHTML = GIT_TOOL_ICON[icon];
    b.append(el('span', 'git-tool-label', label));
    if (badge) b.append(el('span', 'git-tool-badge', String(badge)));
    b.title = title;
    b.disabled = !!this.busy || disabled;
    b.onclick = e => { e.stopPropagation(); onclick(b); };
    return b;
  }

  renderToolbar() {
    const st = this.status;
    const ticked = this.tickedPaths().length;
    const sep = () => el('span', 'git-tool-sep');
    this.toolbar.replaceChildren(
      this.tool('pull', 'Pull', () => this.run('Pull', 'Pulling…', () => window.deck.git.pull(this.cwd)), {
        badge: st?.behind || 0, hot: !!st?.behind,
        title: this.svn
          ? (st?.behind ? `Get the ${st.behind} new revision${st.behind === 1 ? '' : 's'} from the server (svn update)` : 'Get new revisions from the server (svn update)')
          : st?.behind ? `Get the ${st.behind} new commit${st.behind === 1 ? '' : 's'} from ${st.upstream}` : 'Get new commits from the server',
      }),
      // Commit records the ticked files (with the message under the list):
      // on your computer for git, on the server for SVN (no local commits).
      this.tool('commit', 'Commit', () => (this.message.value.trim() ? this.commit() : this.message.focus()), {
        badge: ticked, hot: !!ticked, disabled: !ticked,
        title: !ticked ? 'Nothing to commit: tick changed files and write a message'
          : !this.message.value.trim() ? `Write the message under the list, then Commit the ${ticked} ticked file${ticked === 1 ? '' : 's'}`
          : this.svn ? `Commit the ${ticked} ticked file${ticked === 1 ? '' : 's'} to the server`
          : `Commit the ${ticked} ticked file${ticked === 1 ? '' : 's'} on your computer (Push sends them)`,
      }),
      // Push opens the list of commits it would send, and where; SVN has no
      // Push (its Commit sends at once).
      ...(this.svn ? [] : [this.tool('push', 'Push', b => this.pushView(b), {
        badge: st?.own || st?.ahead || 0,
        hot: !!st?.ahead || !!(st && !st.upstream && st.head),
        disabled: !!st?.upstream && !st?.ahead,
        title: st?.upstream ? (st.ahead ? `See ${this.aheadText()}, then send them to ${st.upstream}` : 'Nothing to push: the server has all your commits')
          : 'Send this branch to the server (origin)',
      })]),
      // Laid out as TactileSVN's: Update and Commit | Merge, Switch, Branch
      // | Revert | Sync (here Pull and Push | … | Refresh).
      sep(),
      st?.merging
        ? this.tool('abort', 'Abort merge', () => this.abortMerge(), { hot: true, title: `Stop merging ${st.merging.from}: everything goes back to how it was before the merge` })
        : this.tool('merge', 'Merge', b => this.branchMenu(b, false, true), { title: `Merge another branch into ${st?.branch || 'this one'}` }),
      this.tool('switch', 'Switch', b => this.branchMenu(b), { title: 'Switch to another branch' }),
      this.tool('branch', 'Branch', b => this.branchMenu(b, true), { title: this.svn ? 'Make a new branch on the server from this one, and switch this folder to it' : 'Make a new branch from here' }),
      sep(),
      this.tool('revert', 'Revert', () => this.revertTicked(), {
        disabled: !ticked, title: ticked ? `Throw away the changes of the ${ticked} ticked file${ticked === 1 ? '' : 's'}` : 'Nothing ticked to revert',
      }),
      sep(),
    );
    const refresh = this.tool('refresh', 'Refresh', () => { this.dirty = true; this.refresh(); this.sync(); }, { title: this.svn ? 'Ask the server for new revisions (none of your files change) and read SVN again' : 'Ask the server for new commits (fetch: none of your files change) and read git again' });
    refresh.disabled = !!this.busy || this.fetching;
    this.toolbar.append(refresh);
    const right = el('div', 'git-toolbar-right');
    if (this.busy || this.fetching) right.append(el('span', 'git-busy', this.busy || 'Asking the server…'));
    this.toolbar.append(right);
  }

  // The commits to push in words: your own, then what merges brought in
  // ("your 1 commit, with the 46 commits it merged from main").
  aheadText() {
    const st = this.status;
    const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
    if (!st?.own) return `your ${n(st?.ahead || 0, 'commit')}`;
    const merged = st.merged.map(m => `${n(m.count, 'commit')} from ${m.from}`).join(' and ');
    return `your ${n(st.own, 'commit')}${merged ? `, with the ${merged} ${st.own === 1 ? 'it' : 'they'} merged in` : ''}`;
  }

  // The Push view, under the Push button: where the commits go (the server
  // branch), then every commit that goes: your own, then each merged
  // branch's (saying when the server already has them), and Push / Cancel.
  // A click on a commit shows its diff in Diff.
  async pushView(anchor) {
    document.querySelector('.git-menu')?.remove();
    const view = el('div', 'git-menu git-push-view');
    const body = el('div', 'git-push-body');
    body.append(el('div', 'git-note', 'Reading the commits to push…'));
    view.append(body);
    document.body.append(view);
    const r = anchor.getBoundingClientRect();
    view.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 500))}px`;
    view.style.top = `${r.bottom + 6}px`;
    const close = () => { view.remove(); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc, true); };
    const away = e => { if (!view.contains(e.target)) close(); };
    const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc, true);
    const out = await window.deck.git.outgoing(this.cwd);
    if (!view.isConnected) return;
    body.replaceChildren();
    if (out?.error) { body.append(el('div', 'git-note', out.error)); return; }
    const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
    const total = out.own.length + out.merged.reduce((s, m) => s + m.commits.length, 0);
    // Where to.
    const to = el('div', 'git-push-to');
    to.append(el('span', null, 'Push to'), el('span', 'git-push-target', `${out.remote}/${out.target}`));
    if (out.newBranch) to.append(el('span', 'git-menu-tag', 'new on the server'));
    body.append(to);
    if (out.behind) body.append(el('div', 'git-warn', `The server has ${n(out.behind, 'new commit')} on ${out.target} that you do not have: the push will be refused. Pull first.`));
    const row = c => {
      const item = el('button', 'git-push-commit' + (c.merge ? ' merge' : ''));
      item.type = 'button';
      item.append(el('span', 'git-push-hash', c.short), el('span', 'git-push-subject', c.subject), el('span', 'git-meta', `${c.author} · ${c.when.replace(/ ago$/, '')}`));
      item.title = `${c.subject}\n${c.hash}\n${c.author}, ${c.when}\nClick: show its changes in Diff`;
      item.onclick = () => { this.preview = { commit: c.hash }; this.render(); };
      return item;
    };
    const group = (title, note, commits, cap = 40) => {
      const g = el('div', 'git-push-group');
      const head = el('div', 'git-menu-group');
      head.append(el('span', null, title));
      if (note) head.append(el('span', 'git-push-note', note));
      g.append(head);
      for (const c of commits.slice(0, cap)) g.append(row(c));
      if (commits.length > cap) {
        const more = el('button', 'git-push-more', `Show ${commits.length - cap} more`);
        more.type = 'button';
        more.onclick = () => { more.remove(); for (const c of commits.slice(cap)) g.append(row(c)); };
        g.append(more);
      }
      return g;
    };
    if (out.own.length) body.append(group(`Your commits · ${out.own.length}`, '', out.own));
    for (const m of out.merged) {
      const all = m.onServer === m.commits.length;
      body.append(group(`From ${m.from}, merged in · ${m.commits.length}`,
        all ? `already on the server in ${m.from}: they only join ${out.target}` : m.onServer ? `${m.onServer} already on the server` : 'new to the server', m.commits, 15));
    }
    if (!total) body.append(el('div', 'git-note', out.newBranch ? `No new commits: this only makes ${out.target} on the server, at your current commit.` : 'Nothing to push: the server has all your commits.'));
    // Push / Cancel.
    const foot = el('div', 'git-push-foot');
    const go = this.button(total ? `Push ${n(total, 'commit')}` : out.newBranch ? 'Make the branch' : 'Push', 'primary', () => {
      close();
      this.run(`Push to ${out.remote}/${out.target}`, 'Pushing…', () => window.deck.git.push(this.cwd));
    }, `Send to ${out.remote}/${out.target}`);
    go.disabled = !!this.busy || (!total && !out.newBranch);
    foot.append(this.button('Cancel', '', close), go);
    view.append(foot);
    go.focus();
  }

  // ---------- the status bar ----------

  renderStatusBar() {
    const st = this.status;
    const bar = this.statusBar;
    bar.replaceChildren();
    if (!st) { bar.append(el('span', 'git-sb-dim', 'Reading…')); return; }
    const repo = el('span', 'git-sb-repo', st.root.split(/[\\/]/).pop());
    const branch = el('span', 'git-sb-branch');
    branch.innerHTML = GIT_ICON;
    branch.append(st.branch || '(none)');
    const conflicts = st.files.filter(f => f.kind === 'conflict').length;
    const changes = el('span', 'git-sb-changes', `${st.files.length} change${st.files.length === 1 ? '' : 's'} · ${conflicts} conflict${conflicts === 1 ? '' : 's'}`);
    if (conflicts) changes.classList.add('bad');
    bar.append(repo, el('span', 'git-sb-sep'), branch);
    if (st.head) bar.append(el('span', 'git-sb-head', st.head));
    bar.append(changes);
    if (st.ahead || st.behind) {
      const up = st.own ? `↑${st.own}${st.merged.map(m => ` +${m.count} from ${m.from}`).join('')}` : st.ahead ? '↑' + st.ahead : '';
      const sync = el('span', 'git-sb-sync', `${up}${up && st.behind ? ' ' : ''}${st.behind ? '↓' + st.behind : ''}`);
      sync.title = [st.ahead && `To push: ${this.aheadText()}`, st.behind && `To pull: ${st.behind} new commit${st.behind === 1 ? '' : 's'} from ${st.upstream}`].filter(Boolean).join('\n');
      bar.append(sync);
    }
    // When the server was last asked (the counts to pull are as of then).
    const ago = this.fetchedAt ? Math.max(0, Math.round((Date.now() - this.fetchedAt) / 1000)) : null;
    const when = ago == null ? '' : ago < 5 ? 'just now' : ago < 60 ? `${ago} seconds ago` : `${Math.round(ago / 60)} min ago`;
    const synced = el('span', 'git-sb-read' + (this.fetchError && !this.fetching ? ' bad' : ''),
      this.fetching ? 'asking the server…' : this.fetchError ? `server not reached${when ? ` · last sync ${when}` : ''}` : when ? `last sync ${when}` : '');
    synced.title = this.fetchError ? `${this.svn ? 'Asking the server' : 'git fetch'} failed: ${this.fetchError}\nPull and Push counts may be out of date. Refresh tries again.` : 'When the server was last asked for new commits (every 3 minutes while this is open, and on Refresh)';
    bar.append(synced);
  }

  // ---------- Working copy ----------

  // The repository, then its folders with changes as a tree: each folder
  // with how many changed files it holds (its subfolders' too). A click
  // shows only that folder's files in Changes; the arrow folds it.
  renderWorkingCopy() {
    const st = this.status;
    const body = this.wc.body;
    const scroll = body.scrollTop;
    body.replaceChildren();
    const tree = { name: '', path: '', count: 0, kids: new Map() };
    for (const f of st.files) {
      tree.count++;
      let node = tree;
      for (const part of dirOf(f.path).split('/').filter(Boolean)) {
        const p = node.path ? `${node.path}/${part}` : part;
        if (!node.kids.has(part)) node.kids.set(part, { name: part, path: p, count: 0, kids: new Map() });
        node = node.kids.get(part);
        node.count++;
      }
    }
    // A folder whose only content is one folder shows as one line (a/b/c).
    const squash = node => {
      for (const [k, kid] of [...node.kids]) {
        let n = kid;
        while (n.kids.size === 1 && n.count === [...n.kids.values()][0].count) {
          const only = [...n.kids.values()][0];
          n = { ...only, name: `${n.name}/${only.name}` };
        }
        node.kids.set(k, n);
        squash(n);
      }
    };
    squash(tree);
    const row = (node, depth, isRoot = false) => {
      const b = el('button', 'git-tree-row' + ((isRoot ? this.folder === null : this.folder === node.path) ? ' on' : ''));
      b.type = 'button';
      b.style.paddingLeft = `${6 + depth * 14}px`;
      const open = !this.collapsed.has(node.path);
      const arrow = el('span', 'git-tree-arrow' + (node.kids.size ? '' : ' none'), node.kids.size ? (open ? '▾' : '▸') : '');
      if (node.kids.size) arrow.onclick = e => { e.stopPropagation(); if (open) this.collapsed.add(node.path); else this.collapsed.delete(node.path); this.render(); };
      const icon = el('span', 'git-tree-icon');
      icon.innerHTML = GIT_TOOL_ICON.folder;
      const name = el('span', 'git-tree-name', isRoot ? st.root.split(/[\\/]/).pop() : node.name);
      b.append(arrow, icon, name);
      if (isRoot) b.append(el('span', 'git-tree-branch', st.branch || ''));
      if (node.count) b.append(el('span', 'git-tree-n', String(node.count)));
      b.title = isRoot ? `${st.root}\nShow the changes of every folder` : `Show only the changes in ${node.path}`;
      b.onclick = () => { this.folder = isRoot ? null : (this.folder === node.path ? null : node.path); this.render(); };
      body.append(b);
      if (!open) return;
      for (const kid of [...node.kids.values()].sort((x, y) => x.name.localeCompare(y.name))) row(kid, depth + 1);
    };
    row(tree, 0, true);
    if (!st.files.length) body.append(el('div', 'git-note', 'No changes.'));
    body.scrollTop = scroll;
  }

  // ---------- Changes ----------

  renderChanges() {
    const files = this.shownFiles();
    const all = this.status.files;
    const ticked = files.filter(f => this.isTicked(f)).length;
    this.tickAll.checked = files.length > 0 && ticked === files.length;
    this.tickAll.indeterminate = ticked > 0 && ticked < files.length;
    this.tickAll.classList.toggle('hidden', !files.length);
    this.changeCount.textContent = files.length === all.length ? String(all.length) : `${files.length} of ${all.length}`;
    this.sortBtn.textContent = this.sort === 'status' ? 'Status ▲' : 'Path ▲';
    this.sortBtn.title = this.sort === 'status' ? 'Listed by status (changed, new, deleted…), then path. Click to list by path' : 'Listed by path. Click to list by status';
    // The list (its scroll position stays when it draws again).
    const scroll = this.fileList.scrollTop;
    this.fileList.replaceChildren();
    const conflicts = all.filter(f => f.kind === 'conflict');
    const merging = this.status.merging;
    if (merging) {
      this.fileList.append(el('div', 'git-warn', conflicts.length
        ? `Merging ${merging.from}: ${conflicts.length} file${conflicts.length === 1 ? ' has' : 's have'} a conflict (!). Fix ${conflicts.length === 1 ? 'it' : 'them'} (or ask an agent to), tick every file, then Commit finishes the merge. Abort merge goes back to before it.`
        : `Merging ${merging.from}: no conflicts left. Tick the files and Commit to finish the merge.`));
      // git's own message for the merge commit, until you write another.
      if (!this.message.value.trim() && merging.message) { this.message.value = merging.message; this.renderToolbar(); }
    } else if (conflicts.length) this.fileList.append(el('div', 'git-warn', `${conflicts.length} file${conflicts.length === 1 ? ' has' : 's have'} a merge conflict. Fix ${conflicts.length === 1 ? 'it' : 'them'} (or ask an agent to), then tick and commit.`));
    for (const f of files.slice(0, 400)) this.fileList.append(this.fileRow(f));
    if (files.length > 400) this.fileList.append(el('div', 'git-note', `${files.length - 400} more files not listed: pick a folder in Working copy.`));
    if (!all.length) this.fileList.append(el('div', 'git-note center', 'Nothing to commit: your files are the same as the last commit.'));
    else if (!files.length) this.fileList.append(el('div', 'git-note', 'No changed file matches.'));
    this.fileList.scrollTop = scroll;
    // The commit box.
    this.commitArea.replaceChildren();
    this.commitArea.classList.toggle('hidden', !all.length);
    if (all.length) {
      const row = el('div', 'git-commit-row');
      this.commitBtn = this.button('', 'primary', () => this.commit(), 'Commit the ticked files (⌘/Ctrl+Enter)');
      row.append(this.button('✦ Write', 'small', () => this.writeMessage(), 'Haiku writes a message from the ticked files\' diff'), this.commitBtn);
      this.commitArea.append(this.message, row);
      this.renderCommitButton();
    }
  }

  fileRow(f) {
    const row = el('div', 'git-file' + (this.preview?.file === f.path ? ' open' : ''));
    const tick = document.createElement('input');
    tick.type = 'checkbox';
    tick.checked = this.isTicked(f);
    tick.onclick = e => e.stopPropagation();
    tick.onchange = () => {
      if (!this.ticked) this.ticked = new Set(this.status.files.filter(x => this.isTicked(x)).map(x => x.path));
      if (tick.checked) this.ticked.add(f.path); else this.ticked.delete(f.path);
      this.render();
    };
    const [letter, word] = GIT_KIND[f.kind] || GIT_KIND.mod;
    const kind = el('span', `git-kind k-${f.kind}`, letter);
    kind.title = word + (f.from ? `, from ${f.from}` : '');
    const slash = f.path.lastIndexOf('/');
    const name = el('span', 'git-name', f.path.slice(slash + 1));
    const dir = el('span', 'git-dir', slash >= 0 ? ltr(f.path.slice(0, slash)) : '');
    const undo = this.button('↶', 'git-undo', () => this.discard(f), f.untracked || f.kind === 'new' ? 'Throw this new file away (it goes to the Trash)' : 'Throw away the changes of this file');
    row.append(tick, kind, name, dir, undo);
    row.title = f.path + (f.from ? `\n(renamed from ${f.from})` : '');
    row.onclick = () => { this.preview = this.preview?.file === f.path ? null : { file: f.path }; this.render(); };
    return row;
  }

  // Diff (right): a file's diff or a commit's changes. It reads
  // again only when what it shows changed.
  renderPreview() {
    const p = this.preview;
    const key = p ? JSON.stringify(p) + (p.commit ? '' : this.sig) : `none:${!!this.status?.files.length}`;
    if (key === this.previewKey && this.diff.body.children.length) return;
    this.previewKey = key;
    const { title, tools, body } = this.diff;
    tools.replaceChildren();
    this.diff.head.querySelector('.git-preview-title')?.remove();
    if (!p) {
      title.textContent = 'Diff';
      body.dataset.what = '';
      body.replaceChildren(el('div', 'git-note center', this.status?.files.length ? 'Click a file to see its diff.' : 'Click a commit to see what it changed.'));
      return;
    }
    const close = el('button', 'git-preview-close', '×');
    close.type = 'button';
    close.title = 'Close the diff';
    close.onclick = () => { this.preview = null; this.render(); };
    const slot = el('div', 'git-preview-body');
    slot.append(el('div', 'git-note', 'Reading…'));
    const scroll = body.querySelector('.git-preview-body')?.scrollTop || 0;
    const same = body.dataset.what === (p.file || p.commit);
    body.dataset.what = p.file || p.commit;
    const done = node => { slot.replaceChildren(node); if (same) slot.scrollTop = scroll; };
    title.textContent = p.commit ? 'Commit' : 'Diff';
    const name = el('span', 'git-preview-title');
    if (p.file) {
      const slash = p.file.lastIndexOf('/');
      name.append(el('b', null, p.file.slice(slash + 1)), el('span', 'git-dir', slash >= 0 ? ' ' + ltr(p.file.slice(0, slash)) : ''));
      name.title = p.file;
      window.deck.git.diff(this.cwd, [p.file]).then(text => {
        if (text?.error) return done(el('div', 'git-note', text.error));
        const file = parseUnifiedDiff(text || '')[0];
        done(file ? renderDiff(file, { maxLines: 2000 }) : el('div', 'git-note', 'No text changes (a binary file, or only its mode changed).'));
      });
    } else if (p.commit) {
      const c = this.log.find(x => x.hash === p.commit);
      name.append(el('span', 'git-hash', p.commit.slice(0, 7)), ` ${c?.subject || ''}`);
      name.title = `${p.commit}\n${c?.author || ''} · ${c?.when || ''}\n${c?.subject || ''}`;
      window.deck.git.show(this.cwd, p.commit).then(text => {
        if (text?.error) return done(el('div', 'git-note', text.error));
        const parsed = pairMoves(parseUnifiedDiff(text || ''));
        done(parsed.length ? diffList(parsed) : el('div', 'git-note', 'No text changes.'));
      });
    }
    tools.append(close);
    this.diff.title.after(name);
    body.replaceChildren(slot);
  }

  discard(f) {
    const isNew = f.untracked || f.kind === 'new';
    if (!confirm(isNew ? `Throw away the new file ${f.path}?\nIt goes to the Trash.` : `Throw away your changes to ${f.path}?\nThis cannot be undone.`)) return;
    this.run(`Discard ${f.path}`, 'Throwing away…', () => window.deck.git.discard(this.cwd, [f.path]));
  }

  // Revert in the toolbar: the ticked files' changes, after you confirm.
  // Abort merge in the toolbar (while a merge waits for its conflicts).
  abortMerge() {
    const m = this.status?.merging;
    if (!m || !confirm(`Stop merging ${m.from}?\n\nEverything goes back to how it was before the merge, conflict fixes included.`)) return;
    this.run(`Abort merge of ${m.from}`, 'Aborting the merge…', () => window.deck.git.abortMerge(this.cwd), r => { if (!r?.error) this.message.value = ''; });
  }

  revertTicked() {
    const files = (this.status?.files || []).filter(f => this.isTicked(f));
    if (!files.length) return;
    const added = files.filter(f => f.untracked || f.kind === 'new').length;
    const list = files.slice(0, 12).map(f => '  ' + f.path).join('\n') + (files.length > 12 ? `\n  and ${files.length - 12} more` : '');
    if (!confirm(`Throw away the changes of ${files.length} file${files.length === 1 ? '' : 's'}?\n\n${list}\n\n${added ? `${added} new file${added === 1 ? '' : 's'} go${added === 1 ? 'es' : ''} to the Trash; the other changes cannot be undone.` : 'This cannot be undone.'}`)) return;
    this.run(`Revert ${files.length} file${files.length === 1 ? '' : 's'}`, 'Reverting…', () => window.deck.git.discard(this.cwd, files.map(f => f.path)), r => { if (!r?.error) this.ticked = null; });
  }

  renderCommitButton() {
    if (!this.commitBtn) return;
    const n = this.tickedPaths().length;
    this.commitBtn.textContent = `Commit ${n} file${n === 1 ? '' : 's'}`;
    this.commitBtn.disabled = !!this.busy || !n || !this.message.value.trim();
  }

  async writeMessage() {
    const files = this.tickedPaths();
    if (!files.length) { this.error = 'Tick at least one file.'; this.render(); return; }
    this.busy = 'Writing a message…';
    this.render();
    const r = await window.deck.git.message(this.cwd, files);
    this.busy = '';
    if (r?.error) this.error = r.error;
    else this.message.value = r;
    this.render();
  }

  commit() {
    const files = this.tickedPaths();
    const msg = this.message.value.trim();
    if (!files.length || !msg || this.busy) return;
    // Git commits on your computer only (Push sends it); SVN's commit goes
    // to the server.
    this.run(`Commit ${files.length} file${files.length === 1 ? '' : 's'}`, 'Committing…', () => window.deck.git.commit(this.cwd, files, msg, false), r => {
      if (!r?.error) { this.message.value = ''; this.ticked = null; window.uiSound?.('success'); }
    });
  }

  // ---------- Recent commits ----------

  // By day ("Today · Thu 3 Dec"), newest first: the hash, the author, the
  // message and how long ago; ↑ marks the ones not pushed yet. Branch | All
  // (like TactileSVN): this branch's commits, or every branch's, with a
  // column for the branch each one is on.
  renderCommits() {
    const body = this.commits.body;
    const scroll = body.scrollTop;
    body.replaceChildren();
    body.classList.toggle('all', this.logAll);
    const local = this.log.filter(c => !c.pushed).length;
    const toggle = el('div', 'git-seg');
    for (const [label, all] of [['Branch', false], ['All', true]]) {
      const b = el('button', all === this.logAll ? 'on' : '', label);
      b.type = 'button';
      b.title = all ? 'The commits of every branch (yours and the server\'s), with the branch of each' : `The commits of ${this.status.branch || 'this branch'}`;
      b.onclick = () => { if (this.logAll === all) return; this.logAll = all; this.dirty = true; this.refresh(); };
      toggle.append(b);
    }
    this.commits.tools.replaceChildren(el('span', 'git-count', `${local && (this.status.upstream || this.logAll) ? `${local} not pushed · ` : ''}${this.log.length} commit${this.log.length === 1 ? '' : 's'}`), toggle);
    let day = '';
    for (const c of this.log) {
      const label = dayLabel(c.at);
      if (label !== day) { day = label; body.append(el('div', 'git-day', label)); }
      const row = el('button', 'git-commit-item' + (this.preview?.commit === c.hash ? ' open' : '') + (c.pushed ? '' : ' local'));
      row.type = 'button';
      const mark = el('span', 'git-push-mark', c.pushed ? '' : '↑');
      if (!c.pushed) mark.title = 'Not pushed yet';
      row.append(mark, el('span', 'git-hash', c.hash.slice(0, 7)), el('span', 'git-author', c.author));
      if (this.logAll) {
        const branch = el('span', 'git-commit-branch' + (c.branch === this.status.branch ? ' here' : ''), c.branch || '');
        branch.title = c.branch || '';
        row.append(branch);
      }
      row.append(el('span', 'git-subject', c.subject), el('span', 'git-when', shortAgo(c.when)));
      row.title = `${c.hash}${c.branch ? ` · ${c.branch}` : ''}\n${c.author} · ${c.when}\n${c.subject}`;
      row.onclick = () => { this.preview = this.preview?.commit === c.hash ? null : { commit: c.hash }; this.render(); };
      body.append(row);
    }
    if (!this.log.length) body.append(el('div', 'git-note', 'No commits yet.'));
    body.scrollTop = scroll;
  }

  // ---------- Output ----------

  // Newest first. What runs now is at the top, with a spinner and how long
  // it has run: a command you started (it then turns ✓ or ✗ in place) and
  // the quiet check with the server (gone when it ends).
  renderOutput() {
    const body = this.output.body;
    const entries = [...(GIT_OUTPUT.get(this.outputKey()) || [])];
    if (this.fetching && this.fetchStarted) entries.push({ at: this.fetchStarted, label: this.svn ? 'Check the server for new revisions' : 'Check the server for new commits (fetch)', busy: 'Asking the server…', running: true, ok: true, steps: [] });
    const running = entries.some(e => e.running);
    const key = entries.map(e => `${+e.at}${e.running ? 'r' : e.ok ? 'o' : 'f'}`).join() + (running ? Math.floor(Date.now() / 1000) : '');
    if (body.dataset.key === key && body.children.length) return;
    const fresh = body.dataset.top !== String(entries.length ? +entries[entries.length - 1].at : 0);
    body.dataset.key = key;
    body.dataset.top = String(entries.length ? +entries[entries.length - 1].at : 0);
    const scroll = body.scrollTop;
    body.replaceChildren();
    if (!entries.length) { body.append(el('div', 'git-note', `Commands you run here (commit, pull, push, …) show what ${this.svn ? 'svn' : 'git'} printed.`)); return; }
    // Each command is one line (✓, ✗ or running, what it was, when); the
    // arrow opens its details: the commands it ran and what they printed.
    for (const e of entries.reverse()) body.append(this.outputEntry(e));
    body.scrollTop = fresh ? 0 : scroll;
    // While something runs, its time counts up.
    clearTimeout(this.outputTimer);
    if (running) this.outputTimer = setTimeout(() => { if (this.el.isConnected) this.renderOutput(); }, 1000);
  }

  outputEntry(e) {
    const item = el('div', 'git-out' + (e.running ? ' running' : e.ok ? '' : ' failed') + (e.open ? ' open' : ''));
    const head = el('button', 'git-out-head');
    head.type = 'button';
    const details = !e.running && (e.steps.length || (!e.ok && e.error));
    const secs = s => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
    const label = el('span', 'git-out-label', e.label);
    if (e.running) label.append(el('span', 'git-out-state', ` ${e.busy || 'Running…'} ${secs(Math.round((Date.now() - e.at) / 1000))}`));
    else if (e.took >= 1000) label.append(el('span', 'git-out-state', ` ${secs(Math.round(e.took / 1000))}`));
    head.append(el('span', 'git-out-arrow', details ? '▸' : ''), el('span', 'git-out-mark', e.running ? '◌' : e.ok ? '✓' : '✗'), label,
      el('span', 'git-out-time', e.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })));
    item.append(head);
    if (e.running) head.title = 'Running now';
    if (!details) return item;
    head.title = e.open ? 'Hide the details' : `Show the ${this.svn ? 'svn' : 'git'} commands it ran and what they printed`;
    const more = el('div', 'git-out-details');
    for (const s of e.steps) {
      more.append(el('div', 'git-out-cmd' + (s.ok ? '' : ' failed'), /^(git|svn) /.test(s.cmd) ? '$ ' + s.cmd : s.cmd));
      if (s.out) more.append(el('pre', 'git-out-text', s.out));
    }
    if (!e.ok && !e.steps.some(s => !s.ok)) more.append(el('pre', 'git-out-text', e.error));
    item.append(more);
    head.onclick = () => { e.open = !e.open; item.replaceWith(this.outputEntry(e)); };
    return item;
  }

  // ---------- branches ----------

  // The branches: a filter box, then local branches (the current one first)
  // and the server's other branches. Enter on a name no branch has makes it.
  // make: opened by Branch, to make a new branch (the box asks for its name).
  // merge: opened by Merge: a click merges that branch into this one.
  async branchMenu(anchor, make = false, merge = false) {
    document.querySelector('.git-menu')?.remove();
    const menu = el('div', 'git-menu');
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = make ? 'New branch name (Enter makes it)…' : merge ? `Merge which branch into ${this.status?.branch || 'this one'}?` : 'Find or make a branch…';
    const list = el('div', 'git-menu-list');
    menu.append(search, list);
    // Branch: say up front which branch the new one starts from.
    if (make) {
      const from = el('div', 'git-menu-from');
      from.append(el('span', null, 'New branch from'), el('span', 'git-menu-from-name', this.status?.branch || 'this commit'));
      menu.prepend(from);
    }
    document.body.append(menu);
    const r = anchor.getBoundingClientRect();
    menu.style.left = `${Math.min(r.left, innerWidth - 340)}px`;
    menu.style.top = `${r.bottom + 6}px`;
    const close = () => { menu.remove(); document.removeEventListener('pointerdown', away, true); };
    const away = e => { if (!menu.contains(e.target)) close(); };
    document.addEventListener('pointerdown', away, true);
    list.append(el('div', 'git-note', 'Reading the branches…'));
    search.focus();
    const branches = await window.deck.git.branches(this.cwd);
    if (branches?.error) { list.replaceChildren(el('div', 'git-note', branches.error)); return; }
    const pick = (name, create) => {
      close();
      if (merge) {
        const into = this.status?.branch || 'this branch';
        if (!confirm(this.svn
          ? `Merge ${name} into ${into}?\n\nSVN brings its changes into this folder (nothing is sent yet; the folder must have no changes). Check them, fix any conflicts, then Commit sends the merge, or Abort merge.`
          : `Merge ${name} into ${into}?\n\nWith no conflicts git makes the merge commit at once (Push sends it). With conflicts it stops: fix them, then Commit (and Push), or Abort merge.`)) return;
        this.run(`Merge ${name} into ${into}`, `Merging ${name}…`, () => window.deck.git.merge(this.cwd, name));
        return;
      }
      if (create && !/^[\w./-]+$/.test(name)) { this.error = 'A branch name can have letters, digits, "-", "_", "." and "/" only.'; this.render(); return; }
      this.run(create ? `New branch ${name}` : `Switch to ${name}`, create ? `Getting the newest commits, then making ${name}…` : `Switching to ${name}…`, () => window.deck.git.switchTo(this.cwd, name, create));
    };
    const draw = () => {
      const q = search.value.trim();
      const ql = q.toLowerCase();
      // Merging into the current branch, so it is not offered.
      const found = branches.filter(b => !(merge && b.current) && (!q || b.name.toLowerCase().includes(ql) || (b.author || '').toLowerCase().includes(ql)));
      list.replaceChildren();
      const taken = branches.find(b => b.name === q || b.name.replace(/^[^/]+\//, '') === q);
      if (q && !merge && !taken) {
        const make = el('button', 'git-menu-item make');
        make.type = 'button';
        make.append(el('span', null, `+ Make "${q}"`), el('span', 'git-meta', `from ${this.status?.branch || 'here'}`));
        make.onclick = () => pick(q, true);
        list.append(make);
      }
      // Branch only names a new branch: no list to pick from.
      if (make) {
        if (!q) list.append(el('div', 'git-note', this.svn
          ? `Type a name, then Enter. This folder first gets the server's newest revisions (if they clash with your changes, no branch is made), then the branch is made on the server and this folder switches to it, with your uncommitted changes.`
          : `Type a name, then Enter. ${this.status?.upstream ? `${this.status.branch} first gets the server's newest commits (if they conflict, no branch is made), then ` : ''}you switch to the new branch, and your uncommitted changes come with you.`));
        else if (taken) list.append(el('div', 'git-note', `${taken.name.replace(/^origin\//, '')} already exists. Use Switch to go to it.`));
        return;
      }
      // Grouped by person (who made each branch's newest commit): yours
      // first, then the others in order of their most recent branch. The
      // current branch leads its group; server-only ones are tagged.
      // Shared branches (master, main, develop, dev, SVN's trunk) belong to
      // no one, so they come first, above the people, with no name over them.
      const top = found.filter(b => /^(origin\/)?(master|main|develop|dev|trunk)$/.test(b.name));
      const groups = new Map(top.length ? [['\u0001top', top]] : []);
      for (const b of found) {
        if (top.includes(b)) continue;
        const key = b.mine ? '\u0000me' : (b.author || 'Unknown');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(b);
      }
      const rank = k => k === '\u0001top' ? 2 : k === '\u0000me' ? 1 : 0;
      const order = [...groups.keys()].sort((a, b) => rank(b) - rank(a));
      let left = 80;
      for (const key of order) {
        if (left <= 0) break;
        const items = groups.get(key).sort((a, b) => b.current - a.current).slice(0, left);
        left -= items.length;
        if (key !== '\u0001top') list.append(el('div', 'git-menu-group', key === '\u0000me' ? 'Yours' : key));
        for (const b of items) {
          const item = el('button', 'git-menu-item' + (b.current ? ' current' : ''));
          item.type = 'button';
          // "origin/" is noise; the server tag says where it lives.
          const label = b.remote ? b.name.replace(/^origin\//, '') : b.name;
          item.append(el('span', 'git-menu-name', (b.current ? '● ' : '') + label));
          if (b.remote) item.append(el('span', 'git-menu-tag', 'server'));
          item.append(el('span', 'git-meta', b.when.replace(/ ago$/, '')));
          item.title = b.remote ? `${b.name}: only on the server${merge ? '' : '; picking it makes a local copy'}` : b.name;
          item.onclick = () => { if (!b.current) pick(b.name, false); else close(); };
          list.append(item);
        }
      }
      if (!list.children.length) list.replaceChildren(el('div', 'git-note', q ? 'No branch or person has that name.' : 'There are no other branches.'));
    };
    search.oninput = draw;
    search.onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Escape') close();
      if (e.key === 'Enter') list.querySelector(make ? '.git-menu-item.make' : '.git-menu-item:not(.current)')?.click();
    };
    draw();
  }
}

// Several files' diffs, one under the other: each file's name (with its
// lines added and removed), then its diff. Unity .meta files are counted,
// not shown.
function diffList(files) {
  const box = el('div', 'git-difflist');
  const meta = files.filter(f => /\.meta$/i.test(f.path));
  for (const f of files.filter(x => !/\.meta$/i.test(x.path)).slice(0, 200)) {
    const head = el('div', 'git-difflist-head');
    const add = f.lines.filter(l => l[0] === 'add').length;
    const del = f.lines.filter(l => l[0] === 'del').length;
    head.append(el('span', `git-kind k-${f.status === 'new' ? 'new' : f.status === 'del' ? 'del' : 'mod'}`, f.status === 'new' ? 'A' : f.status === 'del' ? 'D' : 'M'),
      el('span', 'git-preview-title', f.path), el('span', 'git-add', `+${add}`), el('span', 'git-del', `-${del}`));
    box.append(head, f.status === 'bin' ? el('div', 'git-note', 'Binary file') : renderDiff(f, { maxLines: 800 }));
  }
  if (meta.length) box.append(el('div', 'git-note', `${meta.length} .meta file${meta.length === 1 ? '' : 's'} not shown.`));
  return box;
}

// A path in a box that cuts long text at its start (direction: rtl): marks
// at both ends keep its slashes where they belong.
function ltr(text) { return '\u200E' + text + '\u200E'; }
function dirOf(p) { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); }
// A file in a folder (or in one of its subfolders); '' is the top folder.
function inFolder(p, folder) { return folder === '' ? !p.includes('/') : p.startsWith(folder + '/'); }
// "Today · Thu 3 Dec", "Yesterday · Wed 2 Dec", "Mon 30 Nov" (with the year when it is not this one).
function dayLabel(ms) {
  if (!ms) return 'Earlier';
  const d = new Date(ms);
  const now = new Date();
  const date = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return `Today · ${date}`;
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday · ${date}`;
  return date;
}
// git's "3 hours ago" as "3h" (and "2 days ago" as "2d").
function shortAgo(when) {
  const m = /^(\d+) (second|minute|hour|day|week|month|year)s? ago$/.exec(when || '');
  return m ? m[1] + { second: 's', minute: 'm', hour: 'h', day: 'd', week: 'w', month: 'mo', year: 'y' }[m[2]] : (when || '').replace(/ ago$/, '');
}
function gitEsc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
