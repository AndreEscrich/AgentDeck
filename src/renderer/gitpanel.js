// The Git section of a repository on the Hub: the Git button in the
// repository's header opens it under the header, above the agents (which
// move down). It shows, for the repository's git working copy:
//
// - A bar: the branch (a click lists the branches: switch to one, or make a
//   new one), Fetch, Pull (with how many commits are new on the server),
//   Push (with how many of yours are not there yet) and Refresh.
// - Changes: each changed file with a tick box. A click on a file shows its
//   diff under it; ↶ throws its changes away (after you confirm; new files
//   go to the Trash). "Review all" shows every diff as a Changes card.
// - The commit box: a message (✦ Write asks Haiku to write it from the
//   ticked files' diff) and Commit, which commits only the ticked files.
// - History: the last commits; ↑ marks the ones not pushed yet. A click
//   shows what a commit changed.
//
// The commands run in the main process (src/gitpanel.js). Push and pull use
// your own git setup (credential helper or SSH key); nothing force-pushes.

const GIT_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="12" r="2.4"/><path d="M6 8.4v7.2M15.6 12H12a6 6 0 0 1-6-6"/></svg>';
const GIT_KIND = { mod: ['M', 'Changed'], new: ['A', 'New'], del: ['D', 'Deleted'], ren: ['R', 'Renamed'], conflict: ['!', 'Conflict: fix it, then commit'] };

class GitSection {
  // cwd: a folder inside the repository. onStatus(status): after each read,
  // for the count on the Git button.
  constructor(cwd, { onStatus } = {}) {
    this.cwd = cwd;
    this.onStatus = onStatus;
    this.status = null;
    this.ticked = null;       // paths ticked for the commit (null: all, until you untick one)
    this.openDiff = null;     // the path whose diff shows
    this.openCommit = null;   // the commit whose changes show
    this.busy = '';           // what runs now ("Pushing…")
    this.error = '';
    this.log = [];
    this.logMore = false;
    this.el = el('div', 'git-section');
    // Clicks and drags in here are not clicks on the repository or its panels.
    for (const ev of ['click', 'pointerdown', 'dblclick']) this.el.addEventListener(ev, e => e.stopPropagation());
    this.bar = el('div', 'git-bar');
    this.msgBox = el('div', 'git-message');
    this.body = el('div', 'git-body');
    this.el.append(this.bar, this.msgBox, this.body);
    this.message = document.createElement('textarea');
    this.message.className = 'git-commit-text';
    this.message.placeholder = 'Commit message';
    this.message.rows = 2;
    this.message.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.commit(); }
    });
    this.message.addEventListener('input', () => this.renderCommitButton());
  }

  open() {
    this.refresh();
    clearInterval(this.timer);
    // Reads again every 10 seconds while it shows, so agents' edits appear.
    this.timer = setInterval(() => { if (!document.hidden && !this.busy && this.el.isConnected) this.refresh(true); }, 10000);
  }

  close() { clearInterval(this.timer); this.timer = null; }

  async refresh(quiet = false) {
    const [st, log] = await Promise.all([window.deck.git.status(this.cwd), window.deck.git.log(this.cwd)]);
    if (st?.error) { if (!quiet) { this.error = st.error; this.render(); } return; }
    // A quiet read that found nothing new draws nothing, so an open diff,
    // the menu and your typing in the message box stay as they are.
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
    if (this.openDiff && !paths.has(this.openDiff)) this.openDiff = null;
    this.onStatus?.(st);
  }

  isTicked(f) { return this.ticked ? this.ticked.has(f.path) : f.kind !== 'conflict'; }
  tickedPaths() { return (this.status?.files || []).filter(f => this.isTicked(f)).map(f => f.path); }

  // Runs one command (label: what shows while it runs); the result is the
  // new status, or { error }.
  async run(label, fn, done) {
    if (this.busy) return;
    this.busy = label;
    this.error = '';
    this.render();
    const r = await fn().catch(err => ({ error: String(err?.message || err) }));
    this.busy = '';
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
    if (!this.status) { this.body.replaceChildren(el('div', 'git-note', 'Reading git…')); return; }
    const files = this.status.files;
    const changes = el('div', 'git-col git-changes');
    changes.append(this.renderChanges(files));
    const history = el('div', 'git-col git-history');
    history.append(this.renderHistory());
    this.body.replaceChildren(changes, history);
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
    if (st && !st.upstream && st.branch && st.branch !== '(detached)') this.bar.append(el('span', 'git-dim', 'not on the server yet'));
    const right = el('div', 'git-bar-right');
    if (this.busy) right.append(el('span', 'git-busy', this.busy));
    right.append(
      this.button('Fetch', '', () => this.run('Fetching…', () => window.deck.git.fetch(this.cwd)), 'Read the server\'s new commits and branches (changes none of your files)'),
      this.button(`Pull${st?.behind ? ` <b>↓${st.behind}</b>` : ''}`, st?.behind ? 'hot' : '', () => this.run('Pulling…', () => window.deck.git.pull(this.cwd)),
        st?.behind ? `Get the ${st.behind} new commit${st.behind === 1 ? '' : 's'} from ${st.upstream}` : 'Get new commits from the server'),
      this.button(`Push${st?.ahead ? ` <b>↑${st.ahead}</b>` : ''}`, st?.ahead || (st && !st.upstream) ? 'hot' : '', () => this.push(),
        st?.upstream ? (st.ahead ? `Send your ${st.ahead} commit${st.ahead === 1 ? '' : 's'} to ${st.upstream}` : 'Nothing to push') : 'Send this branch to the server (origin)'),
      this.button('<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>', 'git-icon', () => this.refresh(), 'Read again'));
    this.bar.append(right);
  }

  push() {
    const st = this.status;
    const what = st?.upstream ? `${st.ahead} commit${st.ahead === 1 ? '' : 's'} to ${st.upstream}` : `the branch ${st?.branch} to origin`;
    if (st?.upstream && !st.ahead) { this.error = 'Nothing to push: the server has all your commits.'; this.render(); return; }
    if (!confirm(`Push ${what}?`)) return;
    this.run('Pushing…', () => window.deck.git.push(this.cwd));
  }

  renderChanges(files) {
    const box = el('div');
    const head = el('div', 'git-head');
    const all = document.createElement('input');
    all.type = 'checkbox';
    const ticked = files.filter(f => this.isTicked(f)).length;
    all.checked = files.length > 0 && ticked === files.length;
    all.indeterminate = ticked > 0 && ticked < files.length;
    all.title = 'Tick or untick all';
    all.onchange = () => { this.ticked = new Set(all.checked ? files.map(f => f.path) : []); this.render(); };
    head.append(all, el('span', 'git-title', files.length ? `Changes · ${files.length}` : 'No changes'));
    if (files.length) {
      const review = this.button(this.reviewOpen ? 'Hide diffs' : 'Review all', 'small', () => { this.reviewOpen = !this.reviewOpen; this.openDiff = null; this.render(); }, 'Every diff, as a Changes card');
      head.append(review);
    }
    box.append(head);
    const conflicts = files.filter(f => f.kind === 'conflict');
    if (conflicts.length) box.append(el('div', 'git-warn', `${conflicts.length} file${conflicts.length === 1 ? ' has' : 's have'} a merge conflict. Fix ${conflicts.length === 1 ? 'it' : 'them'} (or ask an agent to), then tick and commit.`));
    if (this.reviewOpen && files.length) {
      const slot = el('div', 'git-review');
      slot.append(el('div', 'git-note', 'Reading the diffs…'));
      box.append(slot);
      window.deck.git.diff(this.cwd, null).then(text => {
        if (text?.error) { slot.replaceChildren(el('div', 'git-note', text.error)); return; }
        const parsed = pairMoves(parseUnifiedDiff(text || ''));
        slot.replaceChildren(parsed.length ? changesCard(parsed, this.status.root, { title: 'Uncommitted changes' }) : el('div', 'git-note', 'No text changes.'));
      });
    }
    const list = el('div', 'git-files');
    for (const f of files.slice(0, 400)) list.append(...this.fileRow(f));
    if (files.length > 400) list.append(el('div', 'git-note', `${files.length - 400} more files not listed.`));
    if (files.length) box.append(list, this.commitBox());
    else box.append(el('div', 'git-note', 'Nothing to commit: your files are the same as the last commit.'));
    return box;
  }

  fileRow(f) {
    const row = el('div', 'git-file' + (this.openDiff === f.path ? ' open' : ''));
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
    row.onclick = () => { this.openDiff = this.openDiff === f.path ? null : f.path; this.reviewOpen = false; this.render(); };
    if (this.openDiff !== f.path) return [row];
    const slot = el('div', 'git-diff');
    slot.append(el('div', 'git-note', 'Reading the diff…'));
    window.deck.git.diff(this.cwd, [f.path]).then(text => {
      if (text?.error) { slot.replaceChildren(el('div', 'git-note', text.error)); return; }
      const file = parseUnifiedDiff(text || '')[0];
      slot.replaceChildren(file ? renderDiff(file, { maxLines: 1500 }) : el('div', 'git-note', 'No text changes (a binary file, or only its mode changed).'));
    });
    return [row, slot];
  }

  discard(f) {
    const isNew = f.untracked || f.kind === 'new';
    if (!confirm(isNew ? `Throw away the new file ${f.path}?\nIt goes to the Trash.` : `Throw away your changes to ${f.path}?\nThis cannot be undone.`)) return;
    this.run('Throwing away…', () => window.deck.git.discard(this.cwd, [f.path]));
  }

  commitBox() {
    const box = el('div', 'git-commit');
    const row = el('div', 'git-commit-row');
    this.writeBtn = this.button('✦ Write', 'small', () => this.writeMessage(), 'Haiku writes a message from the ticked files\' diff');
    this.commitBtn = this.button('', 'primary', () => this.commit(), 'Commit the ticked files (⌘/Ctrl+Enter)');
    row.append(this.writeBtn, this.commitBtn);
    box.append(this.message, row);
    this.renderCommitButton();
    return box;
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
    this.run(`Committing ${files.length} file${files.length === 1 ? '' : 's'}…`, () => window.deck.git.commit(this.cwd, files, msg), r => {
      if (!r?.error) { this.message.value = ''; this.ticked = null; window.uiSound?.('success'); }
    });
  }

  renderHistory() {
    const box = el('div');
    box.append(el('div', 'git-head', null));
    box.firstChild.append(el('span', 'git-title', 'History'));
    const list = el('div', 'git-log');
    const shown = this.logMore ? this.log : this.log.slice(0, 8);
    for (const c of shown) {
      const row = el('div', 'git-commit-item' + (this.openCommit === c.hash ? ' open' : '') + (c.pushed ? '' : ' local'));
      const mark = el('span', 'git-push-mark', c.pushed ? '' : '↑');
      if (!c.pushed) mark.title = 'Not pushed yet';
      row.append(mark, el('span', 'git-subject', c.subject), el('span', 'git-meta', `${c.author.split(' ')[0]} · ${c.when.replace(/ ago$/, '')}`));
      row.title = `${c.hash.slice(0, 9)} · ${c.author} · ${c.when}\n${c.subject}`;
      row.onclick = () => { this.openCommit = this.openCommit === c.hash ? null : c.hash; this.render(); };
      list.append(row);
      if (this.openCommit === c.hash) {
        const slot = el('div', 'git-review');
        slot.append(el('div', 'git-note', 'Reading the commit…'));
        list.append(slot);
        window.deck.git.show(this.cwd, c.hash).then(text => {
          if (text?.error) { slot.replaceChildren(el('div', 'git-note', text.error)); return; }
          const parsed = pairMoves(parseUnifiedDiff(text || ''));
          slot.replaceChildren(parsed.length ? changesCard(parsed, this.status.root, { title: c.subject }) : el('div', 'git-note', 'No text changes.'));
        });
      }
    }
    if (!this.log.length) list.append(el('div', 'git-note', 'No commits yet.'));
    if (this.log.length > 8) {
      const more = this.button(this.logMore ? 'Fewer' : `${this.log.length - 8} more`, 'small', () => { this.logMore = !this.logMore; this.render(); });
      list.append(more);
    }
    box.append(list);
    return box;
  }

  // The branches: a filter box, then local branches (the current one marked)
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
      this.run(create ? `Making ${name}…` : `Switching to ${name}…`, () => window.deck.git.switchTo(this.cwd, name, create));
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

function gitEsc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
