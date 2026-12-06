// Reads the session history that Claude Code saves under ~/.claude/projects.
// Each project folder holds one .jsonl file per session, with one JSON object per line.

const fs = require('fs');
const path = require('path');
const os = require('os');

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 64 * 1024;
// A first message with screenshots is one long line (300 KB for six images)
// that HEAD_BYTES cuts in half. Then the start is read again, this far.
const LONG_HEAD_BYTES = 16 * 1024 * 1024;

function readSlice(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function parseLines(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a slice can cut a line in half */ }
  }
  return out;
}

// Returns the plain text of a user message, or null when the message is not
// something the person typed (tool results, slash-command output, meta lines).
function userText(entry) {
  if (entry.type !== 'user' || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return null;
  const content = entry.message?.content;
  let text = null;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    const parts = content.filter(c => c.type === 'text').map(c => c.text);
    if (parts.length) text = parts.join('\n');
  }
  // The group's shared notes that Agent Hub sends along are not your words.
  if (text) text = text.replace(/^(\s*<(group-notes|handoff)\b[^>]*>[\s\S]*?<\/\2>)+\s*/, '');
  if (!text) return null;
  if (/^\s*<(command-|local-command|system-reminder)/.test(text)) return null;
  return text;
}

function summarize(file) {
  const stat = fs.statSync(file);
  let head = parseLines(readSlice(file, 0, Math.min(stat.size, HEAD_BYTES)));
  if (stat.size > HEAD_BYTES && !head.some(e => userText(e))) {
    head = parseLines(readSlice(file, 0, Math.min(stat.size, LONG_HEAD_BYTES)));
  }
  const tailStart = Math.max(0, stat.size - TAIL_BYTES);
  const tail = tailStart > 0 ? parseLines(readSlice(file, tailStart, TAIL_BYTES)) : head;

  let cwd = null;
  let firstPrompt = null;
  let customTitle = null;
  for (const e of head) {
    if (!cwd && e.cwd) cwd = e.cwd;
    if (!firstPrompt) firstPrompt = userText(e);
    if (e.type === 'custom-title') customTitle = e.customTitle;
  }
  // The newest custom title wins, and it is usually near the end of the file.
  // A file that starts with a compaction's summary (then tool output) has no
  // message of yours near its start: its latest one is near the end, as a
  // message or as Claude Code's "last-prompt" note.
  let lastPrompt = null;
  for (const e of tail) {
    if (!cwd && e.cwd) cwd = e.cwd;
    if (e.type === 'custom-title') customTitle = e.customTitle;
    if (e.type === 'last-prompt' && e.lastPrompt) lastPrompt = e.lastPrompt;
    else if (!firstPrompt) lastPrompt = userText(e) || lastPrompt;
  }
  if (!firstPrompt) firstPrompt = lastPrompt;
  // A session of an agent is listed even when no message of yours is found,
  // so its Hub tile can still open it.
  if (!firstPrompt && !customTitle) {
    if (!cwd) return null;
    firstPrompt = 'Untitled session';
  }

  return {
    id: path.basename(file, '.jsonl'),
    file,
    cwd,
    title: customTitle || firstPrompt.split('\n')[0].slice(0, 120),
    updatedAt: stat.mtimeMs,
  };
}

// The History entry of each file, kept while the file does not change. While
// agents work, the list is read again every few seconds, and reading all
// files each time blocked the app for about 200 ms.
const summaries = new Map();   // file -> { mtimeMs, size, summary }

function summarizeCached(file) {
  const stat = fs.statSync(file);
  const hit = summaries.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.summary;
  const summary = summarize(file);
  summaries.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
  return summary;
}

function listSessions() {
  if (!fs.existsSync(PROJECTS_DIR)) return [];
  const sessions = [];
  for (const dir of fs.readdirSync(PROJECTS_DIR)) {
    const full = path.join(PROJECTS_DIR, dir);
    let files;
    try { files = fs.readdirSync(full); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      try {
        const s = summarizeCached(path.join(full, f));
        if (s) sessions.push(s);
      } catch { /* skip unreadable files */ }
    }
  }
  sessions.sort((a, b) => b.updatedAt - a.updatedAt);
  return sessions;
}

// Converts a saved transcript into the same message shape that a live agent
// emits, so the renderer can draw both with one code path.
function loadTranscript(file) {
  const entries = parseLines(fs.readFileSync(file, 'utf8'));
  const messages = [];
  let cwd = null;
  for (const e of entries) {
    if (e.isSidechain) continue;
    if (!cwd && e.cwd) cwd = e.cwd;
    if (e.type === 'assistant' && e.message) {
      // uuid and session: where going back to your next message continues from.
      // timestamp: when it was said, for how long each tool call took.
      messages.push({ type: 'assistant', message: e.message, uuid: e.uuid, session_id: e.sessionId, timestamp: e.timestamp });
    } else if (e.type === 'system' && e.subtype === 'compact_boundary') {
      // Claude Code summarized the conversation up to here (see autoCompact).
      messages.push({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: e.compactMetadata?.trigger, pre_tokens: e.compactMetadata?.preTokens } });
    } else if (e.type === 'user' && e.message && !e.isMeta && !e.isCompactSummary) {
      const content = e.message.content;
      const hasToolResult = Array.isArray(content) && content.some(c => c.type === 'tool_result');
      if (hasToolResult || userText(e)) messages.push({ type: 'user', message: e.message, tool_use_result: e.toolUseResult, timestamp: e.timestamp });
    }
  }
  return { cwd, messages };
}

module.exports = { listSessions, loadTranscript, PROJECTS_DIR };
