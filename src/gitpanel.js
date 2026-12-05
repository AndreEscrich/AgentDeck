// The git commands of the Hub's Git section (the Git button in a
// repository's header, see gitpanel.js in the renderer): what changed in the
// working copy, the diff of a file, commit, pull, push, fetch, the branches
// and the last commits.
//
// Every command runs in the repository's top folder. GIT_TERMINAL_PROMPT=0
// makes git fail at once when it needs a password, so a push never waits for
// input nobody can type; your credential helper or SSH key still works.

const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { AsyncLocalStorage } = require('async_hooks');

// The Output panel: while a command that changes something runs (commit,
// pull, push, ...), each git call that writes is recorded with what git
// printed, and the result carries that list as .log (an error as err.log).
const trace = new AsyncLocalStorage();
const WRITES = new Set(['add', 'commit', 'pull', 'push', 'fetch', 'switch', 'rm', 'restore', 'merge']);
function traced(fn) {
  return (...args) => {
    const log = [];
    return trace.run(log, async () => {
      try { return { ...(await fn(...args)), log }; } catch (err) { err.log = log; throw err; }
    });
  };
}
function note(text) { trace.getStore()?.push({ cmd: text, out: '', ok: true }); }

// Nothing here can remove or overwrite anything on the server: every git
// call is checked first. Only these commands run; config and remote only
// read; push only sends the current branch to its own name, never forced,
// never deleting (and the remote's own settings cannot widen it: the push
// names exactly what it sends, see push below).
const ALLOWED = new Set(['add', 'commit', 'config', 'diff', 'fetch', 'for-each-ref', 'log', 'merge', 'pull', 'push', 'remote', 'restore', 'rev-list', 'rev-parse', 'rm', 'show', 'status', 'switch']);
const NEVER = /^(-f|--force.*|--delete|-d|--mirror|--prune|--all|--tags|--follow-tags|--no-verify|-o|--push-option.*|--receive-pack.*|--exec.*|--repo.*)$/;
function serverSafe(args) {
  const [cmd, ...rest] = args;
  const refuse = why => { throw new Error(`Refused: ${why}. The Git section never changes or removes anything on the server except adding your commits.`); };
  if (!ALLOWED.has(cmd)) refuse(`git ${cmd} is not one of the commands this section runs`);
  if (cmd === 'config' && !(rest[0] === '--get' ? rest.length === 2 : rest.length === 1 && !rest[0].startsWith('-'))) refuse('git config may only read a setting');
  if (cmd === 'remote' && rest.length) refuse('git remote may only list the servers');
  if (cmd === 'push') {
    const plain = rest.filter(a => !a.startsWith('-'));
    if (rest.some(a => a.startsWith('-') && a !== '-u')) refuse(`push ${rest.filter(a => a.startsWith('-') && a !== '-u').join(' ')}`);
    if (plain.length !== 2 || !/^[\w.-]+$/.test(plain[0]) || !/^HEAD:refs\/heads\/[\w./-]+$/.test(plain[1]) || plain[1].includes('..')) refuse('a push must name one server and send HEAD to one branch');
  }
  if (['fetch', 'pull'].includes(cmd) && rest.some(a => /^--(force|delete|mirror)/.test(a) || a.startsWith('+') || a.startsWith(':'))) refuse(`${cmd} ${rest.join(' ')}`);
  // (fetch --prune only forgets this computer's copies of branches gone
  // from the server.)
  if (['push', 'fetch', 'pull'].includes(cmd) && rest.some(a => NEVER.test(a) && !(cmd === 'fetch' && a === '--prune'))) refuse(`git ${cmd} ${rest.filter(a => NEVER.test(a)).join(' ')}`);
}

function git(cwd, args, { timeout = 60000, ok = [0] } = {}) {
  try { serverSafe(args); } catch (err) { return Promise.reject(err); }
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd, timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
      const log = trace.getStore();
      if (log && WRITES.has(args[0])) {
        log.push({ cmd: 'git ' + args.map(a => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' '), out: (String(stdout || '') + String(stderr || '')).trim().slice(-4000), ok: ok.includes(code) });
      }
      if (ok.includes(code)) resolve(stdout);
      else {
        // git's "hint:" lines only repeat advice; the error is in the rest.
        const lines = String(stderr || err?.message || 'git failed').trim().split('\n').filter(l => !/^hint:/.test(l));
        reject(new Error(lines.slice(-6).join('\n') || 'git failed'));
      }
    });
  });
}

async function rootOf(cwd) {
  if (!cwd || !fs.existsSync(cwd)) throw new Error('The folder does not exist.');
  return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
}

// A path from git's output, kept inside the repository.
// (git names the folder with / on Windows too: path.resolve gives it the
// system's own separators before comparing.)
function safePath(root, rel) {
  root = path.resolve(root);
  const p = path.resolve(root, String(rel || ''));
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error('That file is outside the repository.');
  return path.relative(root, p).split(path.sep).join('/');
}

// What changed: { root, branch, head (the last commit, short), upstream, ahead, behind, files }. A file is
// { path, from (a rename's old path), kind: 'mod' | 'new' | 'del' | 'ren' |
// 'conflict', staged, unstaged, untracked }.
async function status(cwd) {
  const root = await rootOf(cwd);
  const out = await git(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
  const parts = out.split('\0');
  const res = { root, branch: '', head: '', upstream: '', ahead: 0, behind: 0, files: [] };
  const kindOf = xy => (xy.includes('D') ? 'del' : xy.includes('A') ? 'new' : xy.includes('R') || xy.includes('C') ? 'ren' : 'mod');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (!line) continue;
    if (line.startsWith('# branch.oid ')) res.head = /^[0-9a-f]{7,}$/.test(line.slice(13)) ? line.slice(13, 20) : '';
    else if (line.startsWith('# branch.head ')) res.branch = line.slice(14);
    else if (line.startsWith('# branch.upstream ')) res.upstream = line.slice(18);
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { res.ahead = +m[1]; res.behind = +m[2]; }
    } else if (line[0] === '1') {
      const f = line.split(' ');
      const xy = f[1];
      res.files.push({ path: f.slice(8).join(' '), kind: kindOf(xy), staged: xy[0] !== '.', unstaged: xy[1] !== '.' });
    } else if (line[0] === '2') {
      const f = line.split(' ');
      const xy = f[1];
      res.files.push({ path: f.slice(9).join(' '), from: parts[++i], kind: 'ren', staged: xy[0] !== '.', unstaged: xy[1] !== '.' });
    } else if (line[0] === 'u') {
      res.files.push({ path: line.split(' ').slice(10).join(' '), kind: 'conflict', staged: false, unstaged: true });
    } else if (line[0] === '?') {
      res.files.push({ path: line.slice(2), kind: 'new', untracked: true, staged: false, unstaged: true });
    }
  }
  // Of the commits to push, which are this branch's own (its first-parent
  // line, merge commits included) and which came in with a merge of another
  // branch (main's commits after merging main): those are counted apart, by
  // the branch they came from, as most are already on the server.
  if (res.ahead && res.upstream) {
    const own = await git(root, ['log', '--first-parent', '--format=%P%x09%s', '@{u}..HEAD'], { ok: [0, 128] }).catch(() => '');
    const lines = own.split('\n').filter(Boolean);
    if (lines.length && lines.length < res.ahead) {
      res.own = lines.length;
      res.merged = [];
      for (const l of lines) {
        const [parents, subject = ''] = l.split('\t');
        const p = parents.split(' ');
        if (p.length < 2) continue;
        const n = +(await git(root, ['rev-list', '--count', `${p[0]}..${p[1]}`, '--not', '@{u}'], { ok: [0, 128] }).catch(() => '0')).trim() || 0;
        const from = ((/^Merge (?:remote-tracking )?branch '([^']+)'/.exec(subject) || [])[1] || 'another branch').replace(/^origin\//, '');
        const had = res.merged.find(m => m.from === from);
        if (had) had.count += n; else if (n) res.merged.push({ from, count: n });
      }
    }
  }
  // A merge that stopped for conflicts (or was not committed yet): which
  // branch, and the message git prepared for its commit.
  const mergeHead = (await git(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { ok: [0, 1] })).trim();
  if (mergeHead) {
    let msg = '';
    try { msg = fs.readFileSync(path.resolve(root, (await git(root, ['rev-parse', '--git-path', 'MERGE_MSG'])).trim()), 'utf8'); } catch { /* none */ }
    msg = msg.split(/\r?\n/).filter(l => !l.startsWith('#')).join('\n').trim();
    res.merging = { message: msg, from: (/^Merge (?:remote-tracking )?branch '([^']+)'/.exec(msg) || [])[1] || mergeHead.slice(0, 7) };
  }
  // Lines added and removed since the last commit (binary files left out;
  // new files count all their lines, up to 2 MB each).
  res.added = 0;
  res.removed = 0;
  if (res.files.length) {
    const hasHead = await git(root, ['rev-parse', '--verify', '-q', 'HEAD'], { ok: [0, 1] }).then(s => !!s.trim());
    const num = await git(root, ['diff', hasHead ? 'HEAD' : '--cached', '--numstat', '-M']).catch(() => '');
    for (const line of num.split('\n')) {
      const m = /^(\d+)\t(\d+)\t/.exec(line);
      if (m) { res.added += +m[1]; res.removed += +m[2]; }
    }
    for (const f of res.files.filter(x => x.untracked).slice(0, 500)) {
      try {
        const full = path.join(root, f.path);
        if (fs.statSync(full).size > 2 * 1024 * 1024) continue;
        const buf = fs.readFileSync(full);
        if (buf.includes(0)) continue;
        const text = buf.toString('utf8');
        res.added += text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
      } catch { /* gone or unreadable */ }
    }
  }
  return res;
}

// The diff of the working copy against the last commit, as unified diff
// text: of the files given (or all of them). New files that git does not
// track yet are shown whole.
async function diff(cwd, files = null) {
  const root = await rootOf(cwd);
  const st = await status(root);
  const want = files ? new Set(files.map(f => safePath(root, f))) : null;
  const pick = st.files.filter(f => !want || want.has(f.path));
  const tracked = pick.filter(f => !f.untracked).flatMap(f => (f.from ? [f.from, f.path] : [f.path]));
  let text = '';
  if (tracked.length) {
    const hasHead = await git(root, ['rev-parse', '--verify', '-q', 'HEAD'], { ok: [0, 1] }).then(s => !!s.trim());
    text += await git(root, ['diff', hasHead ? 'HEAD' : '--cached', '-M', '--no-color', '--', ...tracked]);
  }
  for (const f of pick.filter(x => x.untracked).slice(0, 300)) {
    text += await git(root, ['diff', '--no-index', '--no-color', '--', '/dev/null', f.path], { ok: [0, 1] });
  }
  return text;
}

// Commits only these files (also when other files are staged), with this
// message. New and deleted files are staged first.
async function commit(cwd, files, message) {
  const root = await rootOf(cwd);
  const want = (files || []).map(f => safePath(root, f));
  if (!want.length) throw new Error('Tick at least one file.');
  // A renamed file: its old path goes in too, so the commit has the move.
  const st = await status(root);
  const list = [...new Set([...want, ...st.files.filter(f => f.from && want.includes(f.path)).map(f => f.from)])];
  if (!String(message || '').trim()) throw new Error('Write a commit message.');
  // Only files with changes not staged yet need git add (a deletion that is
  // already staged has no file left for git add to find).
  const toAdd = st.files.filter(f => f.unstaged && list.includes(f.path)).map(f => f.path);
  // A conflict still marked in a file (<<<<<<<) is not fixed yet.
  for (const f of st.files.filter(x => x.kind === 'conflict' && list.includes(x.path))) {
    let text = '';
    try { text = fs.readFileSync(path.join(root, f.path), 'utf8'); } catch { /* deleted: fine */ }
    if (/^(<{7}|>{7}) /m.test(text)) throw new Error(`${f.path} still has conflict markers (<<<<<<<). Fix it first.`);
  }
  if (toAdd.length) await git(root, ['add', '-A', '--', ...toAdd]);
  // Finishing a merge commits everything the merge brought in, so it cannot
  // be limited to some files; every conflict has to be fixed and ticked.
  if (st.merging) {
    const left = st.files.filter(f => f.kind === 'conflict' && !list.includes(f.path));
    if (left.length) throw new Error(`Fix and tick every conflict to finish the merge (${left.length} left: ${left.slice(0, 3).map(f => f.path).join(', ')}${left.length > 3 ? ', …' : ''}).`);
    await git(root, ['commit', '-m', String(message).trim()]);
  } else await git(root, ['commit', '-m', String(message).trim(), '--only', '--', ...list]);
  return status(root);
}

// Commit, then push (the Git section's Commit does both). When the push
// fails (the server has commits you have not pulled, no access), the commit
// stays on your computer and the error says so.
async function commitAndPush(cwd, files, message) {
  const st = await commit(cwd, files, message);
  // A repository with no server only commits.
  if (!(await git(st.root, ['remote'])).trim()) { note('No server (remote) to push to: committed only'); return st; }
  try {
    return await push(cwd);
  } catch (err) {
    const behind = /rejected|fetch first|non-fast-forward/i.test(err.message);
    throw new Error(`Committed on your computer, but the push failed${behind ? ': the server has commits you do not have yet. Pull, then Push.' : '.'}\n${err.message}`);
  }
}

async function pull(cwd) {
  const root = await rootOf(cwd);
  // Your pull.rebase setting decides merge or rebase; without one, pull
  // merges (git itself would stop and ask when both sides have new commits).
  const set = (await git(root, ['config', '--get', 'pull.rebase'], { ok: [0, 1] })).trim();
  await git(root, ['pull', '--no-edit', ...(set ? [] : ['--no-rebase'])], { timeout: 180000 });
  return status(root);
}

// Push; a branch without an upstream gets one on origin. It names exactly
// what it sends (this branch, to the branch of the same name, or to its
// upstream's), so no push setting of the repository (mirror, forced
// refspecs, push.default) can make it delete or overwrite server branches;
// without --force the server refuses anything but adding commits.
async function push(cwd) {
  const root = await rootOf(cwd);
  const st = await status(root);
  if (!st.branch || st.branch === '(detached)') throw new Error('Not on a branch: switch to one to push.');
  const [remote, ...rest] = st.upstream ? st.upstream.split('/') : ['origin', st.branch];
  const target = st.upstream ? rest.join('/') : st.branch;
  if ((await git(root, ['config', '--get', `remote.${remote}.mirror`], { ok: [0, 1] })).trim() === 'true') throw new Error(`Refused: ${remote} is set up as a mirror, where a push can remove branches on the server. Push from a terminal if you mean it.`);
  await git(root, ['push', ...(st.upstream ? [] : ['-u']), remote, `HEAD:refs/heads/${target}`], { timeout: 180000 });
  return status(root);
}

// What Push would send, for the Push view: { remote, target (the server
// branch), newBranch (it is not on the server yet), behind, own, merged }.
// own: this branch's own commits (its first-parent line, merge commits
// included), newest first; merged: [{ from, commits, onServer }] per branch a
// merge brought in, with how many of those commits the server already has
// (on another branch: pushing only adds them to this one). A commit is
// { hash, short, author, when, subject, merge }.
async function outgoing(cwd) {
  const root = await rootOf(cwd);
  const st = await status(root);
  if (!st.branch || st.branch === '(detached)') throw new Error('Not on a branch: switch to one to push.');
  const [remote, ...rest] = st.upstream ? st.upstream.split('/') : ['origin', st.branch];
  const target = st.upstream ? rest.join('/') : st.branch;
  // Without an upstream, what no server branch has yet.
  const base = st.upstream ? ['@{u}..HEAD'] : ['HEAD', '--not', '--remotes'];
  const fmt = '--format=%H%x09%h%x09%an%x09%ar%x09%P%x09%s';
  const parse = out => out.split('\n').filter(Boolean).map(l => {
    const [hash, short, author, when, parents, ...s] = l.split('\t');
    return { hash, short, author, when, parents: parents.split(' '), subject: s.join('\t'), merge: parents.includes(' ') };
  });
  const own = parse(await git(root, ['log', '--first-parent', fmt, ...base]));
  const merged = [];
  const not = st.upstream ? ['@{u}'] : ['--remotes'];
  for (const c of own.filter(x => x.merge)) {
    for (const p of c.parents.slice(1)) {
      const commits = parse(await git(root, ['log', fmt, `${c.parents[0]}..${p}`, '--not', ...not], { timeout: 30000 }));
      if (!commits.length) continue;
      const onServer = commits.length - +(await git(root, ['rev-list', '--count', `${c.parents[0]}..${p}`, '--not', ...not, '--remotes'])).trim();
      const from = ((/^Merge (?:remote-tracking )?branch '([^']+)'/.exec(c.subject) || [])[1] || 'another branch').replace(/^origin\//, '');
      const had = merged.find(m => m.from === from);
      if (had) { had.commits.push(...commits.filter(x => !had.commits.some(y => y.hash === x.hash))); had.onServer += onServer; } else merged.push({ from, commits, onServer });
    }
  }
  for (const c of [...own, ...merged.flatMap(m => m.commits)]) delete c.parents;
  return { remote, target, newBranch: !st.upstream, behind: st.behind, own, merged };
}

async function fetch(cwd) {
  const root = await rootOf(cwd);
  await git(root, ['fetch', '--prune'], { timeout: 180000 });
  return status(root);
}

// Local branches, then remote ones without a local branch of the same name,
// each newest first: [{ name, remote, current, when, author, mine }].
// Git keeps no branch creator, so author is who made its first commit of
// its own (see below); mine is whether that is this computer's git user.
async function branches(cwd) {
  const root = await rootOf(cwd);
  const out = await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(committerdate:relative)%09%(HEAD)%09%(authorname)%09%(authoremail)', 'refs/heads', 'refs/remotes']);
  const me = await Promise.all(['user.name', 'user.email'].map(k => git(root, ['config', k], { ok: [0, 1] }).then(s => s.trim().toLowerCase()).catch(() => '')));
  const lines = out.split('\n').filter(Boolean).map(l => l.split('\t'));
  // Who started each branch: the author of its oldest commit that is not on
  // a shared branch (master, main, develop, dev). One git log over every
  // branch; --source says which branch reached each commit, and the last
  // one listed per branch is its oldest. Keyed by the name without the
  // remote, so a branch and its server copy share it. Branches with no
  // commits of their own keep their newest commit's author.
  const shared = lines.map(l => l[0]).filter(r => /^refs\/(heads|remotes\/[^/]+)\/(master|main|develop|dev)$/.test(r));
  const started = new Map();
  if (shared.length) {
    const log = await git(root, ['log', '--branches', '--remotes', '--source', '--format=%S%x09%an%x09%ae', '--not', ...shared], { timeout: 30000 }).catch(() => '');
    for (const l of log.split('\n').filter(Boolean)) {
      const [src, an, ae] = l.split('\t');
      started.set(src.replace(/^refs\/(heads|remotes\/[^/]+)\//, ''), [an, `<${ae}>`]);
    }
  }
  const local = [], remote = [];
  for (const parts of lines) {
    const [ref, when, head] = parts;
    const bare = ref.replace(/^refs\/(heads|remotes\/[^/]+)\//, '');
    const [author = '', email = ''] = started.get(bare) || parts.slice(3);
    const mail = email.replace(/^<|>$/g, '').toLowerCase();
    const mine = !!((me[1] && mail === me[1]) || (me[0] && author.toLowerCase() === me[0]));
    if (ref.startsWith('refs/heads/')) local.push({ name: ref.slice(11), remote: false, current: head === '*', when, author, mine });
    else if (!ref.endsWith('/HEAD')) remote.push({ name: ref.slice(13), remote: true, current: false, when, author, mine });
  }
  const names = new Set(local.map(b => b.name));
  return [...local, ...remote.filter(b => !names.has(b.name.replace(/^[^/]+\//, '')))];
}

// Switches to a branch: a remote one gets a local branch that tracks it;
// create makes a new branch from here.
// Before a new branch: the current branch must be up to date with the
// server, so the new one starts from its newest commits. Gets them (a
// fast-forward, or a merge when you also have commits the server lacks);
// if that can't be done cleanly, nothing changes and the branch is not made.
async function catchUp(root) {
  const st = await status(root);
  if (!st.upstream) return; // never pushed: nothing on the server to be behind
  const remote = st.upstream.split('/')[0];
  try { await git(root, ['fetch', remote], { timeout: 30000 }); }
  catch { throw new Error(`Branch not made: could not reach the server to check ${st.branch} is up to date. Try again when you are online.`); }
  const now = await status(root);
  if (!now.behind) return;
  const n = `${now.behind} new commit${now.behind === 1 ? '' : 's'}`;
  if (!now.ahead) {
    try { await git(root, ['merge', '--ff-only', '@{u}']); }
    catch { throw new Error(`Branch not made: the server has ${n} on ${now.branch}, and your uncommitted changes touch the same files. Commit or revert those files, then try again.`); }
  } else {
    try { await git(root, ['merge', '--no-edit', '@{u}']); }
    catch {
      await git(root, ['merge', '--abort'], { ok: [0, 1, 128] }).catch(() => {});
      throw new Error(`Branch not made: ${now.branch} and the server both have new commits, and they conflict. Pull to merge them and fix the conflicts, then make the branch.`);
    }
  }
  note(`Got the ${n} from ${now.upstream} first`);
}

async function switchTo(cwd, name, create = false) {
  const root = await rootOf(cwd);
  name = String(name || '').trim();
  if (!name || name.startsWith('-')) throw new Error('Give a branch name.');
  if (create) { await catchUp(root); await git(root, ['switch', '-c', name]); }
  else if (/^[^/]+\//.test(name) && (await branches(root)).some(b => b.remote && b.name === name)) {
    await git(root, ['switch', '--track', name]);
  } else await git(root, ['switch', name]);
  return status(root);
}

// Merges another branch (yours or the server's) into the current one. With
// no conflicts git commits the merge itself (push it with Push); with
// conflicts it stops, status says merging, and the files show as conflicts.
async function merge(cwd, name) {
  const root = await rootOf(cwd);
  name = String(name || '').trim();
  if (!name || name.startsWith('-') || !(await branches(root)).some(b => b.name === name)) throw new Error('Pick a branch to merge.');
  try {
    await git(root, ['merge', '--no-edit', name], { timeout: 180000 });
  } catch (err) {
    const st = await status(root);
    if (st.merging) { note(`Conflicts: fix the files marked !, tick them, then Push to finish the merge (or Abort merge)`); return st; }
    throw err;
  }
  return status(root);
}

// Stops a merge that has conflicts: everything goes back to before it.
async function abortMerge(cwd) {
  const root = await rootOf(cwd);
  await git(root, ['merge', '--abort']);
  return status(root);
}

// The last commits: of the current branch, or with all: true of every
// branch (yours and the server's) and tag, newest first, each with the
// branch it was found on (git log --source). pushed: false for a commit no
// server branch has.
async function log(cwd, { all = false, count = all ? 80 : 50 } = {}) {
  const root = await rootOf(cwd);
  const hasHead = await git(root, ['rev-parse', '--verify', '-q', 'HEAD'], { ok: [0, 1] }).then(s => !!s.trim());
  if (!hasHead) return [];
  if (all) {
    const out = await git(root, ['log', '--branches', '--remotes', '--tags', '--source', '--date-order', `-${count}`, '--format=%H%x09%an%x09%ar%x09%at%x09%S%x09%s']);
    const unpushed = new Set((await git(root, ['rev-list', '--branches', '--not', '--remotes'], { ok: [0, 128] }).catch(() => '')).split('\n').filter(Boolean));
    return out.split('\n').filter(Boolean).map(line => {
      const [hash, author, when, at, ref, ...rest] = line.split('\t');
      const branch = ref.replace(/^refs\/(heads|remotes|tags)\//, '');
      return { hash, author, when, at: Number(at) * 1000, branch, subject: rest.join('\t'), pushed: !unpushed.has(hash) };
    });
  }
  const out = await git(root, ['log', `-${count}`, '--format=%H%x09%an%x09%ar%x09%at%x09%s']);
  const unpushed = new Set((await git(root, ['rev-list', '@{u}..HEAD'], { ok: [0, 128] }).catch(() => '')).split('\n').filter(Boolean));
  const upstream = await git(root, ['rev-parse', '--abbrev-ref', '@{u}'], { ok: [0, 128] }).catch(() => '');
  return out.split('\n').filter(Boolean).map(line => {
    const [hash, author, when, at, ...rest] = line.split('\t');
    return { hash, author, when, at: Number(at) * 1000, subject: rest.join('\t'), pushed: upstream.trim() ? !unpushed.has(hash) : false };
  });
}

// One commit's changes, as unified diff text.
async function show(cwd, hash) {
  const root = await rootOf(cwd);
  if (!/^[0-9a-f]{7,40}$/i.test(String(hash))) throw new Error('Not a commit.');
  return git(root, ['show', '--format=', '-M', '--no-color', hash]);
}

// Which of these words (inline code in an agent's answer) are commits or
// branches of this repository: a commit by its hash (7 to 40 hex digits),
// a branch by its name (local, or a server's copy such as origin/name).
async function resolve(cwd, tokens) {
  const root = await rootOf(cwd);
  const words = [...new Set((tokens || []).map(String))].filter(t => /^[\w./-]{2,120}$/.test(t) && !t.includes('..')).slice(0, 40);
  if (!words.length) return [];
  const refs = (await git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'], { ok: [0, 128] }).catch(() => ''))
    .split('\n').filter(r => r && !r.endsWith('/HEAD'));
  const local = new Set(refs.filter(r => r.startsWith('refs/heads/')).map(r => r.slice(11)));
  const remote = new Map();
  for (const r of refs.filter(x => x.startsWith('refs/remotes/'))) {
    const full = r.slice(13);
    remote.set(full, full);
    const bare = full.replace(/^[^/]+\//, '');
    if (!remote.has(bare)) remote.set(bare, full);
  }
  const found = [];
  for (const t of words) {
    if (local.has(t) || remote.has(t)) {
      found.push({ token: t, kind: 'branch', name: local.has(t) ? t : remote.get(t).replace(/^[^/]+\//, ''), local: local.has(t), remote: remote.get(t) || null });
      continue;
    }
    if (!/^[0-9a-f]{7,40}$/i.test(t) || !/\d/.test(t) || !/[a-f]/i.test(t)) continue;
    const out = await git(root, ['log', '-1', '--format=%H%x09%an%x09%ar%x09%s', `${t}^{commit}`, '--'], { ok: [0, 128] }).catch(() => '');
    const [hash, author, when, ...subject] = out.trim().split('\t');
    if (hash && hash.toLowerCase().startsWith(t.toLowerCase())) found.push({ token: t, kind: 'commit', hash, author, when, subject: subject.join('\t') });
  }
  return found;
}

// Throws away the changes of these files: tracked files go back to the last
// commit, new files go to the Trash (so you can still get them back).
async function discard(cwd, files) {
  const root = await rootOf(cwd);
  const st = await status(root);
  const want = new Set((files || []).map(f => safePath(root, f)));
  const pick = st.files.filter(f => want.has(f.path));
  const { shell } = require('electron');
  for (const f of pick.filter(x => x.untracked)) { await shell.trashItem(path.join(root, f.path)); note(`Moved ${f.path} to the Trash`); }
  const tracked = pick.filter(f => !f.untracked);
  // Added files (and a rename's new path) leave the index and go to the
  // Trash; a rename's old path comes back from the last commit.
  const added = tracked.filter(f => f.kind === 'new' || f.from);
  if (added.length) {
    await git(root, ['rm', '--cached', '-q', '--', ...added.map(f => f.path)]);
    for (const f of added) if (fs.existsSync(path.join(root, f.path))) { await shell.trashItem(path.join(root, f.path)); note(`Moved ${f.path} to the Trash`); }
  }
  const rest = tracked.filter(f => f.kind !== 'new').map(f => f.from || f.path);
  if (rest.length) await git(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...rest]);
  return status(root);
}

module.exports = {
  status, diff, branches, log, show, resolve, outgoing,
  commit: traced(commit), commitAndPush: traced(commitAndPush), pull: traced(pull), push: traced(push), fetch: traced(fetch), switchTo: traced(switchTo), discard: traced(discard), merge: traced(merge), abortMerge: traced(abortMerge),
};
