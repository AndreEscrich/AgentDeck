// The SVN commands of the Hub's Git section, for a repository that is an
// SVN working copy: the same calls as gitpanel.js, with the same results, so
// the section (renderer/gitpanel.js) shows SVN the same way. main.js picks
// this module or gitpanel.js by the folder (see vcsFor in main.js).
//
// What it works on: the folder the agent is in, widened up to where its
// branch starts locally. In a checkout of trunk with one folder switched to
// a branch (MergeTavern with Unity on branches/x/Unity, as TactileSVN does
// it), an agent in Unity works on Unity and its branch x. The repository
// must use the trunk / branches layout (^/<project>/trunk,
// ^/<project>/branches/<name>).
//
// How SVN differs from git, and what the section's buttons do here:
// - There is no local commit: Push commits the ticked files straight to the
//   server (svn commit), and there is never anything "not pushed yet".
// - Pull is svn update. Its count (behind) is how many revisions the branch
//   has on the server after the folder's revision; asking the server is the
//   sync (fetch), as with git.
// - A branch is a folder on the server: Branch copies the current branch
//   there (svn copy, a commit), then switches the folder to it. As with git,
//   only once the folder is up to date with the server.
// - Switch is svn switch; Merge is svn merge of the other branch's same
//   folder, into a working copy with no changes (so Abort merge can revert
//   everything); Push commits the result.
// - Branches are listed with who made them (the author of the copy that
//   made the branch, looked up once per branch and kept), and whether that
//   is you (your names from git and Windows, compared with SVN's authors).
//
// --non-interactive makes svn fail at once when it needs a password, so
// nothing waits for input nobody can type; your SSH key still works.

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');

const trace = new AsyncLocalStorage();
const WRITES = new Set(['add', 'commit', 'update', 'switch', 'copy', 'merge', 'revert', 'resolve', 'delete']);
function traced(fn) {
  return (...args) => {
    const log = [];
    return trace.run(log, async () => {
      try { return { ...(await fn(...args)), log }; } catch (err) { err.log = log; throw err; }
    });
  };
}
function note(text) { trace.getStore()?.push({ cmd: text, out: '', ok: true }); }

// Nothing here can remove or rewrite anything on the server: every svn call
// is checked first. Only these commands run. Reaching the server they only
// read, or commit your ticked files (commit), or make a new branch (copy, to
// a branches/<name> that does not exist yet). delete only marks files of
// this working copy (never a URL); no move, mkdir, import, lock, property
// or log message (revprop) change, relocate, or forced overwrite.
const ALLOWED = new Set(['info', 'status', 'diff', 'log', 'list', 'add', 'commit', 'update', 'switch', 'copy', 'merge', 'revert', 'resolve', 'delete', 'propget']);
const isUrl = a => /^[a-z][a-z0-9+.-]*:\/\//i.test(a) || a.startsWith('^/');
function serverSafe(args, paths = []) {
  const [cmd, ...rest] = args;
  const refuse = why => { throw new Error(`Refused: ${why}. The Git section never changes or removes anything on the SVN server except committing your files and making new branches.`); };
  if (!ALLOWED.has(cmd)) refuse(`svn ${cmd} is not one of the commands this section runs`);
  if (rest.some(a => /^--(revprop|with-revprop|relocate|ignore-ancestry|record-only|reintegrate)/.test(a))) refuse(`svn ${cmd} ${rest.filter(a => a.startsWith('--')).join(' ')}`);
  if (rest.includes('--force') && !['add', 'delete'].includes(cmd)) refuse(`svn ${cmd} --force`);
  if (['delete', 'add', 'revert', 'resolve', 'commit', 'update'].includes(cmd) && [...rest, ...paths].some(isUrl)) refuse(`svn ${cmd} of a server path`);
  if (cmd === 'copy') {
    const plain = rest.filter((a, i) => !a.startsWith('-') && rest[i - 1] !== '-m');
    if (plain.length !== 2 || !plain.every(isUrl) || !/\/branches\/[\w.-]+$/.test(plain[1])) refuse('svn copy may only make a new branch under branches/');
  }
}

// show: the paths a --targets file holds, for the Output log. partial: what
// svn printed even when it failed on some paths (svn info of a file svn
// does not know).
function svn(cwd, args, { timeout = 60000, show = null, partial = false } = {}) {
  try { serverSafe(args, show || []); } catch (err) { return Promise.reject(err); }
  return new Promise((resolve, reject) => {
    execFile('svn', ['--non-interactive', ...args], {
      cwd, timeout, windowsHide: true, maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    }, (err, stdout, stderr) => {
      const log = trace.getStore();
      if (log && WRITES.has(args[0])) {
        const at = args.indexOf('--targets');
        const shown = (at >= 0 ? args.slice(0, at) : args).map(a => (/[\s"']/.test(a) ? JSON.stringify(a) : a));
        if (show) shown.push(...show.slice(0, 8).map(a => (/[\s"']/.test(a) ? JSON.stringify(a) : a)), ...(show.length > 8 ? [`(and ${show.length - 8} more)`] : []));
        log.push({ cmd: 'svn ' + shown.join(' '), out: (String(stdout || '') + String(stderr || '')).trim().slice(-4000), ok: !err });
      }
      // svn ends its own lines with \r\n on Windows.
      if (!err || (partial && stdout)) return resolve(String(stdout).replace(/\r\n/g, '\n'));
      const lines = String(stderr || err.message || 'svn failed').trim().split('\n').filter(l => !/^svn: E200009|^svn: E205011/.test(l));
      reject(new Error(lines.slice(-6).join('\n') || 'svn failed'));
    });
  });
}

// Many paths for one command, in a file (the command line has a length limit).
async function withTargets(cwd, args, paths, opts) {
  const file = path.join(os.tmpdir(), `agentdeck-svn-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(file, paths.join('\n'), 'utf8');
  try { return await svn(cwd, [...args, '--targets', file], { ...opts, show: paths }); } finally { fs.rmSync(file, { force: true }); }
}

// svn diff takes no --targets file: the paths go on the command line, some
// at a time.
async function diffOf(cwd, paths) {
  let text = '';
  for (let i = 0; i < paths.length; i += 80) text += await svn(cwd, ['diff', '--git', '--', ...paths.slice(i, i + 80)], { timeout: 120000 });
  return text;
}

const unxml = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (xml, name) => { const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml); return m ? unxml(m[1]) : ''; };
const attr = (xml, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(xml); return m ? unxml(m[1]) : ''; };

// "3 days ago", as git says it.
function ago(date) {
  const s = Math.max(0, (Date.now() - new Date(date).getTime()) / 1000);
  const [n, unit] = s < 60 ? [s, 'second'] : s < 3600 ? [s / 60, 'minute'] : s < 86400 ? [s / 3600, 'hour'] : s < 14 * 86400 ? [s / 86400, 'day'] : s < 60 * 86400 ? [s / 604800, 'week'] : s < 365 * 86400 ? [s / 2592000, 'month'] : [s / 31536000, 'year'];
  const k = Math.max(1, Math.round(n));
  return `${k} ${unit}${k === 1 ? '' : 's'} ago`;
}

// ---------- where we are ----------

// The folder to work on and its place on the server:
// { dir, rev, repoRoot, base (the project's URL, ending in /), branch
// ('trunk' or a branch name), branchPath ('trunk' | 'branches/<name>'),
// sub (the folder inside the branch, '' or 'Unity') }.
const scopes = new Map();
async function scopeOf(cwd) {
  if (!cwd || !fs.existsSync(cwd)) throw new Error('The folder does not exist.');
  const here = path.resolve(cwd);
  const hit = scopes.get(here);
  if (hit && Date.now() - hit.at < 15000) return hit.scope;
  const info = await svn(here, ['info', '--xml', here]);
  const wcRoot = path.resolve(tag(info, 'wcroot-abspath') || here);
  const repoRoot = tag(info, 'root');
  const rel = decodeURIComponent(tag(info, 'relative-url').replace(/^\^\//, ''));
  const m = /^(.*?)(trunk|branches\/[^/]+)(?:\/(.*))?$/.exec(rel);
  if (!m) throw new Error(`This SVN folder (^/${rel}) is not in a trunk or branches folder, so its branches cannot be shown.`);
  const [, project, branchPath, inner = ''] = m;
  // Up from here while the parent is still on the same branch: the folder
  // where the branch starts locally (a switched folder, or the checkout).
  let dir = here;
  let sub = inner;
  if (inner) {
    const parts = inner.split('/');
    const ups = [];
    for (let d = here, i = parts.length; i > 0 && path.resolve(d) !== wcRoot; i--) { d = path.dirname(d); ups.push(d); }
    const infos = ups.length ? await svn(here, ['info', '--xml', ...ups]).catch(() => '') : '';
    const urlOf = new Map([...infos.matchAll(/<entry[\s\S]*?<\/entry>/g)].map(e => [path.resolve(attr(e[0], 'path')), decodeURIComponent(tag(e[0], 'relative-url').replace(/^\^\//, ''))]));
    for (const d of ups) {
      const u = urlOf.get(path.resolve(d));
      if (!u || !(u === project + branchPath || u.startsWith(project + branchPath + '/'))) break;
      dir = d;
      sub = u.slice((project + branchPath).length).replace(/^\//, '');
    }
  }
  const dirInfo = dir === here ? info : await svn(here, ['info', '--xml', dir]);
  const scope = {
    dir, repoRoot,
    rev: Number(attr(/<entry[^>]*>/.exec(dirInfo)?.[0] || '', 'revision')) || 0,
    base: `${repoRoot}/${project}`.replace(/\/+$/, '') + '/',
    branch: branchPath === 'trunk' ? 'trunk' : branchPath.slice('branches/'.length),
    branchPath, sub,
  };
  scopes.set(here, { at: Date.now(), scope });
  return scope;
}
const branchUrl = (sc, name) => sc.base + (name === 'trunk' ? 'trunk' : `branches/${encodeURIComponent(name)}`);
const scopeUrl = (sc, name = sc.branch) => branchUrl(sc, name) + (sc.sub ? '/' + sc.sub.split('/').map(encodeURIComponent).join('/') : '');
function forget(cwd) { scopes.delete(path.resolve(cwd)); logs.clear(); }

function safePath(root, rel) {
  root = path.resolve(root);
  const p = path.resolve(root, String(rel || ''));
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error('That file is outside the working copy.');
  return path.relative(root, p).split(path.sep).join('/');
}

// ---------- status ----------

const behindOf = new Map();   // dir -> { rev, behind, incoming }: from the last sync
const mergedFrom = new Map(); // dir -> the branch Merge took in, while it is not committed

// Files under an unversioned folder, which svn lists as the folder only.
function filesUnder(root, rel, out, limit = 2000) {
  let names = [];
  try { names = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
  for (const d of names) {
    if (out.length >= limit) return;
    const p = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) filesUnder(root, p, out, limit);
    else out.push(p);
  }
}

// Like gitpanel's: { root, branch, head ('r123'), upstream, ahead (always
// 0), behind, files, merging?, added, removed, vcs: 'svn' }; files as git's,
// plus missing (deleted without svn). dirs: folders svn has added or
// deleted (a commit of their files needs them too).
async function status(cwd) {
  const sc = await scopeOf(cwd);
  const root = sc.dir;
  const xml = await svn(root, ['status', '--xml', '--ignore-externals', '.'], { timeout: 120000 });
  const res = { root, vcs: 'svn', branch: sc.branch, head: sc.rev ? `r${sc.rev}` : '', upstream: sc.branchPath, ahead: 0, behind: 0, files: [], dirs: [] };
  let rootProps = false;
  for (const m of xml.matchAll(/<entry\s+path="([^"]*)"\s*>\s*<wc-status([^>]*)>/g)) {
    const rel = unxml(m[1]).replace(/\\/g, '/').replace(/^\.\/?/, '');
    const a = m[2];
    const item = attr(a, 'item');
    const props = attr(a, 'props');
    const tree = attr(a, 'tree-conflicted') === 'true';
    if (!rel) { if (props === 'modified' || props === 'conflicted') rootProps = true; continue; }
    let isDir = false;
    try { isDir = fs.statSync(path.join(root, rel)).isDirectory(); } catch { /* gone */ }
    if (item === 'unversioned') {
      if (isDir) { const kids = []; filesUnder(root, rel, kids); for (const p of kids) res.files.push({ path: p, kind: 'new', untracked: true, staged: false, unstaged: true }); }
      else res.files.push({ path: rel, kind: 'new', untracked: true, staged: false, unstaged: true });
      continue;
    }
    if (isDir && (item === 'added' || item === 'deleted' || item === 'replaced')) { res.dirs.push({ path: rel, item }); if (!tree) continue; }
    if (tree || item === 'conflicted' || props === 'conflicted') res.files.push({ path: rel, kind: 'conflict', staged: false, unstaged: true });
    else if (item === 'modified' || item === 'replaced' || (item === 'normal' && props === 'modified')) { if (!isDir) res.files.push({ path: rel, kind: 'mod', staged: false, unstaged: true }); }
    else if (item === 'added') res.files.push({ path: rel, kind: 'new', staged: true, unstaged: false });
    else if (item === 'deleted') res.files.push({ path: rel, kind: 'del', staged: true, unstaged: false });
    else if (item === 'missing') res.files.push({ path: rel, kind: 'del', missing: true, staged: false, unstaged: true });
  }
  // The copies svn leaves next to a conflicted file (.working, .mine,
  // .merge-left.r5, .r12): not changes of yours; svn removes them when the
  // conflict is resolved.
  const conflicted = res.files.filter(f => f.kind === 'conflict').map(f => f.path + '.');
  if (conflicted.length) res.files = res.files.filter(f => !(f.untracked && conflicted.some(c => f.path.startsWith(c) && /^(working|mine|r\d+|merge-(left|right)\.r\d+)$/.test(f.path.slice(c.length)))));
  const b = behindOf.get(root);
  if (b && b.rev === sc.rev) res.behind = b.behind;
  // A merge not committed yet: svn:mergeinfo changed on the folder.
  if (rootProps && (mergedFrom.has(root) || res.files.length)) {
    const from = mergedFrom.get(root) || 'another branch';
    res.merging = { from, message: `Merge ${from} into ${sc.branch}` };
  }
  // Lines added and removed (as gitpanel's).
  res.added = 0;
  res.removed = 0;
  const tracked = res.files.filter(f => !f.untracked && !f.missing && f.kind !== 'del');
  if (tracked.length && tracked.length <= 300) {
    const text = await diffOf(root, tracked.map(f => f.path)).catch(() => '');
    for (const line of text.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) res.added++;
      else if (line.startsWith('-') && !line.startsWith('---')) res.removed++;
    }
  }
  for (const f of res.files.filter(x => x.untracked).slice(0, 500)) {
    try {
      const full = path.join(root, f.path);
      if (fs.statSync(full).size > 2 * 1024 * 1024) continue;
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) continue;
      const t = buf.toString('utf8');
      res.added += t ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0;
    } catch { /* gone */ }
  }
  return res;
}

// A new file's text as a diff (svn has no diff for unversioned files).
function newFileDiff(root, rel) {
  const full = path.join(root, rel);
  let buf;
  try { buf = fs.statSync(full).size > 2 * 1024 * 1024 ? null : fs.readFileSync(full); } catch { return ''; }
  const head = `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n`;
  if (!buf || buf.includes(0)) return `${head}Binary files /dev/null and b/${rel} differ\n`;
  const lines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.length ? `${head}@@ -0,0 +1,${lines.length} @@\n${lines.map(l => '+' + l).join('\n')}\n` : head;
}

async function diff(cwd, files = null) {
  const st = await status(cwd);
  const root = st.root;
  const want = files ? new Set(files.map(f => safePath(root, f))) : null;
  const pick = st.files.filter(f => !want || want.has(f.path));
  let text = '';
  const tracked = pick.filter(f => !f.untracked && !f.missing).map(f => f.path);
  if (tracked.length) text += await diffOf(root, tracked);
  for (const f of pick.filter(x => x.untracked).slice(0, 300)) text += newFileDiff(root, f.path);
  return text;
}

// ---------- commit, update ----------

// Commits the ticked files to the server (svn has no local commit). New
// files are added first, files deleted without svn are marked deleted, and
// the folders they need (added or deleted ones above them) go in too.
async function commit(cwd, files, message) {
  const st = await status(cwd);
  const root = st.root;
  const want = [...new Set((files || []).map(f => safePath(root, f)))];
  if (!want.length) throw new Error('Tick at least one file.');
  if (!String(message || '').trim()) throw new Error('Write a commit message.');
  const byPath = new Map(st.files.map(f => [f.path, f]));
  const picked = want.map(p => byPath.get(p)).filter(Boolean);
  for (const f of picked.filter(x => x.kind === 'conflict')) {
    let text = '';
    try { text = fs.readFileSync(path.join(root, f.path), 'utf8'); } catch { /* deleted: fine */ }
    if (/^(<{7}|>{7}) /m.test(text)) throw new Error(`${f.path} still has conflict markers (<<<<<<<). Fix it first.`);
  }
  if (st.merging) {
    const left = st.files.filter(f => f.kind === 'conflict' && !want.includes(f.path));
    if (left.length) throw new Error(`Fix and tick every conflict to finish the merge (${left.length} left: ${left.slice(0, 3).map(f => f.path).join(', ')}${left.length > 3 ? ', …' : ''}).`);
  }
  const conflicts = picked.filter(f => f.kind === 'conflict').map(f => f.path);
  if (conflicts.length) await withTargets(root, ['resolve', '--accept', 'working'], conflicts);
  const toAdd = picked.filter(f => f.untracked).map(f => f.path);
  if (toAdd.length) await withTargets(root, ['add', '--parents', '--force', '--depth', 'empty'], toAdd);
  const gone = picked.filter(f => f.missing).map(f => f.path);
  if (gone.length) await withTargets(root, ['delete', '--force'], gone);
  // Added or deleted folders above the files: committed with them.
  const after = await status(root);
  const dirs = new Set();
  for (const d of after.dirs) if (want.some(p => p.startsWith(d.path + '/'))) dirs.add(d.path);
  const targets = [...dirs, ...want];
  if (st.merging) targets.unshift('.');  // the folder's svn:mergeinfo
  await withTargets(root, ['commit', '--depth', 'empty', '-m', String(message).trim()], targets, { timeout: 600000 });
  mergedFrom.delete(root);
  forget(cwd);
  return status(cwd);
}

// SVN commits go to the server at once: Push with nothing ticked has
// nothing to send.
async function push(cwd) { note('SVN sends each commit to the server when it is made: nothing waits to be pushed'); return status(cwd); }

// svn update: conflicts are left for you to fix (they show as !).
async function pull(cwd) {
  const sc = await scopeOf(cwd);
  await svn(sc.dir, ['update', '--accept', 'postpone', '.'], { timeout: 1800000 });
  forget(cwd);
  behindOf.delete(sc.dir);
  const st = await status(cwd);
  const n = st.files.filter(f => f.kind === 'conflict').length;
  if (n) note(`${n} file${n === 1 ? ' has' : 's have'} a conflict (!): fix ${n === 1 ? 'it' : 'them'}, tick and Push`);
  return st;
}

// Asks the server how many revisions the branch has after this folder's
// (and which files they change, for Branch). Nothing local changes.
async function fetch(cwd) {
  forget(cwd);
  const sc = await scopeOf(cwd);
  const url = scopeUrl(sc);
  const head = Number(attr(/<entry[^>]*>/.exec(await svn(sc.dir, ['info', '--xml', url], { timeout: 30000 }))?.[0] || '', 'revision')) || 0;
  let entries = [];
  if (head > sc.rev) {
    const xml = await svn(sc.dir, ['log', '--xml', '-q', '-v', '-r', `${sc.rev + 1}:HEAD`, url], { timeout: 60000 }).catch(() => '');
    entries = [...xml.matchAll(/<logentry[\s\S]*?<\/logentry>/g)].map(e => e[0]);
  }
  // The files each changes, as paths inside the folder.
  const prefix = '/' + decodeURIComponent(url.slice(sc.repoRoot.length)).replace(/^\/+/, '') + '/';
  const revs = entries.map(e => ({
    rev: Number(attr(e, 'revision')),
    paths: [...e.matchAll(/<path([^>]*)>([^<]*)<\/path>/g)].map(p => ({ action: attr(p[1], 'action'), rel: unxml(p[2]) })).filter(p => p.rel.startsWith(prefix)).map(p => ({ ...p, rel: p.rel.slice(prefix.length) })),
  }));
  // The folder's own revision is its oldest part's: a revision you made
  // here (a commit) is already in your files. It is new only when one of
  // its files here is older than it, or not here yet.
  const local = [...new Set(revs.flatMap(r => r.paths.map(p => p.rel)))].filter(p => fs.existsSync(path.join(sc.dir, p)));
  const at = new Map();
  if (local.length) {
    const xml = await withTargets(sc.dir, ['info', '--xml'], local, { partial: true }).catch(() => '');
    for (const e of xml.matchAll(/<entry[^>]*>/g)) at.set(path.resolve(sc.dir, attr(e[0], 'path')), Number(attr(e[0], 'revision')) || 0);
  }
  const isNew = r => r.paths.some(p => {
    const here = at.get(path.resolve(sc.dir, p.rel));
    return here == null ? p.action !== 'D' : here < r.rev;
  });
  const behind = revs.filter(isNew);
  const incoming = new Set(behind.flatMap(r => r.paths.map(p => p.rel)));
  behindOf.set(sc.dir, { rev: sc.rev, behind: behind.length, incoming });
  return status(cwd);
}

// ---------- branches ----------

// Your names, to tell your branches: git's user name and email, and your
// Windows user name. An SVN author is yours when all its parts are among
// them (andre.escrich and "André Escrich González").
let myWords = null;
function mine(author) {
  if (!myWords) {
    myWords = new Set();
    const add = s => { for (const w of String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/)) if (w.length > 1) myWords.add(w); };
    try { const { execFileSync } = require('child_process'); add(execFileSync('git', ['config', '--global', 'user.name'], { windowsHide: true }).toString()); add(execFileSync('git', ['config', '--global', 'user.email'], { windowsHide: true }).toString().split('@')[0]); } catch { /* no git */ }
    add(os.userInfo().username);
  }
  const words = String(author || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1);
  return words.length > 0 && words.every(w => myWords.has(w));
}

// Who made each branch (the author of the copy that made it): asked once
// per branch and kept on disk, since it never changes.
let creators = null;
function creatorsFile() { try { return path.join(require('electron').app.getPath('userData'), 'svn-branch-creators.json'); } catch { return path.join(os.tmpdir(), 'agentdeck-svn-branch-creators.json'); } }
function loadCreators() {
  if (!creators) { try { creators = JSON.parse(fs.readFileSync(creatorsFile(), 'utf8')); } catch { creators = {}; } }
  return creators;
}
let saveTimer = null;
function saveCreators() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { fs.writeFileSync(creatorsFile(), JSON.stringify(creators)); } catch { /* read-only */ } }, 500); }
const asking = new Set();
async function lookUpCreators(dir, urls, waitMs) {
  const known = loadCreators();
  const todo = urls.filter(u => !(u in known) && !asking.has(u));
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const u = todo[i++];
      asking.add(u);
      try {
        const xml = await svn(dir, ['log', '--xml', '-q', '--stop-on-copy', '-r', '1:HEAD', '-l', '1', u], { timeout: 30000 });
        known[u] = tag(xml, 'author');
        saveCreators();
      } catch { /* try again next time */ } finally { asking.delete(u); }
    }
  };
  const all = Promise.all(Array.from({ length: Math.min(8, todo.length) }, worker));
  await Promise.race([all, new Promise(r => setTimeout(r, waitMs))]);
}

// trunk, then ^/<project>/branches, newest first: [{ name, remote: false,
// current, when, author, mine }] (as gitpanel's).
async function branches(cwd) {
  const sc = await scopeOf(cwd);
  const [list, trunk] = await Promise.all([
    svn(sc.dir, ['list', '--xml', sc.base + 'branches'], { timeout: 60000 }).catch(() => ''),
    svn(sc.dir, ['info', '--xml', sc.base + 'trunk'], { timeout: 30000 }).catch(() => ''),
  ]);
  const out = [];
  if (trunk) out.push({ name: 'trunk', author: tag(trunk, 'author'), date: tag(trunk, 'date') });
  for (const e of list.matchAll(/<entry\s+kind="dir"\s*>([\s\S]*?)<\/entry>/g)) {
    out.push({ name: tag(e[1], 'name'), author: tag(e[1], 'author'), date: tag(e[1], 'date') });
  }
  const urls = out.filter(b => b.name !== 'trunk').map(b => branchUrl(sc, b.name));
  await lookUpCreators(sc.dir, urls, 4000);
  const known = loadCreators();
  return out
    .map(b => {
      const author = (b.name !== 'trunk' && known[branchUrl(sc, b.name)]) || b.author;
      return { name: b.name, remote: false, current: b.name === sc.branch, when: b.date ? ago(b.date) : '', at: b.date ? Date.parse(b.date) : 0, author, mine: mine(author) };
    })
    .sort((a, b) => b.at - a.at);
}

// Before a new branch: the folder must be up to date with the server. Gets
// the new revisions (svn update) unless your changed files are among the
// files they change; if anything is in the way, no branch is made.
async function catchUp(cwd) {
  await fetch(cwd).catch(() => { throw new Error('Branch not made: could not reach the server to check this folder is up to date. Try again when you are online.'); });
  const sc = await scopeOf(cwd);
  const b = behindOf.get(sc.dir);
  if (!b?.behind) return;
  const st = await status(cwd);
  const clash = st.files.filter(f => b.incoming.has(f.path));
  const n = `${b.behind} new revision${b.behind === 1 ? '' : 's'}`;
  if (clash.length) throw new Error(`Branch not made: the server has ${n} on ${sc.branch} that change files you changed too (${clash.slice(0, 3).map(f => f.path).join(', ')}${clash.length > 3 ? ', …' : ''}). Commit or revert them, or Pull and fix the conflicts, then make the branch.`);
  await svn(sc.dir, ['update', '--accept', 'postpone', '.'], { timeout: 1800000 });
  forget(cwd);
  behindOf.delete(sc.dir);
  const now = await status(cwd);
  if (now.files.some(f => f.kind === 'conflict')) throw new Error(`Branch not made: getting the ${n} left conflicts (!). Fix them, then make the branch.`);
  note(`Got the ${n} from the server first`);
}

// Switch: svn switch of the folder to the same folder on that branch (your
// changes come along). create: a new branch, copied on the server from the
// current one once the folder is up to date, then switched to.
async function switchTo(cwd, name, create = false) {
  name = String(name || '').trim();
  if (!name || name.startsWith('-')) throw new Error('Give a branch name.');
  let sc = await scopeOf(cwd);
  if (create) {
    if (!/^[\w.-]+$/.test(name) || name === 'trunk') throw new Error('An SVN branch name can have letters, digits, "-", "_" and "." only.');
    if ((await branches(cwd)).some(b => b.name === name)) throw new Error(`${name} already exists. Use Switch to go to it.`);
    await catchUp(cwd);
    sc = await scopeOf(cwd);
    // Checked again just before: svn copy onto a branch that exists would
    // put the copy inside it (a change to someone's branch).
    if (await svn(sc.dir, ['info', branchUrl(sc, name)], { timeout: 30000 }).then(() => true, () => false)) throw new Error(`${name} already exists on the server. Use Switch to go to it.`);
    await svn(sc.dir, ['copy', `${branchUrl(sc, sc.branch)}@${sc.rev}`, branchUrl(sc, name), '-m', `Branch ${name} from ${sc.branch} (r${sc.rev})`], { timeout: 120000 });
  } else if (!(await branches(cwd)).some(b => b.name === name)) throw new Error('Pick a branch to switch to.');
  await svn(sc.dir, ['switch', '--accept', 'postpone', scopeUrl(sc, name), '.'], { timeout: 1800000 });
  forget(cwd);
  behindOf.delete(sc.dir);
  return status(cwd);
}

// Merges the other branch's same folder into this one (svn merge), in a
// working copy with no changes; updated first, as svn merge wants. With
// conflicts they show as !; Push commits the merge, Abort merge undoes it.
async function merge(cwd, name) {
  name = String(name || '').trim();
  const sc = await scopeOf(cwd);
  if (!name || name === sc.branch || !(await branches(cwd)).some(b => b.name === name)) throw new Error('Pick a branch to merge.');
  const st = await status(cwd);
  if (st.files.length) throw new Error('Commit or revert your changes first: Merge needs a folder with no changes, so Abort merge can take it back.');
  await svn(sc.dir, ['update', '.'], { timeout: 1800000 });
  forget(cwd);
  await svn(sc.dir, ['merge', '--accept', 'postpone', scopeUrl(sc, name), '.'], { timeout: 1800000 });
  mergedFrom.set(sc.dir, name);
  let after = await status(cwd);
  // Only the folder's merge record changed: nothing came in, so it is put
  // back and there is nothing to commit.
  if (!after.files.length) {
    if (after.merging) await svn(sc.dir, ['revert', '--depth', 'empty', '.']);
    mergedFrom.delete(sc.dir);
    note(`Nothing to merge: ${sc.branch} already has everything from ${name}`);
    after = await status(cwd);
  }
  else if (after.files.some(f => f.kind === 'conflict')) note('Conflicts: fix the files marked !, tick them, then Push to commit the merge (or Abort merge)');
  return after;
}

// Undoes a merge not committed yet: everything goes back (svn revert), and
// the files it added go to the Trash.
async function abortMerge(cwd) {
  const st = await status(cwd);
  const root = st.root;
  const added = [...st.files.filter(f => f.kind === 'new' && !f.untracked).map(f => f.path), ...st.dirs.filter(d => d.item === 'added').map(d => d.path)];
  await svn(root, ['revert', '-R', '.'], { timeout: 600000 });
  const { shell } = require('electron');
  for (const p of added.sort((a, b) => b.length - a.length)) if (fs.existsSync(path.join(root, p))) await shell.trashItem(path.join(root, p)).catch(() => {});
  mergedFrom.delete(root);
  return status(cwd);
}

// ---------- history ----------

// The last revisions: of this folder on its branch, or with all: true of
// the whole project, each with its branch. Asked again at most once a
// minute (each is a trip to the server); a command that changes something
// clears it.
const logs = new Map();
async function log(cwd, { all = false, count = all ? 80 : 50 } = {}) {
  const sc = await scopeOf(cwd);
  const url = all ? sc.base.replace(/\/$/, '') : scopeUrl(sc);
  const key = `${url}|${count}`;
  const hit = logs.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.list;
  const xml = await svn(sc.dir, ['log', '--xml', ...(all ? ['-v'] : []), '-l', String(count), url], { timeout: 60000 });
  const list = [...xml.matchAll(/<logentry\s+revision="(\d+)"\s*>([\s\S]*?)<\/logentry>/g)].map(([, rev, body]) => {
    const date = tag(body, 'date');
    let branch = '';
    if (all) {
      const first = /<path[^>]*>([^<]*)<\/path>/.exec(body)?.[1] || '';
      const m = /\/(trunk|branches\/[^/]+)(?:\/|$)/.exec(unxml(first));
      branch = m ? m[1].replace(/^branches\//, '') : '';
    }
    return { hash: `r${rev}`, author: tag(body, 'author'), when: date ? ago(date) : '', at: Date.parse(date) || 0, subject: tag(body, 'msg').split('\n')[0].trim(), pushed: true, ...(all ? { branch } : {}) };
  });
  logs.set(key, { at: Date.now(), list });
  return list;
}

// One revision's changes, as unified diff text (this folder's part of it,
// or the whole project's when it did not touch this folder).
async function show(cwd, hash) {
  const m = /^r?(\d+)$/.exec(String(hash));
  if (!m) throw new Error('Not a revision.');
  const sc = await scopeOf(cwd);
  const here = await svn(sc.dir, ['diff', '--git', '-c', m[1], scopeUrl(sc)], { timeout: 120000 }).catch(() => '');
  return gitPaths(here.trim() ? here : await svn(sc.dir, ['diff', '--git', '-c', m[1], sc.base.replace(/\/$/, '')], { timeout: 120000 }));
}

// svn diff --git of a URL names the files wrongly in its git lines (it
// leaves out folders); its own "Index:" line has the right path.
function gitPaths(text) {
  let at = '';
  return text.split('\n').map(line => {
    if (line.startsWith('Index: ')) { at = line.slice(7); return line; }
    if (!at) return line;
    if (line.startsWith('diff --git ')) return `diff --git a/${at} b/${at}`;
    if (/^--- (?!\/dev\/null)/.test(line)) return `--- a/${at}`;
    if (/^\+\+\+ (?!\/dev\/null)/.test(line)) return `+++ b/${at}`;
    return line;
  }).join('\n');
}

// Throws away the changes of these files: svn revert; new files (and files
// svn had added) go to the Trash.
async function discard(cwd, files) {
  const st = await status(cwd);
  const root = st.root;
  const want = new Set((files || []).map(f => safePath(root, f)));
  const pick = st.files.filter(f => want.has(f.path));
  const { shell } = require('electron');
  const versioned = pick.filter(f => !f.untracked).map(f => f.path);
  if (versioned.length) await withTargets(root, ['revert'], versioned);
  for (const f of pick.filter(x => x.untracked || x.kind === 'new')) {
    const full = path.join(root, f.path);
    if (fs.existsSync(full)) { await shell.trashItem(full); note(`Moved ${f.path} to the Trash`); }
  }
  return status(cwd);
}

module.exports = {
  status, diff, branches, log, show,
  commit: traced(commit), commitAndPush: traced(commit), pull: traced(pull), push: traced(push), fetch: traced(fetch), switchTo: traced(switchTo), discard: traced(discard), merge: traced(merge), abortMerge: traced(abortMerge),
};
