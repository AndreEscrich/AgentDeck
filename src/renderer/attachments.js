// Images, videos and sounds you drop on (or paste into) the message box, for
// the agent to look at.
//
// Images go to Claude with your message, sized down to at most 1568 pixels on
// the longest side (the size Claude reads best). Claude cannot watch videos,
// so a video is sent as six frames spread over the clip, taken with the
// browser's own video decoder. Claude cannot listen to sounds either: a sound
// file goes as its path, length, sample rate and channels, and its chip shows
// the waveform. Photoshop files (psd, psb) go as their flattened image, made
// by the app (src/photoshop.js), and by their path even without one. The
// message also names each file's path, so the agent can work with the file
// itself. Excel files (xlsx, xlsm) go as their sheets in CSV text, read by
// the app (src/spreadsheet.js), between <spreadsheet> tags that the chat
// does not show (see stripAttachedData in render.js). JSON files go as their
// text the same way, between <json-file> tags, with what they hold (an
// object's keys, an array's length) and whether they parse.
//
// Each view (the Hub, every agent, every saved session) has its own list,
// like the text in the message box.

const MAX_SIDE = 1568;
const FRAME_SIDE = 1024;
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|heic|tiff?|tga|psd|psb)$/i;
// Photoshop files: the window cannot decode them, so their picture comes
// from the app's preview of the file (src/photoshop.js).
const PHOTOSHOP_FILE = /\.(psd|psb)$/i;
const VIDEO_FILE = /\.(mp4|mov|m4v|webm|avi|mkv)$/i;
const SHEET_FILE = /\.(xlsx|xlsm)$/i;
// How much of an Excel file's text goes with the message (about 15,000 tokens).
const SHEET_LIMIT = 60000;
const JSON_FILE = /\.(json|jsonc|json5|geojson|har)$/i;
// How much of a JSON file's text goes with the message (as for Excel files);
// files larger than JSON_READ_LIMIT go by their path only.
const JSON_LIMIT = 60000;
const JSON_READ_LIMIT = 50 * 1024 * 1024;
const AUDIO_FILE = /\.(wav|mp3|ogg|oga|flac|m4a|aac|aiff?|opus)$/i;
// Larger sound files are attached without reading them (no waveform or length).
const AUDIO_READ_LIMIT = 200 * 1024 * 1024;

function kindOfFile(file) {
  if (file.type.startsWith('image/') || IMAGE_FILE.test(file.name)) return 'image';
  if (file.type.startsWith('video/') || VIDEO_FILE.test(file.name)) return 'video';
  if (file.type.startsWith('audio/') || AUDIO_FILE.test(file.name)) return 'audio';
  if (SHEET_FILE.test(file.name)) return 'sheet';
  if (JSON_FILE.test(file.name) || file.type === 'application/json') return 'json';
  return null;
}

function formatClock(s) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}${s < 10 ? '.' + Math.floor((s % 1) * 10) : ''}`;
}

// Draws a picture (an image or a video frame) into a canvas no larger than
// maxSide, and returns it as { mediaType, data (base64), url (for previews) }.
function encode(source, width, height, maxSide, keepAlpha) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  const mediaType = keepAlpha ? 'image/png' : 'image/jpeg';
  const url = canvas.toDataURL(mediaType, 0.86);
  return { mediaType, data: url.slice(url.indexOf(',') + 1), url };
}

async function readImage(file, filePath) {
  let source = file;
  if (PHOTOSHOP_FILE.test(file.name)) {
    if (!filePath) throw new Error('Photoshop files can only be attached from a folder, not pasted.');
    const p = await window.deck.photoshopPicture(filePath, MAX_SIDE);
    if (!p) throw new Error('This Photoshop file has no picture the app can read (save it with "Maximize compatibility"). It goes by its path.');
    source = new Blob([Uint8Array.from(atob(p.data), c => c.charCodeAt(0))], { type: p.type });
  }
  const bitmap = await createImageBitmap(source);
  const keepAlpha = /png|webp|gif/i.test(file.type) || /\.(png|webp|gif|tga|psd|psb)$/i.test(file.name);
  const picture = encode(bitmap, bitmap.width, bitmap.height, MAX_SIDE, keepAlpha);
  bitmap.close?.();
  return { images: [picture], thumb: picture.url };
}

// Six frames spread over the clip (three for clips under 3 seconds).
async function readVideo(file) {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.src = url;
  try {
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('This video format cannot be read here.'));
    });
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const count = duration < 3 ? 3 : 6;
    const images = [];
    const times = [];
    for (let i = 0; i < count; i++) {
      const t = duration ? (duration * (i + 0.5)) / count : 0;
      await new Promise(resolve => {
        video.onseeked = resolve;
        video.currentTime = t;
        if (!duration) resolve();
      });
      images.push(encode(video, video.videoWidth, video.videoHeight, FRAME_SIDE, false));
      times.push(t);
    }
    return { images, thumb: images[Math.floor(images.length / 2)]?.url, duration, times };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// A sound: its length, sample rate and channels, and a picture of its
// waveform for the chip (the loudest and quietest sample in each column).
async function readAudio(file) {
  if (file.size > AUDIO_READ_LIMIT) return { images: [] };
  const decoder = new OfflineAudioContext(1, 1, 44100);
  let buffer;
  try {
    buffer = await decoder.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error('This sound format cannot be read here.');
  }
  const W = 128, H = 128;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#e9a23b';
  const data = buffer.getChannelData(0);
  const per = Math.max(1, Math.floor(data.length / W));
  for (let x = 0; x < W; x++) {
    let lo = 0, hi = 0;
    for (let i = x * per, end = Math.min(data.length, i + per); i < end; i += 4) {
      if (data[i] < lo) lo = data[i];
      if (data[i] > hi) hi = data[i];
    }
    const top = H / 2 - hi * (H / 2 - 8), bottom = H / 2 - lo * (H / 2 - 8);
    g.fillRect(x, top, 1, Math.max(1, bottom - top));
  }
  return { images: [], thumb: canvas.toDataURL('image/png'), duration: buffer.duration, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels };
}

// An Excel file: its sheets, read by the app from the file on disk.
async function readSheet(file, filePath) {
  if (!filePath) throw new Error('Excel files can only be attached from a folder, not pasted.');
  const r = await window.deck.readSpreadsheet(filePath);
  if (!r?.ok) throw new Error(r?.error || 'Could not read this file.');
  return { images: [], sheets: r.sheets };
}

// What the agent gets for an Excel file: its path, then each sheet as CSV.
function sheetNote(a) {
  const head = `Attached Excel file: ${a.path}`;
  if (a.error || !a.sheets) return `${head} (the app could not read it: ${a.error || 'unknown error'}; work with the file itself)`;
  const parts = a.sheets.map(s => {
    const size = `${s.rows} row${s.rows === 1 ? '' : 's'} × ${s.cols} column${s.cols === 1 ? '' : 's'}`;
    const cut = s.shown < s.rows ? `; only the first ${s.shown} rows fit here, read the file for the rest` : '';
    return `Sheet "${s.name}"${s.hidden ? ' (hidden)' : ''} (${size}${cut}):\n${s.csv}`;
  });
  return `${head} (${a.sheets.length} sheet${a.sheets.length === 1 ? '' : 's'}). The app read it as CSV: values as Excel last saved them (formula results, not formulas), dates as YYYY-MM-DD.\n`
    + `<spreadsheet file="${a.name.replace(/"/g, "'")}">\n${parts.join('\n\n')}\n</spreadsheet>`;
}

// A JSON file: its text (the first JSON_LIMIT characters), what it holds,
// and whether it parses (a broken file still goes, with the error).
async function readJson(file) {
  if (file.size > JSON_READ_LIMIT) return { images: [], size: file.size, tooBig: true };
  const text = (await file.text()).replace(/^﻿/, '');
  let summary = '', invalid = '';
  try {
    const v = JSON.parse(text);
    const n = x => x.toLocaleString();
    summary = Array.isArray(v) ? `an array of ${n(v.length)} item${v.length === 1 ? '' : 's'}`
      : v && typeof v === 'object' ? `an object with ${n(Object.keys(v).length)} key${Object.keys(v).length === 1 ? '' : 's'}${Object.keys(v).length ? ` (${Object.keys(v).slice(0, 8).join(', ')}${Object.keys(v).length > 8 ? ', …' : ''})` : ''}`
      : `a single ${v === null ? 'null' : typeof v}`;
  } catch (err) {
    invalid = String(err?.message || 'it does not parse');
  }
  return { images: [], size: file.size, text: text.slice(0, JSON_LIMIT), cut: text.length > JSON_LIMIT ? text.length : 0, summary, invalid };
}

function sizeText(bytes) {
  return bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// What the agent gets for a JSON file: its path, what it holds, then its text.
function jsonNote(a) {
  const where = a.path || a.name;
  if (a.error) return `Attached JSON file: ${where} (the app could not read it: ${a.error}${a.path ? '; work with the file itself' : ''})`;
  if (a.tooBig) return `Attached JSON file: ${where} (${sizeText(a.size)}: too large to send with the message${a.path ? '; read the file itself' : ''})`;
  const about = [sizeText(a.size), a.invalid ? `not valid JSON: ${a.invalid}` : a.summary].filter(Boolean).join(', ');
  const cut = a.cut ? ` Only the first ${JSON_LIMIT.toLocaleString()} of its ${a.cut.toLocaleString()} characters fit here${a.path ? '; read the file for the rest' : '; the rest was not sent'}.` : '';
  return `Attached JSON file: ${where} (${about}).${cut}\n<json-file file="${a.name.replace(/"/g, "'")}">\n${a.text.replace(/<\/json-file>/g, '<\\/json-file>')}\n</json-file>`;
}

function channelsText(n) {
  return n === 1 ? 'mono' : n === 2 ? 'stereo' : `${n} channels`;
}

class Attachments {
  // row: the element above the text box. key(): the current view's key.
  constructor(row, { key, onChange }) {
    this.row = row;
    this.key = key;
    this.onChange = onChange;
    this.lists = new Map();   // view key -> [attachment]
    this.nextId = 1;
  }

  current() {
    return this.lists.get(this.key()) || [];
  }

  // Adds dropped or pasted files to the current view. Files that are not an
  // image, a video, a sound or an Excel file are skipped (and named in the returned list).
  add(files) {
    const key = this.key();
    const list = this.lists.get(key) || [];
    const skipped = [];
    for (const file of files) {
      const kind = kindOfFile(file);
      if (!kind) { skipped.push(file.name); continue; }
      const item = { id: this.nextId++, kind, name: file.name || ({ image: 'Pasted image', video: 'Video', audio: 'Sound', sheet: 'Spreadsheet', json: 'Pasted JSON' })[kind], path: file.deckPath || window.deck.pathForFile?.(file) || null, images: [], thumb: null, ready: null };
      item.ready = ({ image: readImage, video: readVideo, audio: readAudio, sheet: readSheet, json: readJson })[kind](file, item.path)
        .then(r => Object.assign(item, r, { done: true }))
        .catch(err => { item.error = err?.message || 'Could not read this file.'; })
        .finally(() => this.render());
      list.push(item);
    }
    this.lists.set(key, list);
    this.render();
    window.uiSound?.(skipped.length && skipped.length === files.length ? 'refuse' : 'attach');
    return skipped;
  }

  remove(id) {
    window.uiSound?.('detach');
    const key = this.key();
    this.lists.set(key, this.current().filter(a => a.id !== id));
    this.render();
  }

  // Takes the current view's attachments for sending: waits until all are
  // read, then returns { images, note } and empties the list. note is text
  // for the message that names each file (and the frame times of videos).
  async take() {
    const key = this.key();
    const list = this.lists.get(key) || [];
    this.lists.delete(key);
    this.render();
    await Promise.all(list.map(a => a.ready));
    const images = [];
    const lines = [];
    for (const a of list) {
      // A Photoshop file goes with its picture when the app could make one,
      // and by its path either way: the agent works with the file itself.
      if (a.path && PHOTOSHOP_FILE.test(a.name)) {
        lines.push(a.images.length
          ? `Attached Photoshop file: ${a.path} (the picture is its flattened image; it has layers you can read from the file)`
          : `Attached Photoshop file: ${a.path} (the app could not make a picture of it; work with the file itself)`);
        images.push(...a.images.map(({ mediaType, data }) => ({ mediaType, data })));
        continue;
      }
      if (a.kind === 'sheet') {
        if (a.path) lines.push(sheetNote(a));
        continue;
      }
      if (a.kind === 'json') {
        lines.push(jsonNote(a));
        continue;
      }
      if (a.error || (a.kind !== 'audio' && !a.images.length)) continue;
      if (a.kind === 'image') {
        lines.push(`Attached image: ${a.path || a.name}`);
      } else if (a.kind === 'audio') {
        const about = a.duration ? ` (${formatClock(a.duration)} long, ${a.sampleRate} Hz, ${channelsText(a.channels)})` : '';
        lines.push(`Attached sound: ${a.path || a.name}${about}. You cannot listen to it; work with the file itself when you need its contents.`);
      } else {
        lines.push(`Attached video: ${a.path || a.name} (${formatClock(a.duration || 0)} long). The ${a.images.length} pictures for it are frames at ${a.times.map(formatClock).join(', ')}.`);
      }
      images.push(...a.images.map(({ mediaType, data }) => ({ mediaType, data })));
    }
    return { images, note: lines.join('\n') };
  }

  render() {
    const list = this.current();
    this.row.textContent = '';
    this.row.classList.toggle('hidden', !list.length);
    for (const a of list) {
      const reading = !a.thumb && !a.error && !((a.kind === 'audio' || a.kind === 'sheet' || a.kind === 'json') && a.done);
      const chip = el('div', `attach-chip ${a.kind}` + (a.error ? ' error' : '') + (reading ? ' loading' : ''));
      chip.title = a.error ? `${a.name}: ${a.error}` : a.path || a.name;
      if (a.thumb) {
        const img = document.createElement('img');
        img.src = a.thumb;
        img.alt = a.name;
        chip.appendChild(img);
      }
      if (a.kind === 'video') chip.appendChild(el('span', 'attach-badge', a.duration ? `▶ ${formatClock(a.duration)}` : '▶'));
      if (a.kind === 'audio') chip.appendChild(el('span', 'attach-badge', a.duration ? `♪ ${formatClock(a.duration)}` : '♪'));
      if (a.kind === 'sheet') {
        // A small sheet: the file's name over a grid, and how many sheets.
        chip.appendChild(el('span', 'attach-sheet-name', a.name.replace(/\.(xlsx|xlsm)$/i, '')));
        if (a.sheets) {
          chip.appendChild(el('span', 'attach-badge', `${a.sheets.length} sheet${a.sheets.length === 1 ? '' : 's'}`));
          chip.title = `${a.path}\n${a.sheets.map(s => `${s.name}: ${s.rows} rows × ${s.cols} columns${s.shown < s.rows ? ` (first ${s.shown} rows go with the message)` : ''}`).join('\n')}`;
        }
      }
      if (a.kind === 'json') {
        // Braces with the file's name, and its size; red-edged when it does
        // not parse (it still goes, with the error).
        chip.appendChild(el('span', 'attach-json-mark', '{ }'));
        chip.appendChild(el('span', 'attach-sheet-name', a.name.replace(/\.json$/i, '')));
        if (a.done) {
          chip.appendChild(el('span', 'attach-badge', a.invalid ? 'not JSON' : sizeText(a.size)));
          chip.classList.toggle('invalid', !!a.invalid);
          chip.title = `${a.path || a.name}\n${a.tooBig ? `${sizeText(a.size)}: too large to send; the agent gets its path` : a.invalid ? `Not valid JSON: ${a.invalid}\nIt goes as text anyway.` : `${sizeText(a.size)}, ${a.summary}${a.cut ? `\nThe first ${JSON_LIMIT.toLocaleString()} characters go with the message${a.path ? '; the agent can read the rest from the file' : ''}` : ''}`}`;
        }
      }
      if (a.error) chip.appendChild(el('span', 'attach-badge', '!'));
      const remove = el('button', 'attach-remove', '✕');
      remove.type = 'button';
      remove.title = 'Remove';
      remove.onclick = () => this.remove(a.id);
      chip.appendChild(remove);
      this.row.appendChild(chip);
    }
    this.onChange?.();
  }
}

window.Attachments = Attachments;
