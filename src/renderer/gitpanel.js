// The Git section of a repository on the Hub: a click on the branch name in
// the repository's header opens it under the header, above the agents
// (which move down). It is laid out like TactileSVN, in panels:
//
// - The bar: the branch (a click lists the branches: switch to one, or make
//   a new one), Fetch, Pull (with how many commits are new on the server),
//   Push (with how many of yours are not there yet) and Refresh.
// - Working copy (left): where the repository is, its branch and server
//   branch, what is to push and pull, and the folders with changes (a click
//   on one shows only its files in Changes).
// - Changes (middle): each changed file with a tick box; a click shows its
//   diff in the preview under the list, ↶ throws its changes away (after you
//   confirm; new files go to the Trash). "Review all" shows every diff as a
//   Changes card. Under it, the commit box: a message (✦ Write asks Haiku to
//   write it from the ticked files' diff) and Commit, which commits only the
//   ticked files.
// - Recent commits (right): the last commits; ↑ marks the ones not pushed
//   yet. A click shows what the commit changed, in the preview.
// - Output (bottom): each command you ran here (commit, pull, push, ...),
//   with the git commands it ran and what git printed.
//
// The commands run in the main process (src/gitpanel.js). Push and pull use
// your own git setup (credential helper or SSH key); nothing force-pushes.

const GIT_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="12" r="2.4"/><path d="M6 8.4v7.2M15.6 12H12a6 6 0 0 1-6-6"/></svg>';
const GIT_KIND = { mod: ['M', 'Changed'], new: ['A', 'New'], del: ['D', 'Deleted'], ren: ['R', 'Renamed'], conflict: ['!', 'Conflict: fix it, then commit'] };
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
    this.folder = null;       // the Working copy folder that filters Changes
    this.preview = null;      // what the preview shows: { file } | { commit } | { all }
    this.busy = '';           // what runs now ("Pushing…")
    this.error = '';
    this.log = [];
    this.el = el('div', 'git-section');
    // Clicks and drags in here are not clicks on the repository or its panels.
    for (const ev of ['click', 'pointerdown', 'dblclick']) this.el.addEventListener(ev, e => e.stopPropagation());
    this.bar = el('div', 'git-bar');
    this.msgBox = el('div', 'git-message');
    const grid = el('div', 'git-grid');
    const panel = (cls, title) => {
      const p = el('div', `git-panel ${cls}`);
      const head = el('div', 'git-panel-head');
      head.append(el('span', 'git-title', title));
      const tools = el('div', 'git-panel-tools');
      head.append(tools);
      const body = el('div', 'git-panel-body');
      p.append(head, body);
      grid.append(p);
      return { el: p, head, tools, body };
    };
    this.wc = panel('git-wc', 'Working copy');
    this.changes = panel('git-changes', 'Changes');
    this.commits = panel('git-commits', 'Recent commits');
    this.output = panel('git-output', 'Output');
    // Changes: the file list, the preview and the commit box, one under the other.
    this.fileList = el('div', 'git-files');
    this.previewBox = el('div', 'git-preview');
    this.commitArea = el('div', 'git-commit');
    this.changes.body.append(this.fileList, this.previewBox, this.commitArea);
    this.el.append(this.bar, this.msgBox, grid);
    this.message = document.createElement('textarea');
    this.message.className = 'git-commit-text';
    this.message.placeholder = 'Commit message (⌘/Ctrl+Enter commits)';
    this.message.rows = 2;
    this.message.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.commit(); }
    });
    this.message.addEventListener('input', () => this.renderCommitButton());
    const clear = this.button('Clear', 'small', () => { GIT_OUTPUT.set(this.outputKey(), []); this.renderOutput(); }, 'Empty the Output panel');
    this.output.tools.append(clear);
  }

  open() {
    this.refresh();
    clearInterval(this.timer);
    // Reads again every 10 seconds while it shows, so agents' edits appear.
    this.timer = setInterval(() => { if (!document.hidden && !this.busy && this.el.isConnected) this.refresh(true); }, 10000);
  }

  close() { clearInterval(this.timer); this.timer = null; }

  outputKey() { return this.status?.root || this.cwd; }

  async refresh(quiet = false) {
    const [st, log] = await Promise.all([window.deck.git.status(this.cwd), window.deck.git.log(this.cwd)]);
    if (st?.error) { if (!quiet) { this.error = st.error; this.render(); } return; }
    // A quiet read that found nothing new draws nothing, so the preview, the
    // menu and your typing in the message box stay as they are.
    const sig = JSON.stringify([st, log]);
    if (quiet && sig === this.sig && !this.dirty) return;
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
    if (this.folder && !st.files.some(f => dirOf(f.path) === this.folder)) this.folder = null;
    this.onStatus?.(st);
  }

  isTicked(f) { return this.ticked ? this.ticked.has(f.path) : f.kind !== 'conflict'; }
  tickedPaths() { return (this.status?.files || []).filter(f => this.isTicked(f)).map(f => f.path); }
  shownFiles() { return (this.status?.files || []).filter(f => !this.folder || dirOf(f.path) === this.folder); }

  // Runs one command (label: its name in Output, busy: what shows while it
  // runs); the result is the new status (with .log), or { error, log }.
  async run(label, busy, fn, done) {
    if (this.busy) return;
    this.busy = busy;
    this.error = '';
    this.render();
    const started = new Date();
    const r = await fn().catch(err => ({ error: String(err?.message || err) }));
    this.busy = '';
    const entries = GIT_OUTPUT.get(this.outputKey()) || [];
    entries.push({ at: started, label, ok: !r?.error, error: r?.error || '', steps: r?.log || [] });
    GIT_OUTPUT.set(this.outputKey(), entries.slice(-60));
    if (r?.error) this.error = r.error;
    else if (r?.files) this.setStatus(r);
    done?.(r);
    this.dirty = true;
    await this.refresh(true);
  }

  // ---------- drawing ----------

  render() {
    this.renderBar();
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
    if (!this.status) { this.fileList.replaceChildren(el('div', 'git-note', 'Reading git…')); return; }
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

  renderBar() {
    const st = this.status;
    this.bar.replaceChildren();
    const branch = this.button(`${GIT_ICON}<span>${gitEsc(st?.branch || '…')}</span><span class="git-caret">▾</span>`, 'git-branch', b => this.branchMenu(b), 'Switch branch, or make a new one');
    this.bar.append(branch);
    const right = el('div', 'git-bar-right');
    if (this.busy) right.append(el('span', 'git-busy', this.busy));
    right.append(
      this.button('Fetch', '', () => this.run('Fetch', 'Fetching…', () => window.deck.git.fetch(this.cwd)), 'Read the server\'s new commits and branches (changes none of your files)'),
      this.button(`Pull${st?.behind ? ` <b>↓${st.behind}</b>` : ''}`, st?.behind ? 'hot' : '', () => this.run('Pull', 'Pulling…', () => window.deck.git.pull(this.cwd)),
        st?.behind ? `Get the ${st.behind} new commit${st.behind === 1 ? '' : 's'} from ${st.upstream}` : 'Get new commits from the server'),
      this.button(`Push${st?.ahead ? ` <b>↑${st.ahead}</b>` : ''}`, st?.ahead || (st && !st.upstream) ? 'hot' : '', () => this.push(),
        st?.upstream ? (st.ahead ? `Send your ${st.ahead} commit${st.ahead === 1 ? '' : 's'} to ${st.upstream}` : 'Nothing to push') : 'Send this branch to the server (origin)'),
      this.button('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>', 'git-icon', () => { this.dirty = true; this.refresh(); }, 'Read again'));
    this.bar.append(right);
  }

  push() {
    const st = this.status;
    const what = st?.upstream ? `${st.ahead} commit${st.ahead === 1 ? '' : 's'} to ${st.upstream}` : `the branch ${st?.branch} to origin`;
    if (st?.upstream && !st.ahead) { this.error = 'Nothing to push: the server has all your commits.'; this.render(); return; }
    if (!confirm(`Push ${what}?`)) return;
    this.run('Push', 'Pushing…', () => window.deck.git.push(this.cwd));
  }

  // ---------- Working copy ----------

  renderWorkingCopy() {
    const st = this.status;
    const body = this.wc.body;
    body.replaceChildren();
    const root = el('button', 'git-wc-root');
    root.type = 'button';
    root.append(el('span', 'git-wc-name', st.root.split(/[\\/]/).pop()), el('span', 'git-wc-path', ltr(st.root)));
    root.title = `${st.root}\nShow in Finder`;
    root.onclick = () => window.deck.revealFile?.(st.root, st.root);
    body.append(root);
    const facts = el('div', 'git-facts');
    const fact = (k, v, cls = '') => { const r = el('div', 'git-fact'); r.append(el('span', 'k', k), el('span', 'v ' + cls, v)); facts.append(r); };
    fact('Branch', st.branch || '(none)');
    fact('Server', st.upstream || 'not on the server yet', st.upstream ? '' : 'dim');
    if (st.upstream) {
      fact('To push', st.ahead ? `${st.ahead} commit${st.ahead === 1 ? '' : 's'}` : 'nothing', st.ahead ? 'hot' : 'dim');
      fact('To pull', st.behind ? `${st.behind} commit${st.behind === 1 ? '' : 's'}` : 'nothing', st.behind ? 'hot' : 'dim');
    }
    const lines = el('span', 'v');
    if (st.files.length) lines.append(`${st.files.length} file${st.files.length === 1 ? '' : 's'} · `, el('span', 'git-add', `+${st.added || 0}`), ' ', el('span', 'git-del', `-${st.removed || 0}`));
    else lines.append(el('span', 'dim', 'no changes'));
    const r = el('div', 'git-fact');
    r.append(el('span', 'k', 'Changed'), lines);
    facts.append(r);
    body.append(facts);
    if (!st.files.length) return;
    // The folders with changes: a click shows only their files in Changes.
    body.append(el('div', 'git-subtitle', 'Folders'));
    const counts = new Map();
    for (const f of st.files) counts.set(dirOf(f.path), (counts.get(dirOf(f.path)) || 0) + 1);
    const tree = el('div', 'git-folders');
    const item = (label, dir, n, depthCls = '') => {
      const b = el('button', 'git-folder' + (this.folder === dir ? ' on' : '') + depthCls);
      b.type = 'button';
      b.append(el('span', 'git-folder-name', ltr(label)), el('span', 'git-folder-n', String(n)));
      b.title = dir === null ? 'Show the changes of every folder' : `Show only the changes in ${dir || 'the top folder'}`;
      b.onclick = () => { this.folder = this.folder === dir ? null : dir; this.render(); };
      tree.append(b);
    };
    item('All changes', null, st.files.length);
    for (const [dir, n] of [...counts].sort((a, b) => a[0].localeCompare(b[0]))) item(dir ? dir + '/' : '(top folder)', dir, n, ' sub');
    body.append(tree);
  }

  // ---------- Changes ----------

  renderChanges() {
    const files = this.shownFiles();
    const all = this.status.files;
    // The head: tick all, the count, Review all.
    const tools = this.changes.tools;
    tools.replaceChildren();
    const tickAll = document.createElement('input');
    tickAll.type = 'checkbox';
    const ticked = files.filter(f => this.isTicked(f)).length;
    tickAll.checked = files.length > 0 && ticked === files.length;
    tickAll.indeterminate = ticked > 0 && ticked < files.length;
    tickAll.title = 'Tick or untick all the files listed';
    tickAll.onchange = () => {
      if (!this.ticked) this.ticked = new Set(all.filter(f => this.isTicked(f)).map(f => f.path));
      for (const f of files) if (tickAll.checked) this.ticked.add(f.path); else this.ticked.delete(f.path);
      this.render();
    };
    const count = el('span', 'git-count', this.folder !== null ? `${files.length} of ${all.length} · ${this.folder || '(top folder)'}` : String(all.length));
    tools.append(count);
    if (all.length) tools.append(this.button(this.preview?.all ? 'Hide diffs' : 'Review all', 'small', () => { this.preview = this.preview?.all ? null : { all: true }; this.render(); }, 'Every diff, one under the other, in the preview'));
    this.changes.head.querySelector('input')?.remove();
    if (files.length) this.changes.head.prepend(tickAll);
    // The list (its scroll position stays when it draws again).
    const scroll = this.fileList.scrollTop;
    this.fileList.replaceChildren();
    const conflicts = all.filter(f => f.kind === 'conflict');
    if (conflicts.length) this.fileList.append(el('div', 'git-warn', `${conflicts.length} file${conflicts.length === 1 ? ' has' : 's have'} a merge conflict. Fix ${conflicts.length === 1 ? 'it' : 'them'} (or ask an agent to), then tick and commit.`));
    for (const f of files.slice(0, 400)) this.fileList.append(this.fileRow(f));
    if (files.length > 400) this.fileList.append(el('div', 'git-note', `${files.length - 400} more files not listed: pick a folder in Working copy.`));
    if (!all.length) this.fileList.append(el('div', 'git-note', 'Nothing to commit: your files are the same as the last commit.'));
    this.fileList.scrollTop = scroll;
    this.fileList.classList.toggle('empty', !all.length);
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
    const name = el('span', 'git-path');
    if (slash >= 0) name.append(el('span', 'git-dir', f.path.slice(0, slash + 1)));
    name.append(el('span', 'git-name', f.path.slice(slash + 1)));
    const undo = this.button('↶', 'git-undo', () => this.discard(f), f.untracked || f.kind === 'new' ? 'Throw this new file away (it goes to the Trash)' : 'Throw away the changes of this file');
    row.append(tick, kind, name, undo);
    row.title = f.path;
    row.onclick = () => { this.preview = this.preview?.file === f.path ? null : { file: f.path }; this.render(); };
    return row;
  }

  // The preview under the list: a file's diff, a commit's changes or every
  // diff. It reads again only when what it shows changed.
  renderPreview() {
    const p = this.preview;
    const key = p ? JSON.stringify(p) + (p.commit ? '' : this.sig) : '';
    if (key === this.previewKey) return;
    this.previewKey = key;
    const box = this.previewBox;
    box.classList.toggle('hidden', !p);
    if (!p) { box.replaceChildren(); return; }
    const head = el('div', 'git-preview-head');
    const close = el('button', 'git-preview-close', '×');
    close.type = 'button';
    close.title = 'Close the preview';
    close.onclick = () => { this.preview = null; this.render(); };
    const slot = el('div', 'git-preview-body');
    slot.append(el('div', 'git-note', 'Reading…'));
    const scroll = box.querySelector('.git-preview-body')?.scrollTop || 0;
    const same = box.dataset.what === (p.file || p.commit || 'all');
    box.dataset.what = p.file || p.commit || 'all';
    const done = node => { slot.replaceChildren(node); if (same) slot.scrollTop = scroll; };
    if (p.file) {
      head.append(el('span', 'git-preview-title', p.file), close);
      window.deck.git.diff(this.cwd, [p.file]).then(text => {
        if (text?.error) return done(el('div', 'git-note', text.error));
        const file = parseUnifiedDiff(text || '')[0];
        done(file ? renderDiff(file, { maxLines: 2000 }) : el('div', 'git-note', 'No text changes (a binary file, or only its mode changed).'));
      });
    } else if (p.commit) {
      const c = this.log.find(x => x.hash === p.commit);
      head.append(el('span', 'git-preview-title', `${p.commit.slice(0, 9)} · ${c?.subject || ''}`), close);
      window.deck.git.show(this.cwd, p.commit).then(text => {
        if (text?.error) return done(el('div', 'git-note', text.error));
        const parsed = pairMoves(parseUnifiedDiff(text || ''));
        done(parsed.length ? diffList(parsed) : el('div', 'git-note', 'No text changes.'));
      });
    } else {
      head.append(el('span', 'git-preview-title', 'Every uncommitted change'), close);
      window.deck.git.diff(this.cwd, null).then(text => {
        if (text?.error) return done(el('div', 'git-note', text.error));
        const parsed = pairMoves(parseUnifiedDiff(text || ''));
        done(parsed.length ? diffList(parsed) : el('div', 'git-note', 'No text changes.'));
      });
    }
    box.replaceChildren(head, slot);
  }

  discard(f) {
    const isNew = f.untracked || f.kind === 'new';
    if (!confirm(isNew ? `Throw away the new file ${f.path}?\nIt goes to the Trash.` : `Throw away your changes to ${f.path}?\nThis cannot be undone.`)) return;
    this.run(`Discard ${f.path}`, 'Throwing away…', () => window.deck.git.discard(this.cwd, [f.path]));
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
    this.run(`Commit ${files.length} file${files.length === 1 ? '' : 's'}`, 'Committing…', () => window.deck.git.commit(this.cwd, files, msg), r => {
      if (!r?.error) { this.message.value = ''; this.ticked = null; window.uiSound?.('success'); }
    });
  }

  // ---------- Recent commits ----------

  renderCommits() {
    const body = this.commits.body;
    const scroll = body.scrollTop;
    body.replaceChildren();
    const local = this.log.filter(c => !c.pushed).length;
    this.commits.tools.replaceChildren(el('span', 'git-count', local && this.status.upstream ? `${local} not pushed` : ''));
    for (const c of this.log) {
      const row = el('button', 'git-commit-item' + (this.preview?.commit === c.hash ? ' open' : '') + (c.pushed ? '' : ' local'));
      row.type = 'button';
      const top = el('div', 'git-commit-top');
      const mark = el('span', 'git-push-mark', c.pushed ? '' : '↑');
      if (!c.pushed) mark.title = 'Not pushed yet';
      top.append(mark, el('span', 'git-subject', c.subject));
      const meta = el('div', 'git-meta');
      meta.append(el('span', 'git-hash', c.hash.slice(0, 7)), ` · ${c.author} · ${c.when}`);
      row.append(top, meta);
      row.title = `${c.hash}\n${c.author} · ${c.when}\n${c.subject}`;
      row.onclick = () => { this.preview = this.preview?.commit === c.hash ? null : { commit: c.hash }; this.render(); };
      body.append(row);
    }
    if (!this.log.length) body.append(el('div', 'git-note', 'No commits yet.'));
    body.scrollTop = scroll;
  }

  // ---------- Output ----------

  renderOutput() {
    const body = this.output.body;
    const entries = GIT_OUTPUT.get(this.outputKey()) || [];
    if (body.dataset.n === String(entries.length) && body.children.length) return;
    body.dataset.n = String(entries.length);
    body.replaceChildren();
    if (!entries.length) { body.append(el('div', 'git-note', 'Commands you run here (commit, pull, push, …) show what git printed.')); return; }
    for (const e of entries) {
      const item = el('div', 'git-out' + (e.ok ? '' : ' failed'));
      const head = el('div', 'git-out-head');
      head.append(el('span', 'git-out-time', e.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })),
        el('span', 'git-out-mark', e.ok ? '✓' : '✗'), el('span', 'git-out-label', e.label));
      item.append(head);
      for (const s of e.steps) {
        item.append(el('div', 'git-out-cmd' + (s.ok ? '' : ' failed'), s.cmd.startsWith('git ') ? '$ ' + s.cmd : s.cmd));
        if (s.out) item.append(el('pre', 'git-out-text', s.out));
      }
      if (!e.ok && !e.steps.some(s => !s.ok)) item.append(el('pre', 'git-out-text', e.error));
      body.append(item);
    }
    body.scrollTop = body.scrollHeight;
  }

  // ---------- branches ----------

  // The branches: a filter box, then local branches (the current one first)
  // and the server's other branches. Enter on a name no branch has makes it.
  async branchMenu(anchor) {
    document.querySelector('.git-menu')?.remove();
    const menu = el('div', 'git-menu');
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Find or make a branch…';
    const list = el('div', 'git-menu-list');
    menu.append(search, list);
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
      if (create && !/^[\w./-]+$/.test(name)) { this.error = 'A branch name can have letters, digits, "-", "_", "." and "/" only.'; this.render(); return; }
      this.run(create ? `New branch ${name}` : `Switch to ${name}`, create ? `Making ${name}…` : `Switching to ${name}…`, () => window.deck.git.switchTo(this.cwd, name, create));
    };
    const draw = () => {
      const q = search.value.trim();
      const shown = branches.filter(b => !q || b.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => b.current - a.current).slice(0, 60);
      list.replaceChildren();
      if (q && !branches.some(b => b.name === q || b.name.replace(/^[^/]+\//, '') === q)) {
        const make = el('button', 'git-menu-item make');
        make.type = 'button';
        make.append(el('span', null, `+ New branch "${q}"`), el('span', 'git-meta', 'from here'));
        make.onclick = () => pick(q, true);
        list.append(make);
      }
      let remoteHead = false;
      for (const b of shown) {
        if (b.remote && !remoteHead) { remoteHead = true; list.append(el('div', 'git-menu-group', 'On the server')); }
        const item = el('button', 'git-menu-item' + (b.current ? ' current' : ''));
        item.type = 'button';
        item.append(el('span', 'git-menu-name', (b.current ? '● ' : '') + b.name), el('span', 'git-meta', b.when.replace(/ ago$/, '')));
        item.onclick = () => { if (!b.current) pick(b.name, false); else close(); };
        list.append(item);
      }
      if (!list.children.length) list.append(el('div', 'git-note', 'No branch has that name.'));
    };
    search.oninput = draw;
    search.onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Escape') close();
      if (e.key === 'Enter') list.querySelector('.git-menu-item:not(.current)')?.click();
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
function gitEsc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
