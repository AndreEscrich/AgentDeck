// The Tickets view (the ticket button on the Hub's left side): your Tactile
// PM tickets. It talks to PM with the app's own sign-in (src/pmclient.js),
// so it costs no tokens. Until you connect, it shows a Connect button that
// opens PM's sign-in page in your browser.
//
// Your tickets as a table like PM's sheet (key, type, title, status, epic,
// sprint; a click on a column's name sorts by it), in two lists: This
// sprint (yours in the open sprints, done ones too) and All open (yours
// that are not done). Keys show without the project's prefix, after the
// type's mark. A click on a key opens the ticket's details in a floating
// panel in the middle of the view, like PM's: its description, its subtasks and Start
// agent, which puts the ticket's link on the Hub's message box (a Story
// with two or more open subtasks then gets the ⑂ Split button). A click
// anywhere else on a Story's row opens or closes its subtasks as rows below
// it, like PM's sheet.
// A click on a status opens the project's statuses; picking one changes the
// ticket or subtask in PM (pm_update_task / pm_update_subtask).
// The last lists are kept, so the view shows them at once and reads them
// again in the background.

// Sprint: yours in the open sprints. All tickets: every open ticket of the
// space (Settings → Tactile PM; Enchanted Inn by default), whoever
// has it, so you can find unassigned ones and take them (Assign to me).
// Sprint planning (sprintplan.js) uses All tickets' list.
// Sprint review (sprintreview.js): one sprint's tickets, everyone's, done ones too.
const TICKET_LISTS = [['sprint', 'Sprint'], ['all', 'All tickets'], ['review', 'Sprint review'], ['plan', 'Sprint planning']];
const CATEGORY_ORDER = { todo: 0, in_progress: 1, done: 2 };
// The table's columns: [id, name, the value it sorts by].
const TICKET_COLUMNS = [
  ['key', 'Key', t => t.seq],
  ['title', 'Title', t => t.title.toLowerCase()],
  ['assignee', 'Assignee', t => (t.assignee || '\uffff').toLowerCase()],
  // Highest first when sorted up; none last.
  ['priority', 'Prio', t => { const i = ['Critical', 'Highest', 'High', 'Medium', 'Low', 'Lowest'].indexOf(t.priority); return i < 0 ? 9 : i; }],
  ['status', 'Status', t => `${CATEGORY_ORDER[t.category] ?? 1}${t.status}`],
  ['sprint', 'Sprint', t => t.sprint.toLowerCase()],
];
// The type's mark, like PM's: a green bookmark for a Story, a red dot for a
// Bug, a blue check for anything else.
const TYPE_ICONS = {
  story: '<svg width="14" height="14" viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4.5L6 21z" fill="#36b37e"/></svg>',
  bug: '<svg width="14" height="14" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4" fill="#e5493a"/><circle cx="12" cy="12" r="4" fill="#fff"/></svg>',
  task: '<svg width="14" height="14" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4" fill="#4c9aff"/><path d="M7.5 12.5l3 3 6-6.5" stroke="#fff" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  epic: '<svg width="14" height="14" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4" fill="#8f7ee7"/><path d="M13 6l-5 7h4l-1 5 5-7h-4z" fill="#fff"/></svg>',
};
// "[UI][Daily rewards] Streak calendar": the bracketed names at the start of
// a title are labels the team uses to sort tickets. They show as small tags
// (each name its own colour), then the rest of the title.
function ticketTitle(title, cls = null) {
  const span = el('span', cls);
  const text = String(title || '');
  const m = text.match(/^\s*((?:\[[^\[\]]{1,40}\]\s*)+)(.*)$/);
  if (!m || !m[2].trim()) { span.textContent = text; return span; }
  for (const [, name] of m[1].matchAll(/\[([^\[\]]+)\]/g)) {
    const tag = el('span', 'ticket-tag ' + tagClass(name.trim()), name.trim());
    span.appendChild(tag);
  }
  span.append(m[2].trim());
  return span;
}

// A title's context: its leading [labels] ("[UI][Daily rewards] ..." gives
// "UI Daily rewards"), or '' when it has none.
function titleContext(title) {
  const m = String(title || '').match(/^\s*((?:\[[^\[\]]{1,40}\]\s*)+)/);
  return m ? [...m[1].matchAll(/\[([^\[\]]+)\]/g)].map(x => x[1].trim()).join(' ') : '';
}

// A title cut off with "…": when the mouse rests on its cell, a panel opens
// over the cell and grows down and right to show the whole title, wrapped.
// The panel ignores the mouse, so a click still lands on the title below.
// It closes when the mouse leaves the cell, on a click, a scroll, or when the
// list draws again.
function titleExpander(box) {
  let cell = null, pop = null, timer = 0, watch = 0, tip = null;
  const hide = () => {
    clearTimeout(timer); clearInterval(watch);
    if (tip) { tip.el.title = tip.text; tip = null; }
    if (pop) { const p = pop; pop = null; p.classList.remove('open'); setTimeout(() => p.remove(), 160); }
    cell = null;
  };
  const show = td => {
    const r = td.getBoundingClientRect();
    if (!r.width || !td.isConnected) return;
    const p = el('div', 'ticket-title-pop');
    for (const k of td.childNodes) p.append(k.cloneNode(true));
    const left = Math.max(8, Math.min(r.left, window.innerWidth - 8 - Math.max(r.width, 260)));
    p.style.left = left + 'px';
    p.style.top = r.top + 'px';
    p.style.width = Math.max(r.width, Math.min(560, window.innerWidth - left - 16)) + 'px';
    if (td.closest('tr')?.classList.contains('done')) p.classList.add('done');
    document.body.append(p);
    // Above the window's bottom edge, and starting as the cell's own size.
    const h = p.offsetHeight;
    if (r.top + h > window.innerHeight - 8) p.style.top = Math.max(8, window.innerHeight - 8 - h) + 'px';
    p.style.setProperty('--from-r', Math.max(0, p.offsetWidth - r.width) + 'px');
    p.style.setProperty('--from-b', Math.max(0, h - r.height) + 'px');
    // The row's own tooltip would cover the panel: away while it is open.
    const tr = td.closest('[title]');
    if (tr) { tip = { el: tr, text: tr.title }; tr.removeAttribute('title'); }
    pop = p;
    requestAnimationFrame(() => requestAnimationFrame(() => p.classList.add('open')));
    watch = setInterval(() => { if (!td.isConnected) hide(); }, 200);
  };
  box.addEventListener('mouseover', e => {
    const td = e.target.closest?.('td.col-title');
    if (td === cell) return;
    hide();
    if (!td || !box.contains(td) || td.scrollWidth <= td.clientWidth + 1) return;
    cell = td;
    timer = setTimeout(() => { if (cell === td) show(td); }, 220);
  });
  box.addEventListener('mouseout', e => { if (cell && !cell.contains(e.relatedTarget)) hide(); });
  box.addEventListener('mousedown', hide);
  box.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
}

// The statuses the menus offer, in this order. PM has more (In QA, Needs
// Fixes, Live…): other teams set those on PM's website, and a ticket that
// has one still shows it as it is, but the status menu does not offer them,
// and the filter lists them only when a ticket in the list has one.
// A project with none of these names keeps all of its statuses.
const STATUS_CHOICES = ['To Do', 'In Progress', 'For QA (Branch)', 'For QA (Trunk)', 'In QA (Branch)', 'In QA (Trunk)', 'Prepare for Trunk', 'Done'];
function statusChoices(list) {
  const rank = s => STATUS_CHOICES.findIndex(n => n.toLowerCase() === String(s.name || '').trim().toLowerCase());
  const ours = (list || []).filter(s => rank(s) >= 0);
  return ours.length ? ours.sort((a, b) => rank(a) - rank(b)) : (list || []);
}

function typeIcon(type) {
  const span = el('span', 'tickets-type-icon');
  span.innerHTML = TYPE_ICONS[(type || '').toLowerCase()] || TYPE_ICONS.task;
  span.title = type || 'Task';
  return span;
}
const CHEVRON = '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M3 1.5L6.5 5 3 8.5" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SUBTASK_ICON = '<svg width="14" height="14" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4" fill="#4c9aff"/><rect x="7" y="7" width="6" height="6" rx="1" fill="none" stroke="#fff" stroke-width="2"/><rect x="11" y="11" width="6" height="6" rx="1" fill="#fff"/></svg>';
// The key without the project's prefix (M2S-3612 shows as 3612).
const shortKey = key => String(key || '').replace(/^[A-Za-z][A-Za-z0-9]*-/, '');
const FUNNEL = '<svg width="15" height="15" viewBox="0 0 24 24"><path d="M4 5h16l-6.2 7.4V19l-3.6-1.8v-4.8z" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round"/></svg>';
// The agent button's robot head.
const ROBOT = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.6v2.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="1.6" r="1" fill="currentColor"/><rect x="2.3" y="3.8" width="11.4" height="9.4" rx="3" fill="none" stroke="currentColor" stroke-width="1.3" class="tickets-agent-head"/><circle cx="5.7" cy="7.8" r="1.25" fill="currentColor" class="tickets-agent-eye"/><circle cx="10.3" cy="7.8" r="1.25" fill="currentColor" class="tickets-agent-eye"/><path d="M6 10.9h4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M1 7.2v2.4M15 7.2v2.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
const agentStateText = a => ({ working: 'working', starting: 'starting', waiting: 'waiting for you', stuck: 'looks stuck', error: 'stopped with an error' })[a.status] || 'finished';
const isStory = t => !t.subtask && /story/i.test(t.type || '');
const REFRESH_MS = 5 * 60 * 1000;

// A person's round mark: their initials on a colour of their own (PM's
// tools give no pictures). No name: a dashed empty circle.
function personInitials(name) {
  const words = String(name || '').replace(/@.*/, '').split(/[\s._-]+/).filter(w => /^[\p{L}\p{N}]/u.test(w));
  return ((words[0]?.[0] || '?') + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
}
function personAvatar(name) {
  const span = el('span', 'tp-avatar', name ? personInitials(name) : '');
  let h = 0;
  for (const c of String(name || '')) h = (h * 31 + c.charCodeAt(0)) % 360;
  span.style.background = name ? `hsl(${h} 45% 38%)` : 'transparent';
  if (!name) span.classList.add('none');
  span.title = name || 'Unassigned';
  return span;
}
// An assignee in a list: the mark, then the name (or the empty text).
function personLabel(name, empty = 'Unassigned') {
  const span = el('span', 'tickets-who' + (name ? '' : ' none'));
  if (!name && !empty) return span;
  span.append(personAvatar(name), el('span', 'tickets-who-name', name || empty));
  return span;
}

function pmItemUrl(key) { return 'https://pm.tactilews.com/pm/items/' + key; }

class TicketsView {
  // onStart(ticket): Start agent, for the Hub's message box.
  // onStart(ticket): Start agent. agentFor(key): the Hub's agent that works
  // on that ticket ({ id, title, status }) or null; onOpenAgent(id) opens it.
  constructor({ onStart, agentFor, onOpenAgent }) {
    this.onStart = onStart;
    this.agentFor = agentFor;
    this.onOpenAgent = onOpenAgent;
    this.view = el('div', 'view tickets-view hidden');
    $('views').appendChild(this.view);
    const bar = el('div', 'tickets-bar');
    this.tabs = el('div', 'tickets-tabs');
    for (const [id, label] of TICKET_LISTS) {
      const b = el('button', 'tickets-tab', label);
      b.type = 'button';
      b.dataset.list = id;
      b.onclick = () => {
        // Each tab keeps its own sort (Sprint review's default: done first).
        this.sorts ||= {};
        this.sorts[this.list] = this.sort;
        this.sort = this.sorts[id] || (id === 'review' ? { col: null, desc: false } : { col: 'key', desc: true });
        this.list = id; this.type = null; this.renderTabs(); this.show();
        // Read again only when it is more than a minute old (↻ always reads).
        const d = this.data[this.src()];
        if (!d || Date.now() - d.at > 60 * 1000) this.load();
      };
      b.title = id === 'plan' ? 'One person at a time: their tickets, and the ones in the upcoming sprint' : '';
      this.tabs.appendChild(b);
    }
    this.search = document.createElement('input');
    this.search.type = 'search';
    this.search.placeholder = 'Filter by key, title, epic or sprint…';
    this.search.className = 'tickets-search';
    this.search.oninput = () => this.renderList();
    // The filters (which statuses show, which type) sit in a menu behind a
    // small funnel button; it shows a dot while a filter hides something.
    this.filterBtn = el('button', 'icon tickets-filter-btn');
    this.filterBtn.type = 'button';
    this.filterBtn.innerHTML = FUNNEL;
    this.filterBtn.title = 'Filters';
    this.filterBtn.onclick = () => this.openMenu(this.filterBtn, 'filters', menu => this.fillFilterMenu(menu));
    // The bell: PM notifications (src/pmnotify.js), with a red count.
    this.bell = el('button', 'icon tickets-bell');
    this.bell.type = 'button';
    this.bell.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2H4.5z" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round"/><path d="M10 20.5a2 2 0 0 0 4 0" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>';
    this.bellCount = el('span', 'hub-badge hidden');
    this.bell.append(this.bellCount);
    this.bell.title = 'Notifications';
    this.bell.onclick = () => this.openMenu(this.bell, 'notifications', menu => this.fillNotifications(menu));
    this.notifications = { unread: 0, items: [] };
    // Which statuses show (To do, In progress, Done): a click on one hides
    // or shows those tickets and subtasks. Remembered.
    // And single statuses hidden on their own (In QA but not In Progress), by name.
    // Two filters, each used only where you change it: the lists' (listFilter)
    // and the ticket panel's subtasks' (panelFilter, every status until you
    // change it there). Hiding Done in the Sprint list leaves a ticket's
    // done subtasks in its panel.
    const loadFilter = (showKey, hiddenKey) => {
      const f = { showKey, hiddenKey };
      try { f.hiddenNames = new Set(JSON.parse(localStorage.getItem(hiddenKey) || '[]')); } catch { f.hiddenNames = new Set(); }
      try { f.statusShow = new Set(JSON.parse(localStorage.getItem(showKey) || 'null') || ['todo', 'in_progress', 'done']); } catch { f.statusShow = new Set(['todo', 'in_progress', 'done']); }
      return f;
    };
    this.listFilter = loadFilter('pmTicketStatusShow', 'pmTicketHiddenStatuses');
    this.panelFilter = loadFilter('pmPanelStatusShow', 'pmPanelHiddenStatuses');
    try { this.foldedEpics = new Set(JSON.parse(localStorage.getItem('pmTicketFoldedEpics') || '[]')); } catch { this.foldedEpics = new Set(); }
    this.when = el('span', 'tickets-when');
    const refresh = el('button', 'icon gallery-refresh', '↻');
    refresh.type = 'button';
    refresh.title = 'Read the tickets again';
    refresh.onclick = () => this.load(true);
    this.account = el('button', 'tickets-account');
    this.account.type = 'button';
    this.account.onclick = () => this.signOut();
    // The PM account and Sign out live in Settings → Account (pmAccountPanel).
    // The filters are on the columns now (renderList): no filter button here.
    // The tabs in the middle; when, refresh and the bell on their right.
    // (The search sits over the table's Key and Title: finishList.)
    const right = el('div', 'tickets-bar-right');
    // + New ticket (ticketcreate.js).
    const create = el('button', 'tickets-new', '+ New ticket');
    create.type = 'button';
    create.title = 'Create a ticket in PM';
    create.onclick = () => this.openNewTicket(create);
    right.append(create, this.when, refresh, this.bell);
    bar.append(el('span'), this.tabs, right);
    // Haiku for tickets (src/pmassist.js): say what to do or ask; it only
    // reads tickets and makes changes you can undo, nothing else.
    this.assist = el('div', 'tickets-assist');
    this.assistInput = document.createElement('input');
    this.assistInput.type = 'text';
    this.assistInput.className = 'tickets-assist-input';
    this.assistInput.placeholder = 'Ask Haiku: "Create a ticket for …", "Assign M2S-3644 to me"… (↩)';
    this.assistInput.title = 'Haiku with the Tactile PM connector, for ticket work only. It can read tickets and make changes you can undo (fields, status, assignee, comments, new tickets and subtasks), never delete or archive anything, touch sprints, projects or epics, or start agents.';
    const mark = el('span', 'tickets-assist-mark', 'Haiku');
    this.assistOut = el('div', 'tickets-assist-out hidden');
    // Like the Hub's message box: a sunken field in a raised tray, and a bar
    // under it with what answers (Haiku) and Send.
    const row = el('div', 'tickets-assist-row');
    const send = el('button', 'primary tickets-assist-send', 'Send');
    send.type = 'button';
    send.onclick = () => this.runAssist();
    this.assistSend = send;
    const under = el('div', 'tickets-assist-bar');
    under.append(mark, el('span', 'tickets-assist-hint', 'Ticket work only: reads tickets and makes changes you can undo'), send);
    row.append(this.assistInput, under);
    // At the bottom of the view, like the Hub's message box: the answer shows above the field.
    this.assist.append(this.assistOut, row);
    this.assistInput.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.runAssist(); } if (e.key === 'Escape') this.assistInput.blur(); };
    window.deck.onPmAssistStep?.((id, line) => { if (id === this.assistId) this.assistStep.textContent = line; });
    const body = el('div', 'tickets-body');
    this.bodyEl = body;
    this.listBox = el('section', 'tickets-list scroll');
    titleExpander(this.listBox);
    // A click anywhere in a Status or Prio cell opens its menu, not just a
    // click on the button in it.
    this.listBox.addEventListener('click', e => {
      const td = e.target.closest?.('td.col-status, td.col-priority');
      if (!td || e.target.closest('button, a')) return;
      const b = td.querySelector('button.tickets-status, .tickets-prio');
      if (!b || b.closest('.tickets-status-menu')) return;
      e.stopPropagation();
      b.click();
    });
    this.detail = el('section', 'tickets-detail scroll');
    // Behind the details: dims the table, and a click on it closes them.
    this.backdrop = el('div', 'tickets-backdrop');
    this.backdrop.onclick = () => this.closeDetail();
    body.append(this.listBox, this.backdrop, this.detail);
    this.view.append(bar, body, this.assist);
    this.list = 'sprint';
    this.type = null;
    this.titleQ = '';     // the Title column's filter: words a title must have
    this.sprintPick = null;  // All tickets: one sprint ('' none), or null for any
    this.who = null;     // All tickets: whose (null anyone, '' unassigned, or a name)
    this.sort = { col: 'key', desc: true };
    this.data = {};      // list -> { items, total, at }
    this.selected = null;
    this.detailTicket = null;  // the ticket the details show
    this.expanded = new Set(); // Stories whose subtasks show below them
    this.viaSeen = new Set();  // Stories of your subtasks, opened once already
    this.subs = new Map();     // key -> { items, loading, error }
    this.statusLists = new Map(); // project -> its statuses
    this.loading = new Set();
    this.connected = null;
    try { this.data = JSON.parse(localStorage.getItem('pmTicketLists') || '{}'); } catch { this.data = {}; }
    this.renderTabs();
    this.showDetailEmpty();
    // Escape closes the floating details (and the status menu first). On
    // the window, so it comes before the app's own Escape (an agent's stop).
    // The same keys as leaving an agent: Esc, Alt+← (like a browser's back)
    // and Ctrl+[ (⌘[ on a Mac).
    window.addEventListener('keydown', e => {
      const esc = e.key === 'Escape';
      const back = (e.key === 'ArrowLeft' && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) || ((e.ctrlKey || e.metaKey) && e.key === '[');
      if ((!esc && !back) || this.menu || !this.view.classList.contains('detail-open')) return;
      if (!this.global && this.view.classList.contains('hidden')) return;
      if (document.querySelector('.lightbox, .gallery-preview')) return;
      const a = document.activeElement;
      const typing = this.detail.contains(a) && a.matches('input, textarea, select, [contenteditable="true"]');
      if (typing && (esc || e.altKey)) return;  // the field handles it (Alt+← moves by a word there)
      e.preventDefault();
      e.stopImmediatePropagation();
      this.closeDetail();
    }, true);
  }

  async open() {
    const st = await window.deck.pmStatus().catch(() => ({ connected: false }));
    this.setConnected(st);
    if (!st.connected) return;
    // Sprints change (one ends, the next starts): read them again each time
    // the view opens, at most once a minute.
    if (Date.now() - (this.sprintsForgotAt || 0) > 60 * 1000) this.forgetSprints();
    this.show();
    const d = this.data[this.src()];
    if (!d || Date.now() - d.at > 60 * 1000) this.load();
    clearInterval(this.timer);
    this.timer = setInterval(() => { if (!this.view.classList.contains('hidden')) this.load(); }, REFRESH_MS);
    requestAnimationFrame(() => this.search.focus());
  }

  setConnected(st) {
    this.connected = !!st.connected;
    this.view.classList.toggle('signed-out', !this.connected);
    this.email = st.email || null;
    this.account.textContent = st.email ? `${st.email} · Sign out` : 'Sign out';
    this.account.title = 'Sign Agent Hub out of Tactile PM (your agents keep their connector)';
    if (!this.connected) this.showConnect();
  }

  // Not connected: what the sign-in is, and Connect.
  showConnect(error) {
    clearInterval(this.timer);
    const box = el('div', 'tickets-connect');
    box.append(
      el('h3', null, 'Connect Agent Hub to Tactile PM'),
      el('p', null, 'Agent Hub signs in to PM by itself, so it can show your tickets fast and without using tokens. Connect opens PM\'s sign-in page in your browser; sign in there and come back.'),
      el('p', 'tickets-connect-small', 'This is separate from the PM connector your agents use: signing in or out here does not change it.'));
    if (error) box.append(el('p', 'tickets-error', error));
    const go = el('button', 'gallery-use', 'Connect');
    go.type = 'button';
    go.onclick = async () => {
      go.disabled = true;
      go.textContent = 'Waiting for the sign-in in your browser…';
      const r = await window.deck.pmConnect();
      if (r?.error) return this.showConnect(r.error);
      this.setConnected(r);
      this.open();
    };
    box.append(go);
    this.listBox.replaceChildren(box);
    this.detail.replaceChildren();
  }

  async signOut() {
    this.setConnected(await window.deck.pmDisconnect());
  }

  renderTabs() {
    for (const b of this.tabs.children) b.classList.toggle('on', b.dataset.list === this.list);
    this.view.classList.toggle('planning', this.list === 'plan');
    this.view.classList.toggle('reviewing', this.list === 'review');
    if (this.list !== 'plan') this.listBox.classList.remove('planning');
  }

  // The list a tab shows: Sprint planning shows All tickets'.
  src() { return this.list === 'plan' ? 'all' : this.list; }

  // The sprints the view knows (Sprint review's and Sprint planning's lists,
  // the ticket panel's fields) are read from PM again the next time they are
  // needed, past the main process's 10-minute keep (optionsFor).
  forgetSprints() {
    this.sprintsForgotAt = Date.now();
    this.reviewList = null;
    if (this.plan) this.plan.sprints = null;
    this.optionLists?.clear();
  }

  // A project's options (sprints, epics, ...), fresh from PM when they were
  // last read before forgetSprints.
  optionsFor(project) {
    this.optionsReadAt ||= {};
    const fresh = (this.optionsReadAt[project] || 0) < (this.sprintsForgotAt || 0);
    this.optionsReadAt[project] = Date.now();
    return window.deck.pmOptions(project, fresh);
  }

  async load(force = false) {
    const list = this.src();
    if (force) this.forgetSprints();   // ↻ reads the sprints again too
    if (this.loading.has(list) && !force) return;
    this.loading.add(list);
    this.renderWhen();
    if (!this.data[list]) this.listBox.replaceChildren(el('div', 'gallery-note', 'Reading your tickets…'));
    const r = await window.deck.pmTickets(list).catch(err => ({ error: String(err?.message || err) }));
    this.loading.delete(list);
    if (r.notConnected) return this.setConnected({ connected: false });
    if (r.error) {
      this.renderWhen(r.error);
      if (!this.data[list]) this.listBox.replaceChildren(el('div', 'gallery-note tickets-error', r.error));
      return;
    }
    this.data[list] = { items: r.items, total: r.total, note: r.note || '', me: r.me || '', at: Date.now() };
    try { localStorage.setItem('pmTicketLists', JSON.stringify(this.data)); } catch { /* shown anyway */ }
    if (list === this.src()) this.show();
  }

  renderWhen(error) {
    const d = this.data[this.src()];
    this.when.classList.toggle('err', !!error);
    // A fixed width, so the tabs never move: the whole error is the tooltip.
    this.when.title = error || '';
    if (error) { this.when.textContent = error; return; }
    if (this.loading.has(this.src())) { this.when.textContent = 'Updating…'; return; }
    if (!d) { this.when.textContent = ''; return; }
    const min = Math.round((Date.now() - d.at) / 60000);
    this.when.textContent = min < 1 ? 'Just now' : `${min} min ago`;
  }

  show() {
    this.renderTypes();
    this.renderList();
    this.renderWhen();
  }

  items() {
    return this.data[this.src()]?.items || [];
  }

  // ---------- notifications ----------

  setNotifications(summary) {
    this.notifications = summary || { unread: 0, items: [] };
    const n = this.notifications.unread;
    this.bellCount.textContent = n > 99 ? '99+' : String(n || '');
    this.bellCount.classList.toggle('hidden', !n);
    this.bell.title = n ? `${n} new notification${n === 1 ? '' : 's'}` : 'Notifications';
    if (this.menu?.dataset.key === 'notifications') this.fillNotifications(this.menu);
    if (this.data[this.src()]) this.renderList();   // the bells next to the keys
  }

  // A ticket's unread notifications, oldest first.
  unreadFor(key) {
    return (this.notifications.items || []).filter(n => n.key === key && !n.read).sort((a, b) => (a.at < b.at ? -1 : 1));
  }


  // The red bell next to a key with unread notifications; its tooltip says
  // what happened.
  notifBell(t) {
    const news = this.unreadFor(t.key);
    if (!news.length) return '';
    const b = el('span', 'tickets-notif-bell');
    b.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2H4.5z" fill="currentColor"/><path d="M10 20.5a2 2 0 0 0 4 0" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>';
    if (news.length > 1) b.append(el('span', 'tickets-notif-bell-n', String(news.length)));
    b.title = news.map(n => n.text).join('\n') + '\n(open the ticket to see what changed)';
    return b;
  }

  // The bell's list: the newest first; unread ones have a dot. A click
  // opens the ticket and marks it read.
  fillNotifications(menu) {
    menu.replaceChildren();
    menu.classList.add('tickets-notif-menu');
    const head = el('div', 'tickets-notif-head');
    head.append(el('span', null, 'Notifications'));
    const actions = el('span', 'tickets-notif-actions');
    const check = el('button', 'tp-link', 'Check now');
    check.type = 'button';
    check.onclick = async () => {
      check.textContent = 'Checking…';
      const r = await window.deck.pmCheckNotifications();
      if (r?.error) check.textContent = 'Could not check';
      else this.setNotifications(r);
    };
    actions.append(check);
    if (this.notifications.unread) {
      const all = el('button', 'tp-link', 'Mark all read');
      all.type = 'button';
      all.onclick = async () => this.setNotifications(await window.deck.pmReadNotifications(null));
      actions.append(all);
    }
    head.append(actions);
    menu.append(head);
    const items = this.notifications.items || [];
    if (!items.length) {
      menu.append(el('div', 'tickets-notif-empty', 'Nothing new. The app looks at PM every 2 minutes for changes to your tickets: status changes, comments, new subtasks and tickets assigned to you.'));
      return;
    }
    const icons = { status: '⇄', comment: '💬', subtask: '＋', assigned: '→', new: '★' };
    for (const n of items.slice(0, 60)) {
      const row = el('button', 'tickets-notif' + (n.read ? '' : ' unread'));
      row.type = 'button';
      const top = el('div', 'tickets-notif-top');
      top.append(el('span', 'tickets-notif-kind', icons[n.kind] || '•'), typeIcon(n.type), el('span', 'tickets-key', shortKey(n.key)),
        el('span', 'tickets-notif-title', n.title), el('span', 'tickets-notif-time', typeof timeAgo === 'function' ? timeAgo(new Date(n.at).getTime()) : ''));
      const text = el('div', 'tickets-notif-text' + (n.kind === 'status' ? ` status-${n.category || 'todo'}` : ''), n.text);
      row.append(top, text);
      row.title = new Date(n.at).toLocaleString();
      row.onclick = async () => {
        this.closeStatusMenu();
        if (!n.read) window.deck.pmReadNotifications([n.id]).then(r => this.setNotifications(r));
        this.select({ key: n.key, project: n.key.split('-')[0], title: n.title, type: n.type });
      };
      menu.append(row);
    }
  }

  // ---------- the filters ----------

  // f: the lists' filter (listFilter) or the ticket panel's (panelFilter).
  filtering(f = this.listFilter) { return f.statusShow.size < 3 || f.hiddenNames.size > 0; }

  saveStatusFilter(f = this.listFilter) {
    try {
      localStorage.setItem(f.showKey, JSON.stringify([...f.statusShow]));
      localStorage.setItem(f.hiddenKey, JSON.stringify([...f.hiddenNames]));
    } catch { /* this run only */ }
  }

  resetStatusFilter(f = this.listFilter) {
    f.statusShow = new Set(['todo', 'in_progress', 'done']);
    f.hiddenNames = new Set();
    this.saveStatusFilter(f);
  }

  // Every status the filter can offer for these tickets: the statuses of
  // their projects (PM's list, read once) and any other status they have.
  // Map: lowercase name -> { name, category }, in PM's order.
  knownStatuses(items, onRead) {
    const out = new Map();
    const projects = new Set(items.map(t => t.project || String(t.key || '').split('-')[0]).filter(Boolean));
    for (const p of projects) {
      const list = this.statusLists.get(p);
      if (list) for (const st of statusChoices(list)) out.set(st.name.toLowerCase(), { name: st.name, category: st.category });
      else if (onRead) this.projectStatuses(p).then(onRead).catch(() => {});
    }
    for (const t of items) if (t.status && !out.has(t.status.toLowerCase())) out.set(t.status.toLowerCase(), { name: t.status, category: t.category || 'todo' });
    return out;
  }

  // The filter menu: the statuses to show (ticked ones show), grouped under
  // To do, In progress and Done (a group's tick shows or hides all of it),
  // and the type. The ticket panel's subtasks use the same statuses, with
  // items = the subtasks and no type.
  // The filters. only: one column's (status, type, assignee, sprint, title),
  // from the funnel in its header; without, every one (the subtasks' filter).
  fillFilterMenu(menu, { items = this.items(), types: withTypes = true, only = null, filter: f = this.listFilter } = {}) {
    menu.replaceChildren();
    menu.classList.add('tickets-filter-menu');
    const redo = () => {
      if (this.menu !== menu) return;
      this.fillFilterMenu(menu, { items, types: withTypes, only, filter: f });
      this.renderList();
      this.renderFilterBtn();
      if (this.detailTicket && this.selected === this.detailTicket.key) this.renderDetail(this.detailTicket, null);
    };
    // A column's own filter (only): just its part of the menu.
    const part = id => !only || only === id;
    // Title: the words a title must have.
    if (only === 'title') {
      menu.append(el('div', 'tickets-status-group', 'Title has'));
      const input = document.createElement('input');
      input.type = 'search';
      input.className = 'tp-epic-search';
      input.placeholder = 'Words in the title…';
      input.value = this.titleQ;
      input.oninput = () => { this.titleQ = input.value; this.renderList(); };
      input.onkeydown = e => { if (e.key === 'Enter') this.closeStatusMenu(); };
      menu.append(input);
      requestAnimationFrame(() => input.focus());
      return;
    }
    // Sprint: one sprint, or tickets in none.
    if (only === 'sprint') {
      const sprints = new Map();
      for (const t of this.items()) if (t.sprint) sprints.set(t.sprint, (sprints.get(t.sprint) || 0) + 1);
      menu.append(el('div', 'tickets-status-group', 'Sprint'));
      const choices = [[null, 'Any sprint', this.items().length], ['', 'No sprint', this.items().filter(t => !t.sprint).length],
        ...[...sprints].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).map(([n, c]) => [n, n, c])];
      for (const [value, label, n] of choices) {
        const b = el('button', 'tickets-status-item tickets-check' + (this.sprintPick === value ? ' ticked' : ''));
        b.type = 'button';
        b.append(el('span', 'tickets-check-box round', this.sprintPick === value ? '●' : ''), el('span', null, label), el('span', 'gallery-cat-count', String(n)));
        b.onclick = () => { this.sprintPick = value; redo(); };
        menu.append(b);
      }
      return;
    }
    const known = part('status') ? this.knownStatuses(items, () => { if (this.menu === menu) this.fillFilterMenu(menu, { items, types: withTypes, only, filter: f }); }) : new Map();
    const count = new Map();
    for (const t of items) count.set(String(t.status || '').toLowerCase(), (count.get(String(t.status || '').toLowerCase()) || 0) + 1);
    const catOf = t => (t.category in { todo: 1, in_progress: 1, done: 1 } ? t.category : 'todo');
    if (part('status')) menu.append(el('div', 'tickets-status-group', 'Status'));
    // In progress shows in two groups, like the status menu: the QA statuses
    // (For QA, In QA) under a QA heading, the rest under In progress. Both
    // are still the one In progress category of the filter: hiding a group
    // hides its statuses by name.
    const qa = name => /\bqa\b/i.test(name);
    const groups = [
      ['todo', 'To do', () => true],
      ['in_progress', 'In progress', v => !qa(v.name)],
      ['in_progress', 'QA', v => qa(v.name)],
      ['done', 'Done', () => true],
    ];
    for (const [cat, label, has] of part('status') ? groups : []) {
      const all = [...known.entries()].filter(([, v]) => v.category === cat);
      const names = all.filter(([, v]) => has(v));
      const split = names.length !== all.length;
      if (split && !names.length) continue;
      const catOn = f.statusShow.has(cat);
      const shownNames = names.filter(([k]) => !f.hiddenNames.has(k));
      const full = catOn && shownNames.length === names.length;
      const partly = catOn && !full && shownNames.length > 0;
      const b = el('button', `tickets-status-item tickets-check tickets-check-cat status-${cat}` + (full ? ' ticked' : partly ? ' partly' : ''));
      b.type = 'button';
      const n = split ? names.reduce((a, [k]) => a + (count.get(k) || 0), 0) : items.filter(t => catOf(t) === cat).length;
      b.append(el('span', 'tickets-check-box', full ? '✓' : partly ? '–' : ''), el('span', null, label), el('span', 'gallery-cat-count', String(n)));
      b.title = full ? `Hide every ${label === 'QA' ? 'QA' : label.toLowerCase()} status` : `Show every ${label === 'QA' ? 'QA' : label.toLowerCase()} status`;
      // Every status of the category hidden: the category is off.
      const tidy = () => { if (all.every(([o]) => f.hiddenNames.has(o))) { f.statusShow.delete(cat); for (const [o] of all) f.hiddenNames.delete(o); } };
      b.onclick = () => {
        if (full) {
          if (split) { for (const [k] of names) f.hiddenNames.add(k); tidy(); } else f.statusShow.delete(cat);
        } else {
          // The category was off: the other group of it stays hidden.
          if (!catOn) { f.statusShow.add(cat); for (const [o] of all) f.hiddenNames.add(o); }
          for (const [k] of names) f.hiddenNames.delete(k);
        }
        this.saveStatusFilter(f);
        redo();
      };
      menu.append(b);
      // Its statuses one by one, when the group has more than one.
      if (names.length < 2) continue;
      for (const [k, v] of names) {
        const on = catOn && !f.hiddenNames.has(k);
        const c = count.get(k) || 0;
        const row = el('button', `tickets-status-item tickets-check tickets-check-name status-${cat}` + (on ? ' ticked' : '') + (c ? '' : ' none-here'));
        row.type = 'button';
        row.append(el('span', 'tickets-check-box', on ? '✓' : ''), el('span', null, v.name), el('span', 'gallery-cat-count', c ? String(c) : ''));
        row.onclick = () => {
          if (!catOn) {
            // The category was hidden: show just this one of it.
            f.statusShow.add(cat);
            for (const [o] of all) if (o !== k) f.hiddenNames.add(o); else f.hiddenNames.delete(o);
          } else if (on) f.hiddenNames.add(k);
          else f.hiddenNames.delete(k);
          tidy();
          this.saveStatusFilter(f);
          redo();
        };
        menu.append(row);
      }
    }
    const types = new Map();
    for (const t of this.items()) types.set(t.type || 'Other', (types.get(t.type || 'Other') || 0) + 1);
    if (withTypes && part('type') && (types.size > 1 || this.type || only === 'type')) {
      menu.append(el('div', 'tickets-status-group', 'Type'));
      for (const [value, label, n] of [[null, 'All types', this.items().length], ...[...types].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, k, n])]) {
        const b = el('button', 'tickets-status-item tickets-check' + (this.type === value ? ' ticked' : ''));
        b.type = 'button';
        const icon = value ? typeIcon(value) : el('span', 'tickets-check-box round', this.type === null ? '●' : '');
        if (value) icon.classList.add(this.type === value ? 'picked' : 'unpicked');
        b.append(icon, el('span', null, label), el('span', 'gallery-cat-count', String(n)));
        b.onclick = () => { this.type = value; redo(); };
        menu.append(b);
      }
    }
    // Whose tickets (All tickets only): anyone, unassigned, yours or one person's.
    if (withTypes && part('assignee') && ['all', 'review'].includes(this.list)) {
      const people = new Map();
      for (const t of this.items()) if (t.assignee) people.set(t.assignee, (people.get(t.assignee) || 0) + 1);
      const me = this.email ? [...people.keys()].find(n => n === this.myName?.()) : null;
      menu.append(el('div', 'tickets-status-group', 'Assignee'));
      const choices = [[null, 'Anyone', this.items().length], ...(me ? [[me, `Me (${me})`, people.get(me)]] : []),
        ['', 'Unassigned', this.items().filter(t => !t.assignee).length],
        ...[...people].filter(([n]) => n !== me).sort((a, b) => a[0].localeCompare(b[0])).map(([n, c]) => [n, n, c])];
      for (const [value, label, n] of choices) {
        const b = el('button', 'tickets-status-item tickets-check' + (this.who === value ? ' ticked' : ''));
        b.type = 'button';
        b.append(el('span', 'tickets-check-box round', this.who === value ? '●' : ''), ...(value !== null ? [personAvatar(value)] : []), el('span', null, label), el('span', 'gallery-cat-count', String(n)));
        b.onclick = () => { this.who = value; redo(); };
        menu.append(b);
      }
    }
    const on = { status: this.filtering(f), type: withTypes && this.type, assignee: ['all', 'review'].includes(this.list) && this.who !== null };
    if (only ? on[only] : Object.values(on).some(Boolean)) {
      const reset = el('button', 'tp-link tickets-filter-reset', only ? 'Show all' : 'Show everything');
      reset.type = 'button';
      reset.onclick = () => {
        if (part('status')) this.resetStatusFilter(f);
        if (part('type')) this.type = null;
        if (part('assignee')) this.who = null;
        redo();
      };
      menu.append(reset);
    }
  }

  renderFilterBtn() {
    const hidden = [];
    for (const [cat, label] of [['todo', 'to do'], ['in_progress', 'in progress'], ['done', 'done']]) if (!this.listFilter.statusShow.has(cat)) hidden.push(label);
    const known = this.knownStatuses(this.items());
    for (const k of this.listFilter.hiddenNames) hidden.push(known.get(k)?.name || k);
    const whose = this.list === 'all' && this.who !== null ? (this.who ? `only ${this.who}'s` : 'only unassigned') : '';
    const active = hidden.length || this.type || whose;
    this.filterBtn.classList.toggle('active', !!active);
    this.filterBtn.title = active ? `Filters: ${[whose, this.type ? `only ${this.type}` : '', hidden.length ? `hiding ${hidden.join(', ')}` : ''].filter(Boolean).join('; ')}` : 'Filters';
  }

  shows(t, f = this.listFilter) {
    const cat = t.category in { todo: 1, in_progress: 1, done: 1 } ? t.category : 'todo';
    return f.statusShow.has(cat) && !f.hiddenNames.has(String(t.status || '').toLowerCase());
  }

  // A row of the list. A story you are only in through a subtask (Sprint)
  // goes by your subtasks in it, once they are read: it shows while one of
  // them passes the status filter, so with Done hidden it goes away when your
  // subtasks are done, whatever the story's own status is.
  showsRow(t) {
    if (!t.viaSubtask || this.list !== 'sprint') return this.shows(t);
    const items = this.subs.get(t.key)?.items;
    if (!items) return this.shows(t);
    const me = this.data.sprint?.me;
    const mine = items.filter(s => !me || s.assigneeId === me);
    return mine.length ? mine.some(s => this.shows(s)) : this.shows(t);
  }

  renderTypes() {
    this.renderFilterBtn();
  }

  renderList() {
    if (this.list === 'plan') return this.renderPlan();
    const d = this.data[this.list];
    if (!d) return;
    const q = this.search.value.trim().toLowerCase();
    const review = this.list === 'review';
    const inReview = t => !review || (isStory(t) && this.reviewHas(t));
    const whoOk = t => !['all', 'review'].includes(this.list) || this.who === null || (this.who === '' ? !t.assignee : t.assignee === this.who);
    const sprintOk = t => this.list !== 'all' || this.sprintPick === null || (this.sprintPick === '' ? !t.sprint : t.sprint === this.sprintPick);
    const words = this.titleQ.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const titleOk = t => words.every(w => t.title.toLowerCase().includes(w));
    const shown = this.items().filter(t => inReview(t) && (this.type === null || (t.type || 'Other') === this.type) && this.showsRow(t) && whoOk(t) && sprintOk(t) && titleOk(t)
      && (!q || `${t.key} ${t.title} ${t.epic} ${t.sprint} ${t.assignee || 'unassigned'}`.toLowerCase().includes(q)));
    const columns = this.columns();
    // A column's sort, or none (col null): then the tickets go by title,
    // alphabetically.
    if (this.sort.col && !columns.some(c => c[0] === this.sort.col)) this.sort = { col: 'key', desc: true };
    const column = this.sort.col && columns.find(c => c[0] === this.sort.col);
    const by = column ? column[2] : t => t.title.toLowerCase();
    const desc = column ? this.sort.desc : false;
    // Sprint review with no sort: done, then in progress, then to do.
    const reviewRank = t => ({ done: 0, in_progress: 1, todo: 2 })[t.category] ?? 1;
    shown.sort((a, b) => {
      // Then by epic, then by context (the [labels] a title starts with),
      // each A to Z with none last, then newest first.
      if (review && !column) {
        const by2 = (x, y) => (!x) - (!y) || x.localeCompare(y, undefined, { sensitivity: 'base' });
        return reviewRank(a) - reviewRank(b) || by2(a.epic || '', b.epic || '') || by2(titleContext(a.title), titleContext(b.title)) || b.seq - a.seq;
      }
      const x = by(a), y = by(b);
      const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      return (desc ? -c : c) || b.seq - a.seq;
    });
    const table = el('table', `tickets-table list-${this.list}`);
    const head = el('tr');
    // Each column's heading: its name, a sort button (↑ ↓, or ↕ when the
    // list is sorted by another column) and a funnel with that column's filter
    // (lit while it hides something). Key filters by type.
    const filterOf = { key: 'type', title: 'title', assignee: 'assignee', status: 'status', sprint: 'sprint' };
    const active = {
      type: this.type !== null, title: !!this.titleQ.trim(), assignee: this.who !== null,
      status: this.filtering(), sprint: this.sprintPick !== null,
    };
    for (const [id, name] of columns) {
      const th = el('th', `col-${id}`);
      const cellBox = el('div', 'tickets-th');
      const sorted = this.sort.col === id;
      const first = id === 'key';   // the key starts with the newest first
      // A click goes: one way, the other way, then no sort (by title, A to Z).
      const next = !sorted ? { col: id, desc: first }
        : this.sort.desc === first ? { col: id, desc: !first } : { col: null, desc: false };
      const sort = el('button', 'tickets-th-btn tickets-sort-btn' + (sorted ? ' on' : ''), sorted ? (this.sort.desc ? '↓' : '↑') : '↕');
      sort.type = 'button';
      sort.title = next.col ? `Sort by ${name.toLowerCase()}${next.desc ? ' (descending)' : ''}` : review ? 'Back to done, in progress, then to do' : 'No sort: by title, A to Z';
      sort.onclick = e => {
        e.stopPropagation();
        this.sort = next;
        this.renderList();
      };
      cellBox.append(el('span', 'tickets-th-name', name), sort);
      // Key: open or close every story's subtasks at once.
      if (id === 'key') cellBox.prepend(this.expandAllButton(shown));
      const only = filterOf[id];
      if (only) {
        const f = el('button', 'tickets-th-btn tickets-th-filter' + (active[only] ? ' on' : ''));
        f.type = 'button';
        f.innerHTML = FUNNEL;
        f.title = active[only] ? `Filtering by ${only}` : `Filter by ${only}`;
        f.onclick = e => { e.stopPropagation(); this.openMenu(f, 'filter:' + only, menu => this.fillFilterMenu(menu, { only })); };
        cellBox.append(f);
      }
      th.append(cellBox);
      th.onclick = () => sort.click();
      head.appendChild(th);
    }
    const thead = el('thead');
    thead.appendChild(head);
    const body = el('tbody');
    // Grouped by epic, like PM's sheet: epics by name, then the tickets
    // without one. A click on an epic's row folds it (remembered).
    const groups = new Map();
    for (const t of shown) {
      const name = t.epic || '';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(t);
    }
    const names = [...groups.keys()].sort((a, b) => (!a) - (!b) || a.localeCompare(b));
    // Sprint review: one list, not grouped by epic.
    if (review) { groups.clear(); groups.set('', shown); names.splice(0, names.length, ''); }
    names.forEach((name, gi) => {
      const list = groups.get(name);
      const folded = this.foldedEpics.has(name);
      // A gap between epics, so each one's start and end are plain to see.
      if (gi) {
        const gap = el('tr', 'tickets-gap');
        const gtd = el('td');
        gtd.colSpan = this.columns().length;
        gap.append(gtd);
        body.appendChild(gap);
      }
      if (review) { this.addRows(body, list); return; }
      const tr = el('tr', 'tickets-group' + (folded ? ' folded' : ''));
      const td = el('td');
      td.colSpan = this.columns().length;
      const chev = el('span', 'tickets-expand' + (folded ? '' : ' open'));
      chev.innerHTML = CHEVRON;
      const done = list.filter(t => t.category === 'done').length;
      td.append(chev, name ? epicTag(name, 'tickets-group-name') : el('span', 'tickets-group-name tickets-group-none', '⚑ No epic'),
        el('span', 'tickets-group-count', `${list.length} ticket${list.length === 1 ? '' : 's'}` + (done ? ` · ${done} done` : '')));
      tr.append(td);
      tr.title = folded ? 'Show this epic\'s tickets' : 'Hide this epic\'s tickets';
      tr.onclick = () => {
        if (folded) this.foldedEpics.delete(name); else this.foldedEpics.add(name);
        try { localStorage.setItem('pmTicketFoldedEpics', JSON.stringify([...this.foldedEpics])); } catch { /* this run only */ }
        this.renderList();
      };
      body.appendChild(tr);
      if (folded) return;
      this.addRows(body, list);
    });
    table.append(thead, body);
    this.finishList(table, shown, d, q, review);
  }

  // A list's rows, each story's subtasks under it when open.
  addRows(body, list) {
    {
      let last = null;
      for (const t of list) {
        // A story you are only in through a subtask opens by itself the
        // first time, so your subtask shows; you can close it as usual.
        if (t.viaSubtask && !this.viaSeen.has(t.key)) { this.viaSeen.add(t.key); this.expanded.add(t.key); if (!this.subs.get(t.key)) this.loadSubs(t.key); }
        last = this.row(t);
        body.appendChild(last);
        if (this.expanded.has(t.key)) {
          const subs = this.subRows(t);
          if (subs.length) last.classList.add('expanded');
          subs[0]?.classList.add('sub-first');
          if (subs.length) { subs[subs.length - 1].classList.add('sub-last'); last = subs[subs.length - 1]; }
          for (const r of subs) body.appendChild(r);
        }
      }
      last?.classList.add('group-end');
    }
  }

  finishList(table, shown, d, q, review) {
    const frag = document.createDocumentFragment();
    if (review) frag.appendChild(this.reviewBar(shown));
    // The search right over the Key and Title columns, as wide as the table.
    // The same field every time, so typing in it goes on.
    const typing = document.activeElement === this.search;
    const at = typing ? [this.search.selectionStart, this.search.selectionEnd] : null;
    const wrap = el('div', 'tickets-table-wrap');
    const searchRow = el('div', 'tickets-search-row');
    searchRow.append(this.search);
    wrap.append(searchRow, table);
    frag.appendChild(wrap);
    if (!shown.length) frag.appendChild(el('div', 'gallery-note', q || this.type || this.filtering() ? 'No ticket matches.' : this.list === 'sprint' ? 'You have no tickets in an open sprint.' : review ? 'No tickets in this sprint.' : 'No open tickets.'));
    if (d.total > d.items.length) frag.appendChild(el('div', 'gallery-note', `Showing ${d.items.length} of ${d.total} tickets.`));
    this.listBox.replaceChildren(frag);
    if (typing) { this.search.focus(); try { this.search.setSelectionRange(...at); } catch { /* fine */ } }
  }

  // This sprint's list needs no Sprint column: every ticket is in it.
  columns() {
    // Priority: only on Sprint (your own tickets).
    return TICKET_COLUMNS.filter(c => !(['sprint', 'assignee'].includes(c[0]) && this.list === 'sprint') && !(c[0] === 'sprint' && this.list === 'review') && !(c[0] === 'priority' && this.list !== 'sprint'));
  }

  // The small robot-head button after a key: starts an agent on the ticket.
  // The row wraps into its key, the view goes to the Hub, and the ticket
  // flies into the message box (app.js onStart). Always in view.
  agentButton(t) {
    // An agent on the Hub already works on this ticket: the button is that
    // agent (filled, in its state's colour) and opens it.
    const agent = this.agentFor?.(t.key);
    if (agent) {
      const b = el('button', `tickets-agent has-agent agent-${agent.status || 'idle'}`);
      b.type = 'button';
      b.innerHTML = ROBOT;
      b.title = `${t.key} has an agent: "${agent.title || 'Agent'}" (${agentStateText(agent)}). Click to open it.`;
      b.onclick = e => { e.stopPropagation(); this.onOpenAgent?.(agent.id, t.key, b); this.closeDetail(); };
      return b;
    }
    const b = el('button', 'tickets-agent');
    b.type = 'button';
    b.innerHTML = ROBOT;
    b.title = `Start an agent on ${t.key}: its link goes on the Hub's message box, where you say what to do`;
    b.onclick = e => { e.stopPropagation(); this.onStart?.(t, { row: b.closest('tr'), key: b.closest('td') }); };
    return b;
  }

  // The key as a link that opens the details (a second click closes them).
  keyButton(t) {
    const b = el('button', 'tickets-key', shortKey(t.key));
    b.type = 'button';
    b.title = `${t.key}: show the details`;
    b.onclick = e => {
      e.stopPropagation();
      if (this.selected === t.key) { this.closeDetail(); return; }
      this.select(t);
    };
    return b;
  }

  row(t) {
    const story = isStory(t);
    const tr = el('tr', 'tickets-row' + (this.selected === t.key ? ' selected' : '') + (t.category === 'done' ? ' done' : '') + (story ? ' story' : '') + (t.viaSubtask ? ' via-subtask' : ''));
    tr.dataset.key = t.key;
    const cell = (cls, ...kids) => { const td = el('td', cls); td.append(...kids); return td; };
    const key = cell('col-key');
    if (story) {
      const open = this.expanded.has(t.key);
      const chev = el('button', 'tickets-expand' + (open ? ' open' : ''));
      chev.type = 'button';
      chev.innerHTML = CHEVRON;
      chev.title = open ? 'Hide the subtasks' : 'Show the subtasks';
      chev.onclick = e => { e.stopPropagation(); this.toggleSubs(t); };
      key.append(chev);
    } else key.append(el('span', 'tickets-expand-gap'));
    key.append(typeIcon(t.type), this.keyButton(t), this.notifBell(t), ...(this.list === 'review' ? [] : [this.agentButton(t)]));
    // The title's text opens the ticket's details, like its key; the rest of
    // the row (the cell around the text too) shows or hides the subtasks.
    // What changed since you last saw it (changesOf) shows its old value,
    // which then bounces into the new one.
    const was = this.changesOf(t);
    const text = ticketTitle(t.title, 'tickets-title-link');
    text.onclick = e => { e.stopPropagation(); this.select(t); };
    const title = cell('col-title', was?.title !== undefined ? this.morph(text, ticketTitle(was.title, 'tickets-title-link')) : text);
    // Someone else's story, here because one of its subtasks is yours.
    if (t.viaSubtask) title.prepend(el('span', 'tickets-via', `${t.assignee ? t.assignee.split(' ')[0] + "'s" : 'Unassigned'} story`));
    const status = this.statusButton(t);
    tr.append(
      key,
      title,
      cell('col-status', was?.status !== undefined ? this.morph(status, this.oldStatus(was)) : status));
    if (this.list === 'sprint') tr.insertBefore(cell('col-priority', this.priorityPicker(t)), tr.querySelector('.col-status'));
    if (this.list !== 'sprint') {
      const who = personLabel(t.assignee);
      const whoWas = was?.assignee !== undefined ? personLabel(was.assignee) : null;
      tr.insertBefore(cell('col-assignee', whoWas ? this.morph(who, whoWas) : who), tr.querySelector('.col-status'));
      const sprint = el('span', null, t.sprint);
      if (this.list !== 'review') tr.append(cell('col-sprint', was?.sprint !== undefined ? this.morph(sprint, el('span', null, was.sprint)) : sprint));
    }
    tr.title = story ? `${t.title}\n(the title opens the ticket; the rest of the row shows or hides the subtasks)` : t.title;
    if (t.viaSubtask) tr.title = `${t.title}\n${t.assignee ? t.assignee + ' has this story' : 'Nobody has this story'}; it is here because you have a subtask in it, shown below it.`;
    if (story) tr.onclick = e => { if (!e.target.closest('a, button, td.col-status, td.col-priority')) this.toggleSubs(t); };
    return tr;
  }

  // The rows under an open Story: its subtasks, or what is happening.
  subRows(parent) {
    const d = this.subs.get(parent.key);
    const note = text => {
      const tr = el('tr', 'tickets-subnote');
      const td = el('td', null, text);
      td.colSpan = this.columns().length;
      tr.append(td);
      return [tr];
    };
    if (!d || (d.loading && !d.items)) return note('Reading the subtasks…');
    if (d.error && !d.items) return note(d.error);
    if (!d.items.length) return [];
    // Under a story you are only in through a subtask: just your subtasks.
    // On Sprint: only your own subtasks, under any story. The story's panel
    // (its key or title) still lists all of them.
    const me = this.list === 'sprint' ? this.data.sprint?.me : '';
    const mine = d.items.filter(s => !me || s.assigneeId === me);
    if (!mine.length) return note(`None of its ${d.items.length} subtask${d.items.length === 1 ? ' is' : 's are'} yours: open the story to see them.`);
    const items = mine.filter(s => this.shows(s));
    if (!items.length) return note(`All ${mine.length} subtasks are hidden by the status filter.`);
    return items.map(s => {
      const tr = el('tr', 'tickets-row tickets-subrow' + (this.selected === s.key ? ' selected' : '') + (s.done ? ' done' : ''));
      tr.dataset.key = s.key;
      const cell = (cls, ...kids) => { const td = el('td', cls); td.append(...kids); return td; };
      const icon = el('span', 'tickets-type-icon');
      icon.innerHTML = SUBTASK_ICON;
      icon.title = 'Subtask';
      const keyBtn = this.keyButton({ ...s, type: 'Subtask', parentKey: parent.key });
      tr.append(
        // (No chevron gap: the row's own indent already steps it in, and the
        // agent button needs the room.)
        cell('col-key', icon, keyBtn, ...(this.list === 'review' ? [] : [this.agentButton({ ...s, parentKey: parent.key })])),
        (() => { const x = ticketTitle(s.title, 'tickets-sub-title tickets-title-link'); x.onclick = e => { e.stopPropagation(); this.select({ ...s, type: 'Subtask', parentKey: parent.key }); }; s._was = this.changesOf(s); return cell('col-title', s._was?.title !== undefined ? this.morph(x, ticketTitle(s._was.title, 'tickets-sub-title tickets-title-link')) : x); })(),
        cell('col-status', s._was?.status !== undefined ? this.morph(this.statusButton(s), this.oldStatus(s._was)) : this.statusButton(s)));
      if (this.list === 'sprint') tr.insertBefore(cell('col-priority', this.priorityPicker({ ...s, type: 'Subtask', parentKey: parent.key })), tr.querySelector('.col-status'));
      if (this.list !== 'sprint') {
        tr.insertBefore(cell('col-assignee', personLabel(s.assignee, '')), tr.querySelector('.col-status'));
        if (this.list !== 'review') tr.append(cell('col-sprint'));
      }
      tr.title = s.title;
      return tr;
    });
  }

  // The ⌄⌄ button in the Key heading: every story in the list (in an open
  // epic) shows its subtasks, or, when they all do, none.
  expandAllButton(shown) {
    const stories = shown.filter(t => isStory(t) && !this.foldedEpics.has(t.epic || ''));
    const allOpen = stories.length > 0 && stories.every(t => this.expanded.has(t.key));
    const b = el('button', 'tickets-th-btn tickets-expand-all' + (allOpen ? ' open' : ''));
    b.type = 'button';
    b.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 2.5l3 3 3-3M3 6.5l3 3 3-3" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    b.title = allOpen ? 'Hide every story\'s subtasks' : `Show the subtasks of every story (${stories.length})`;
    b.disabled = !stories.length;
    b.onclick = e => {
      e.stopPropagation();
      if (allOpen) for (const t of stories) this.expanded.delete(t.key);
      else for (const t of stories) if (!this.expanded.has(t.key)) { this.expanded.add(t.key); this.loadSubs(t.key); }
      this.renderList();
    };
    return b;
  }

  toggleSubs(t) {
    if (this.expanded.has(t.key)) this.expanded.delete(t.key);
    else {
      this.expanded.add(t.key);
      this.loadSubs(t.key);
    }
    this.renderList();
  }

  async loadSubs(key) {
    const d = this.subs.get(key) || {};
    if (d.loading) return;
    this.subs.set(key, { ...d, loading: true, error: null });
    const r = await window.deck.pmSubtasks(key).catch(err => ({ error: String(err?.message || err) }));
    if (r?.notConnected) return this.setConnected({ connected: false });
    const now = this.subs.get(key) || {};
    this.subs.set(key, Array.isArray(r) ? { items: r, loading: false } : { ...now, loading: false, error: r?.error || 'PM sent no subtasks.' });
    // A story you are only in through a subtask shows or hides by its
    // subtasks (showsRow), so the list draws again for it too.
    if (this.expanded.has(key) || this.items().some(t => t.key === key && t.viaSubtask)) this.renderList();
  }

  // ---------- statuses ----------

  // A ticket's status as a button: a click lists the project's statuses.
  statusButton(t) {
    const b = el('button', `tickets-status status-${t.category || 'todo'}` + (t.saving ? ' saving' : ''));
    b.type = 'button';
    b.append(el('span', null, t.status), el('span', 'tickets-status-caret', '▾'));
    b.title = 'Change the status';
    b.onclick = e => { e.stopPropagation(); e.preventDefault(); this.openStatusMenu(b, t); };
    return b;
  }

  async projectStatuses(project) {
    if (this.statusLists.has(project)) return this.statusLists.get(project);
    const r = await window.deck.pmStatuses(project).catch(err => ({ error: String(err?.message || err) }));
    if (!Array.isArray(r)) throw new Error(r?.error || 'PM sent no statuses.');
    this.statusLists.set(project, r);
    return r;
  }

  closeStatusMenu() {
    this.menu?.remove();
    this.menu = null;
    document.removeEventListener('mousedown', this.menuAway, true);
    document.removeEventListener('keydown', this.menuKey, true);
  }

  // A small menu under (or above) an element: fill(menu) puts its items in,
  // and may wait for PM first. A second click on the same element closes it.
  openMenu(anchor, key, fill) {
    const again = this.menu?.dataset.key === key;
    this.closeStatusMenu();
    if (again) return;
    const menu = el('div', 'tickets-status-menu');
    menu.dataset.key = key;
    menu.append(el('div', 'gallery-note', 'Reading…'));
    document.body.appendChild(menu);
    this.menu = menu;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      menu.style.maxHeight = '';
      const h = menu.offsetHeight;
      const below = window.innerHeight - r.bottom - 8;
      const down = below >= Math.min(h, 140) || below > r.top;
      menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = (down ? r.bottom + 4 : Math.max(8, r.top - h - 4)) + 'px';
      menu.style.maxHeight = Math.max(160, down ? below : r.top - 12) + 'px';
    };
    place();
    this.menuAway = e => { if (!menu.contains(e.target) && !anchor.contains(e.target)) this.closeStatusMenu(); };
    this.menuKey = e => { if (e.key === 'Escape') { e.stopPropagation(); this.closeStatusMenu(); } };
    document.addEventListener('mousedown', this.menuAway, true);
    document.addEventListener('keydown', this.menuKey, true);
    Promise.resolve().then(() => fill(menu)).then(() => {
      if (this.menu !== menu) return;
      place();
      menu.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
    }).catch(err => { if (this.menu === menu) menu.replaceChildren(el('div', 'tickets-error', err.message)); });
  }

  // A list of people in a menu (from openMenu): each with their mark.
  // names: [value, label] ('' = Unassigned); a click calls onPick(value).
  // The items keep the focus where it is (a field being typed in).
  fillPeopleMenu(menu, names, current, onPick, { search } = {}) {
    menu.classList.add('tickets-people-menu');
    return this.fillChoiceMenu(menu, {
      choices: names.map(([value, label]) => ({ value, label, faint: !value, icon: () => personAvatar(value) })),
      value: current, onPick, search: search ?? names.length > 8, placeholder: 'Search people…',
    });
  }

  openStatusMenu(btn, t) {
    this.openMenu(btn, 'status:' + t.key, async menu => {
      const project = t.project || t.key.split('-')[0];
      const [all, flows] = await Promise.all([
        this.projectStatuses(project),
        t.subtask ? null : window.deck.pmWorkflows(project).catch(() => null),
      ]);
      if (this.menu !== menu) return;
      menu.replaceChildren();
      // Only the moves PM's workflow allows from the current status, like PM's
      // website (pmclient.js workflows): a restricted scheme lists its
      // transitions and the statuses reachable from any status; an open one,
      // or a type without a scheme, allows every status (the current one
      // ticked). A restricted workflow lists only where it can go: not the
      // current status, under a line that names it.
      const scheme = flows?.byType?.[t.typeId] || flows?.byName?.[String(t.type || '').toLowerCase()];
      let list = statusChoices(all);
      if (scheme && scheme.mode !== 'open') {
        const current = t.statusId || all.find(s => s.name === t.status)?.id;
        const next = new Set(scheme.allowFromAny);
        if (current) {
          for (const tr of scheme.transitions) if (tr.from === current) next.add(tr.to);
        } else if (scheme.initial) next.add(scheme.initial);
        list = list.filter(s => s.id !== current && next.has(s.id) && scheme.statusIds.includes(s.id));
        menu.append(el('div', 'tickets-status-from', `From ${t.status} to:`));
        if (!list.length) menu.append(el('div', 'gallery-note', 'PM\'s workflow allows no other status from here.'));
      }
      // In progress splits in two: the QA statuses (For QA, In QA) under a
      // heading of their own, apart from In Progress and Prepare for Trunk.
      const qa = s => /\bqa\b/i.test(s.name);
      const groups = [
        ['To do', s => s.category === 'todo'],
        ['In progress', s => s.category === 'in_progress' && !qa(s)],
        ['QA', s => s.category === 'in_progress' && qa(s)],
        ['Done', s => s.category === 'done'],
      ];
      for (const [label, has] of groups) {
        const group = list.filter(has);
        if (!group.length) continue;
        menu.append(el('div', 'tickets-status-group', label));
        for (const st of group) {
          const item = el('button', 'tickets-status-item' + (st.id === t.statusId || (!t.statusId && st.name === t.status) ? ' on' : ''));
          item.type = 'button';
          item.append(el('span', `tickets-status status-${st.category}`, st.name));
          item.onclick = () => { this.closeStatusMenu(); this.changeStatus(t, st); };
          menu.append(item);
        }
      }
    });
  }

  // Every copy of a ticket the view holds (the lists, the subtask rows, the
  // details), so a change shows everywhere at once.
  copies(key) {
    const out = [];
    for (const d of Object.values(this.data)) for (const t of d.items || []) if (t.key === key) out.push(t);
    for (const d of this.subs.values()) for (const t of d.items || []) if (t.key === key) out.push(t);
    const dt = this.detailTicket;
    if (dt?.key === key) out.push(dt);
    for (const t of dt?.subtasks || []) if (t.key === key) out.push(t);
    for (const t of dt?.tasks || []) if (t.key === key) out.push(t);
    return out;
  }

  // The Haiku box: one request at a time; its answer shows under the box,
  // and the lists (and the open ticket) read PM again after it.
  async runAssist() {
    const text = this.assistInput.value.trim();
    if (!text) return;
    if (this.assistId) { window.deck.pmAssistStop(this.assistId); return; }
    const id = 'assist-' + Date.now();
    this.assistId = id;
    this.assist.classList.add('busy');
    this.assistInput.disabled = true;
    this.assistStep = el('span', 'tickets-assist-step', 'Thinking…');
    const stop = el('button', 'tp-link', 'Stop');
    stop.type = 'button';
    stop.onclick = () => window.deck.pmAssistStop(id);
    const asked = el('div', 'tickets-assist-asked', text);
    const working = el('div', 'tickets-assist-working');
    working.append(el('span', 'pm-signin-spin'), this.assistStep, stop);
    this.assistOut.replaceChildren(asked, working);
    this.assistOut.classList.remove('hidden');
    const r = await window.deck.pmAssist(id, text, { selected: this.selected || null, list: this.list }).catch(err => ({ error: String(err?.message || err) }));
    this.assistId = null;
    this.assist.classList.remove('busy');
    this.assistInput.disabled = false;
    this.assistInput.value = '';
    this.assistInput.focus();
    const answer = el('div', 'tickets-assist-answer' + (r.error ? ' err' : ''));
    if (r.error) answer.textContent = r.error;
    else answer.append(typeof markdown === 'function' ? markdown(r.result) : document.createTextNode(r.result));
    const close = el('button', 'icon tickets-assist-close', '×');
    close.type = 'button';
    close.title = 'Close';
    close.onclick = () => this.assistOut.classList.add('hidden');
    this.assistOut.replaceChildren(close, asked, answer);
    // What it changed shows: the lists and the open ticket read PM again.
    this.load(true);
    if (this.detailTicket && this.selected === this.detailTicket.key) this.select(this.detailTicket);
  }

  // ---------- what changed while you were away ----------
  //
  // The view remembers each ticket as you last saw it (its status, title,
  // assignee and sprint, kept in this window's storage): whenever the list
  // shows while the view is open, and whenever you change something here.
  // A ticket that changed some other way since (someone else, an agent, PM's
  // website) shows its old value when the view opens, which then bounces
  // into the new one, once; after that it is what you saw.
  seenStore() {
    if (!this.seen) {
      try { this.seen = new Map(Object.entries(JSON.parse(localStorage.getItem('pmTicketSeen') || '{}'))); } catch { this.seen = new Map(); }
    }
    return this.seen;
  }
  seenOf(t) {
    return { status: t.status || '', category: t.category || '', title: t.title || '', assignee: t.assignee || '', sprint: t.sprint || '' };
  }
  saveSeen() {
    clearTimeout(this.seenTimer);
    this.seenTimer = setTimeout(() => {
      try { localStorage.setItem('pmTicketSeen', JSON.stringify(Object.fromEntries([...this.seenStore()].slice(-4000)))); } catch { /* this run only */ }
    }, 400);
  }
  remember(t) {
    if (!t?.key || t.saving) return;
    this.seenStore().set(t.key, this.seenOf(t));
    this.saveSeen();
  }
  // The old values of what changed since you saw it, or null; while the
  // view is open it then counts as seen. Hidden, nothing counts as seen.
  changesOf(t) {
    if (!t?.key || t.saving || this.view.classList.contains('hidden')) return null;
    const store = this.seenStore();
    const before = store.get(t.key);
    const now = this.seenOf(t);
    store.set(t.key, now);
    this.saveSeen();
    if (!before) return null;
    const out = {};
    for (const f of ['status', 'title', 'assignee', 'sprint']) if (before[f] !== now[f] && !(f === 'sprint' && !now.sprint && !before.sprint)) out[f] = before[f];
    if (!Object.keys(out).length) return null;
    out.category = before.category;
    return out;
  }
  oldStatus(was) {
    const s = el('span', `tickets-status status-${was.category || 'todo'}`);
    s.append(el('span', null, was.status));
    return s;
  }
  // The new value sits where it goes, hidden; the old one over it. After a
  // moment (one change after the other, down the list) the old one shrinks
  // away and the new one bounces in.
  morph(now, old) {
    const box = el('span', 'morph');
    old.classList.add('morph-old');
    now.style.opacity = '0';
    box.append(now, old);
    const delay = 500 + Math.min(this.morphs = (this.morphs || 0) + 1, 25) * 110;
    clearTimeout(this.morphReset);
    this.morphReset = setTimeout(() => { this.morphs = 0; }, 1500);
    setTimeout(() => {
      if (!box.isConnected) { now.style.opacity = ''; return; }
      old.animate([{ opacity: 1, transform: 'translateY(-50%) scale(1)' }, { opacity: 0, transform: 'translateY(-50%) scale(0.55)', filter: 'blur(2px)' }],
        { duration: 280, easing: 'ease-in', fill: 'forwards' });
      const a = now.animate([
        { opacity: 0, transform: 'scale(0.45)' },
        { opacity: 1, transform: 'scale(1.18)', offset: 0.55 },
        { opacity: 1, transform: 'scale(0.93)', offset: 0.78 },
        { opacity: 1, transform: 'scale(1)' },
      ], { duration: 650, delay: 140, easing: 'ease-out', fill: 'both' });
      a.finished.then(() => { now.style.opacity = ''; a.cancel(); old.remove(); }).catch(() => {});
      window.uiSound?.('tick');
    }, delay);
    return box;
  }

  async changeStatus(t, st) {
    if (st.id === t.statusId) return;
    const fields = ['statusId', 'status', 'category', 'color', 'textColor', 'done'];
    const before = Object.fromEntries(fields.map(f => [f, t[f]]));
    const apply = v => { for (const c of this.copies(t.key)) Object.assign(c, v); this.redraw(); };
    apply({ statusId: st.id, status: st.name, category: st.category, color: st.color, textColor: st.text, done: st.category === 'done', saving: true });
    const r = await window.deck.pmSetStatus({ key: t.key, id: t.id, project: t.project || t.key.split('-')[0], statusId: st.id, subtask: !!t.subtask })
      .catch(err => ({ error: String(err?.message || err) }));
    if (r?.notConnected) return this.setConnected({ connected: false });
    if (r?.error) {
      apply({ ...before, saving: false });
      this.renderWhen(`${t.key}: ${r.error}`);
      // The whole of PM's answer (the line above is cut to fit).
      this.lastStatusError = { key: t.key, from: before.status, to: st.name, type: t.type, error: r.error };
      window.toast?.(`${t.key}: ${r.error}`);
      return;
    }
    // Your own change is what you saw: remembered before the list redraws, so it does not play as news.
    for (const c of this.copies(t.key)) { Object.assign(c, { ...r, saving: false }); this.remember(c); }
    this.redraw();
    try { localStorage.setItem('pmTicketLists', JSON.stringify(this.data)); } catch { /* shown anyway */ }
  }

  // A deleted ticket leaves every list and every story's subtasks at once
  // (the lists read PM again after).
  forget(key) {
    for (const d of Object.values(this.data)) if (d.items) d.items = d.items.filter(t => t.key !== key);
    for (const d of this.subs.values()) if (d.items) d.items = d.items.filter(t => t.key !== key);
    const dt = this.detailTicket;
    if (dt?.subtasks) dt.subtasks = dt.subtasks.filter(t => t.key !== key);
    this.renderList();
  }

  redraw() {
    this.renderList();
    if (this.detailTicket && this.selected === this.detailTicket.key) this.renderDetail(this.detailTicket, null);
  }

  // A ticket opened from anywhere else in the app (a PM link on a tile or in
  // a chat): its panel pops up over everything, without leaving where you
  // are. closeDetail puts the panel back in the Tickets view.
  popOut(t) {
    if (!this.globalHost) {
      this.globalHost = el('div', 'ticket-overlay hidden');
      const backdrop = el('div', 'ticket-overlay-backdrop');
      backdrop.onclick = () => this.closeDetail();
      this.globalHost.append(backdrop);
      document.body.append(this.globalHost);
    }
    this.global = true;
    this.globalHost.append(this.detail);
    this.detail.classList.add('global');
    this.globalHost.classList.remove('hidden');
    this.select(t);
  }

  closeDetail() {
    if (this.closing) return;
    const into = this.morphFrom;
    this.morphFrom = null;
    const open = this.global ? !this.globalHost?.classList.contains('hidden') : this.view.classList.contains('detail-open');
    // The same sound as leaving an agent.
    if (open && this.detailTicket) window.uiSound?.('close');
    if (into?.isConnected && open && visibleRect(into)) {
      this.selected = null;
      let run = null;
      const finish = () => { if (this.closing !== finish && this.closing !== null) return; this.closing = null; run?.done(); this.finishClose(); };
      this.closing = finish;
      morphClose(this.detail, into, { backdrop: this.global ? this.globalHost.querySelector('.ticket-overlay-backdrop') : this.backdrop })
        .then(r => { run = r; if (this.closing === finish) finish(); else r.done(); });
      return;
    }
    this.finishClose();
  }

  finishClose() {
    if (this.global) {
      this.global = false;
      this.globalHost.classList.add('hidden');
      this.detail.classList.remove('global');
      this.bodyEl.append(this.detail);
    }
    this.selected = null;
    this.detailTicket = null;
    this.view.classList.remove('detail-open');
    for (const r of this.listBox.querySelectorAll('.tickets-row')) r.classList.remove('selected');
    this.showDetailEmpty();
  }

  showDetailEmpty() {
    this.detail.replaceChildren(el('div', 'gallery-note', 'Pick a ticket to see its description and subtasks.'));
  }

  async select(t) {
    // Closing still: done at once.
    if (this.closing) {
      const c = this.closing;
      this.closing = null;
      for (const a of this.detail.getAnimations()) a.cancel();
      this.detail.style.transformOrigin = this.detail.style.pointerEvents = '';
      c();
    }
    const wasOpen = this.global ? !this.globalHost.classList.contains('hidden') && this.detailTicket : this.view.classList.contains('detail-open');
    const from = wasOpen ? null : lastPressed();
    this.selected = t.key;
    this.view.classList.add('detail-open');
    // The same sound as opening an agent.
    if (!wasOpen) window.uiSound?.('open');
    if (from) { this.morphFrom = from; requestAnimationFrame(() => morphOpen(this.detail, from, { backdrop: this.global ? this.globalHost.querySelector('.ticket-overlay-backdrop') : this.backdrop })); }
    else if (!wasOpen) this.morphFrom = null;
    for (const r of this.listBox.querySelectorAll('.tickets-row')) r.classList.toggle('selected', r.dataset.key === t.key);
    this.renderDetail(t, null);
    const full = await window.deck.pmTicket(t.key).catch(err => ({ error: String(err?.message || err) }));
    if (this.selected !== t.key) return;
    // PM ended the sign-in meanwhile: sign in again, then this ticket opens.
    if (full.notConnected) {
      if (window.pmSignIn && await window.pmSignIn(t.key)) return this.select(t);
      return this.setConnected({ connected: false });
    }
    if (!full.error && full.subtasks?.length) this.subs.set(full.key, { items: full.subtasks, loading: false });
    if (!full.error && t.parentKey && !full.parentKey) full.parentKey = t.parentKey;
    this.renderDetail(full.error ? t : full, full.error || null);
    if (!full.error && this.expanded.has(full.key)) this.renderList();
  }
}

window.TicketsView = TicketsView;
