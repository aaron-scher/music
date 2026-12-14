// Brett Box Studio - plain JS, no build step. Talks to server.py; audio via Web Audio.
// Top: a transport bar that plays like the box (transport.js decides A/B/Fill exactly like the firmware), with the EQ and room.
// Below: the songs on the box, the selected song's A / B / Fill, the rhythm library, the rhythm editor.
'use strict';
const $ = (id) => document.getElementById(id);
const VEL = { '.': 0, o: 90, x: 170, X: 255, f: 170 };
const FLAM_VEL = 90;
const TICKS = 24;
const PARTS = ['a', 'b', 'fill'], LET = ['A', 'B', 'F'];

let DB = null;                 // {patterns, kits, songs, bank, lanes, laneNames, mtime}
let cur = { slug: null, p: null };      // the rhythm open in RHYTHMS (the editor)
let songSel = null;            // slug of the song shown in SONGS
let knownMtime = 0;

// ------------------------------------------------------------------ helpers
const clone = (o) => JSON.parse(JSON.stringify(o));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const slugify = (s) => (s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled');
const steps = (p) => p.beats_per_bar * p.steps_per_beat;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function meterLabel(p) {
  const b = p.beats_per_bar, s = p.steps_per_beat;
  if (s === 3) return b === 4 ? '4/4 shuffle' : `${b}x3`;
  if (s === 6) return `${b}/4 triplets`;
  if (s === 2) return `${b}/8`;
  return `${b}/4`;
}
const styleOf = (p) => ((p.tags || []).find((t) => t !== 'fill') || 'other');
function msg(t, isErr) { $('msg').textContent = t; $('msg').style.color = isErr ? '#ff8a80' : ''; if (!isErr) setTimeout(() => { if ($('msg').textContent === t) $('msg').textContent = ''; }, 4000); }
async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error((j.errors || [r.statusText]).join('\n'));
  if (j.mtime) knownMtime = Math.max(knownMtime, j.mtime);
  return j;
}
const boxSongs = () => DB.bank.songs.filter((s) => DB.songs[s]);
const boxKits = () => (DB.bank.kits === 'all' ? Object.keys(DB.kits) : DB.bank.kits.filter((k) => DB.kits[k]));
const kitShort = (k) => (DB.kits[k] ? DB.kits[k].short || k.slice(0, 4).toUpperCase() : '?');

// ------------------------------------------------------------------ load
async function load() {
  const r = await fetch('/api/all');
  DB = await r.json();
  knownMtime = DB.mtime; snapshotSongs(); showUndo();
  if (DB.errors && DB.errors.length) msg('validate: ' + DB.errors[0] + (DB.errors.length > 1 ? ` (+${DB.errors.length - 1})` : ''), true);
  const list = boxSongs();
  if (sim.tr.song >= list.length) { sim.tr.song = 0; sim.tr.songChanged = true; }
  if (sim.tr.songChanged || !sim.kit) simLoadSong();
  if (!songSel || !DB.songs[songSel]) songSel = list[sim.tr.song] || Object.keys(DB.songs)[0];
  if (cur.slug && DB.patterns[cur.slug]) { if (!rhythmSaveTimer) cur.p = clone(DB.patterns[cur.slug]); } else cur = { slug: null, p: null };
  watchSlug = null;
  renderPickFilters(); renderRhythmFilters(); renderSongList(); renderSong(); renderPick(); renderKitChecks(); updateFlash();
  if (room === 'rhythms') {
    if (!cur.slug) openRhythm(DB.songs[songSel]?.[PARTS[target]]?.pattern || Object.keys(DB.patterns)[0]);
    renderRhythmList(); renderEditor();
  }
}

// ------------------------------------------------------------------ audio engine
// Two engines behind one bus:
//  box mode ("as the box hears it", default): the AudioContext runs at 22050 Hz like the box; samples are the box's own
//    8-bit data (/api/boxpcm), hits use the box's amplitude formula, and the room, tone (tilt EQ), master and limiter run
//    in an AudioWorklet (boxdsp.js) that is the same integer code as the firmware (firmware/dsp_test/run.sh proves it).
//  studio mode: the original hi-fi chain (raw WAVs, convolution room, shelving EQ, limiter).
// Then the volume knob, like the box: level x (volume / 100)^2.
let ctx = null, bus = null, ctxReady = null;
const buffers = {};            // studio: file -> AudioBuffer; box: lane id -> AudioBuffer
const boxLanes = {};           // box: kit slug -> {lane: {id, def}}
const sentDefs = new Set();    // box: tail ids already sent to the worklet
let boxMode = true; try { boxMode = localStorage.getItem('rb.box') !== '0'; } catch (e) { /* no storage */ }
function amp15(vel, level) { return Math.trunc((vel * level * 13493) / 10000); }   // same as boxdsp.h
// Every part plays equally loud (Aaron 2026-12-03). The same whole-number sum as boxsound.part_gain and the firmware's
// loudnessGain: the pattern's hit energies x the kit's sample loudness (DB.loud, from the server), at the song's tempo.
function patternEnergy(p) {
  return DB.lanes.map((lane) => {
    const lv = (p.levels || {})[lane] ?? 100; let e = 0;
    for (const c of p.lanes[lane] || '') {
      let a = amp15(VEL[c] || 0, lv); e += Math.floor(a * a / 4096);
      if (c === 'f') { a = amp15(FLAM_VEL, lv); e += Math.floor(a * a / 4096); }
    }
    return e;
  });
}
function partGain(p, kitSlug, tempo) {         // 1/256
  const L = DB.loud && DB.loud.kits[kitSlug]; if (!L || !p) return 256;
  const E = patternEnergy(p); let s = 0;
  for (let i = 0; i < E.length; i++) s += E[i] * L[i];
  if (s <= 0) return 256;
  const g = Math.trunc(Math.sqrt(DB.loud.target * p.beats_per_bar * 60 / (tempo * s)) * 256 + 0.5);
  return Math.max(DB.loud.min, Math.min(DB.loud.max, g));
}

async function makeBus(c) {
  const out = c.createGain(); out.connect(c.destination);
  if (boxMode) {
    await c.audioWorklet.addModule('boxdsp.js');
    const node = new AudioWorkletNode(c, 'boxfx', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 1, channelCountMode: 'explicit' });
    const input = c.createGain();
    input.connect(node).connect(out);
    bus = { input, node, out, box: true };
  } else {
    const input = c.createGain();
    const low = c.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 700;
    const high = c.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 700;
    const dry = c.createGain(); const wet = c.createGain(); wet.gain.value = 0;
    const conv = c.createConvolver();
    const len = Math.floor(c.sampleRate * 2.2), ir = c.createBuffer(2, len, c.sampleRate);   // synthetic room: decaying noise
    for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6) * (i < 400 ? i / 400 : 1); }
    conv.buffer = ir;
    const master = c.createGain(); master.gain.value = 0.45;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.001; limiter.release.value = 0.08;
    input.connect(dry).connect(low);
    input.connect(conv).connect(wet).connect(low);
    low.connect(high).connect(master).connect(limiter).connect(out);
    bus = { input, dry, wet, low, high, master, out, box: false };
  }
  applyFx();
}
function applyFx() {
  if (!bus) return;
  const { room, tone, vol } = sim;
  if (bus.box) bus.node.port.postMessage({ type: 'set', room, tone });
  else {
    bus.wet.gain.value = room / 100 * 0.9; bus.dry.gain.value = 1 - room / 100 * 0.35;
    const db = (tone - 50) / 50 * 8; bus.low.gain.value = -db; bus.high.gain.value = db;
  }
  bus.out.gain.value = (vol / 100) ** 2;
}
function audio() {
  if (!ctxReady) ctxReady = (async () => {
    let c;
    if (boxMode) { try { c = new AudioContext({ sampleRate: 22050 }); } catch (e) { c = new AudioContext(); } }
    else c = new (window.AudioContext || window.webkitAudioContext)();
    ctx = c; await makeBus(c); return c;
  })();
  return ctxReady.then(async (c) => { if (c.state === 'suspended') await c.resume(); return c; });
}
// The browser lets sound start only inside a click: wake it on every press, before anything waits for it.
document.addEventListener('pointerdown', () => { if (!ctx) audio(); else if (ctx.state === 'suspended') ctx.resume(); }, true);
document.addEventListener('keydown', () => { if (ctx && ctx.state === 'suspended') ctx.resume(); }, true);
async function loadFile(file) {
  if (buffers[file]) return buffers[file];
  const c = await audio();
  const r = await fetch('/samples/' + file.split('/').map(encodeURIComponent).join('/'));
  const buf = await c.decodeAudioData(await r.arrayBuffer());
  buffers[file] = buf; return buf;
}
async function loadBoxKit(slug) {
  const c = await audio();
  if (!boxLanes[slug]) boxLanes[slug] = (await (await fetch(`/api/boxkit/${encodeURIComponent(slug)}`)).json()).lanes;
  const lanes = boxLanes[slug];
  await Promise.all(Object.entries(lanes).map(async ([lane, { id, def }]) => {
    if (!sentDefs.has(id)) { bus.node.port.postMessage({ type: 'def', id, def }); sentDefs.add(id); }
    if (buffers[id]) return;
    const raw = new Int16Array(await (await fetch(`/api/boxpcm/${encodeURIComponent(slug)}/${lane}`)).arrayBuffer());
    const b = c.createBuffer(1, Math.max(1, raw.length), 22050), d = b.getChannelData(0);
    for (let i = 0; i < raw.length; i++) d[i] = raw[i] / 32768;
    buffers[id] = b;
  }));
}
const kitLoads = {};
function preloadKit(kitSlug) {
  const k = DB.kits[kitSlug]; if (!k) return Promise.resolve();
  const key = (boxMode ? 'box:' : 'hifi:') + kitSlug;
  if (!kitLoads[key]) kitLoads[key] = (boxMode ? loadBoxKit(kitSlug) : Promise.all(DB.lanes.map((l) => loadFile(k.lanes[l].file).catch(() => null))))
    .catch((e) => { delete kitLoads[key]; msg('kit: ' + e.message, true); });
  return kitLoads[key];
}
$('boxMode').checked = boxMode;
$('boxMode').addEventListener('change', async () => {
  boxMode = $('boxMode').checked; try { localStorage.setItem('rb.box', boxMode ? '1' : '0'); } catch (e) { /* ignore */ }
  stopAll();
  if (ctx) { try { await ctx.close(); } catch (e) { /* ignore */ } }
  ctx = null; bus = null; ctxReady = null; sentDefs.clear();
  for (const k in buffers) delete buffers[k];
  for (const k in kitLoads) delete kitLoads[k];
  msg(boxMode ? 'as the box hears it: 22050 Hz, 8-bit samples, the box room and tone' : 'studio sound: original samples, convolution room');
});
function hit(c, kitSlug, lane, vel, level, t, gain = 256) {
  const kit = DB.kits[kitSlug]; if (!kit || !bus) return null;
  const e = kit.lanes[lane];
  let buf, v;
  if (bus.box) {
    t = Math.round(t * c.sampleRate) / c.sampleRate;
    const bl = boxLanes[kitSlug] && boxLanes[kitSlug][lane]; if (!bl || !buffers[bl.id]) return null;
    let amp = amp15(Math.min(255, vel), level); if (amp <= 0) return null;
    amp = Math.min(DB.loud ? DB.loud.ampMax : 65535, (amp * gain) >> 8);
    buf = buffers[bl.id]; v = amp / 32768;
    bus.node.port.postMessage({ type: 'hit', frame: Math.max(0, Math.round(t * c.sampleRate)), id: bl.id, amp });
  } else {
    buf = buffers[e.file]; if (!buf) return null;
    v = Math.min(255, vel) / 170 * (e.gain || 1) * 0.7 * level / 100 * gain / 256;
  }
  const src = c.createBufferSource(); src.buffer = buf;
  const g = c.createGain();
  g.gain.setValueAtTime(v, t);
  const maxS = (e.max_ms || 100000) / 1000;
  if (!bus.box && maxS < buf.duration) { g.gain.setValueAtTime(v, t + maxS - 0.01); g.gain.linearRampToValueAtTime(0, t + maxS); }
  src.connect(g).connect(bus.input);
  src.start(t); src.stop(t + Math.min(buf.duration, maxS) + 0.05);
  return { src, g, t, lane };
}
async function hitNow(kitSlug, lane, vel, level, gain) {
  const c = await audio(); if (!DB.kits[kitSlug]) return;
  await preloadKit(kitSlug);
  hit(c, kitSlug, lane, vel, level ?? 100, c.currentTime, gain);
}
async function playFile(file) { const c = await audio(); const buf = await loadFile(file); const s = c.createBufferSource(); s.buffer = buf; s.connect(bus.input); s.start(); }

// ------------------------------------------------------------------ player
// Bar by bar. A source gives each new bar: {pattern, kit(), tempo(), swing, accent, part, slot}; kit and tempo are read
// live at every step, so kit mode and the tempo encoder act at once, like on the box.
const player = { on: false, kind: null, getBar: null, bar: null, first: true, step: 0, nextStep: 0, timer: null, barMarks: [], stepMarks: [], voices: [] };
const LOOKAHEAD = 0.25;          // notes go to the audio thread this far ahead, so a busy page never makes one late
let playToken = 0;          // bumped by every click that starts or stops something
function startPlayer(kind, getBar, token = playToken) {
  stopPlayer();
  return audio().then((c) => {
    if (token !== playToken) return;
    player.on = true; player.kind = kind; player.getBar = getBar; player.bar = null; player.first = true; player.step = 0;
    player.nextStep = c.currentTime + 0.06; player.barMarks = []; player.stepMarks = []; player.voices = [];
    player.timer = setInterval(schedule, 20);
    schedule();
  });
}
function stopPlayer() {
  player.on = false; clearInterval(player.timer); player.barMarks = []; player.stepMarks = [];
  if (bus && bus.box) bus.node.port.postMessage({ type: 'stop' });   // drop hits scheduled ahead; the room rings out
  if (ctx) { const now = ctx.currentTime; for (const v of player.voices) { try { v.g.gain.cancelScheduledValues(now); v.g.gain.setValueAtTime(v.g.gain.value, now); v.g.gain.linearRampToValueAtTime(0, now + 0.02); v.src.stop(now + 0.03); } catch (e) { /* ended */ } } }
  player.voices = []; player.kind = null;
  document.querySelectorAll('.now').forEach((e) => e.classList.remove('now'));
  document.querySelectorAll('button.playing').forEach((e) => e.classList.remove('playing'));
}
function schedule() {
  const c = ctx; if (!player.on) return;
  let guard = 0;
  while (player.nextStep < c.currentTime + LOOKAHEAD && guard++ < 200) {
    if (!player.bar) {
      player.bar = player.getBar(player.first); player.first = false; player.step = 0;
      if (!player.bar) { stopAll(); return; }
      const b = player.bar, p = b.pattern;
      player.barMarks.push({ t: player.nextStep, dur: steps(p) * (TICKS / p.steps_per_beat) * 60 / (b.tempo() * TICKS), ...b });
    }
    const b = player.bar, p = b.pattern, kitSlug = b.kit(), kit = DB.kits[kitSlug];
    if (b.gainKit !== kitSlug || player.step === 0) { b.gainKit = kitSlug; b.gain = partGain(p, kitSlug, (b.gainTempo || b.tempo)()); }   // like the box: at each bar and on a kit change
    const spb = p.steps_per_beat, tps = TICKS / spb, tickLen = 60 / (b.tempo() * TICKS), s = player.step;
    const sw = spb % 2 === 0 ? Math.min(b.swing || 0, tps - 1) : 0;
    const t0 = player.nextStep, t = t0 + (s % 2 ? sw * tickLen : 0);
    const acc = (p.accent || '')[s];
    if (kit) for (const lane of DB.lanes) {        // lane order = the box's order (matters only for voice stealing)
      const ch = (p.lanes[lane] || '')[s]; let v = VEL[ch] || 0; if (!v) continue;
      if (acc && acc !== '.') v = Math.min(255, v + Math.floor(v * (b.accent ?? 40) / 100));
      const lv = (p.levels || {})[lane] ?? 100, real = p.voices === 'real';
      if (ch === 'f') voice(c, kitSlug, lane, FLAM_VEL, lv, Math.max(c.currentTime, t - tickLen), real, b.gain);
      voice(c, kitSlug, lane, v, lv, t, real, b.gain);
    }
    player.stepMarks.push({ t, step: s, slug: b.slug });
    player.nextStep = t0 + tps * tickLen; player.step++;
    if (player.step >= steps(p)) player.bar = null;
  }
  player.barMarks = player.barMarks.filter((m, i, a) => i === a.length - 1 || a[i + 1].t > c.currentTime - 1);
  player.stepMarks = player.stepMarks.filter((m) => m.t > c.currentTime - 1);
  player.voices = player.voices.filter((v) => v.t > c.currentTime - 4);
}
function cutAt(ov, t) { try { ov.g.gain.setValueAtTime(ov.g.gain.value, t); ov.g.gain.linearRampToValueAtTime(0, t + 0.004); } catch (e) { /* ended */ } }
function voice(c, kitSlug, lane, vel, level, t, real = true, gain = 256) {
  const kit = DB.kits[kitSlug];
  if (real) {
    for (const ov of player.voices) if (ov.lane === lane && ov.t < t) cutAt(ov, t);
    for (const [a, b] of kit.chokes || []) if (lane === a) for (const ov of player.voices) if (ov.lane === b && ov.t < t) cutAt(ov, t);
  }
  const v = hit(c, kitSlug, lane, vel, level, t, gain); if (!v) return;
  player.voices.push(v);
}
function nowMark() {                 // the bar playing right now (marks are scheduled a little ahead)
  if (!player.on || !ctx) return null;
  const now = ctx.currentTime; let m = null;
  for (const x of player.barMarks) if (x.t <= now) m = x;
  return m;
}
function stopAll() { const was = wanted; wanted = null; playToken++; if (sim.tr.playing) sim.tr.stop(); stopPlayer(); if (was) renderLists(); }
function playButton() {            // space = the box's Play: pause / resume (a part or library preview just stops)
  if (sim.tr.playing) { wanted = null; playToken++; sim.tr.pause(); stopPlayer(); return; }
  if (player.on || wanted) { stopAll(); return; }
  boxPlay();
}
function boxStop() { stopAll(); sim.tr.stop(); simLoadSong(); }   // Escape = Play held on the box: back to A, saved tempo and kit

// hearing one rhythm on its own, looping: click a part or a library row; click it again (or space) = stop.
// While the editor has that rhythm open, the unsaved version plays, so edits are heard at once.
function clicks(el, one, two) {
  el.onclick = (e) => { if (!e.target.closest('select,input,button')) one(e); };
  el.ondblclick = (e) => { if (!e.target.closest('select,input,button')) two(e); };
}
const live = (slug) => (cur.p && cur.slug === slug ? cur.p : DB.patterns[slug]);
let wanted = null;                 // what was last clicked to play: set at once, so a second click always stops it
const hearing = (key) => wanted === key;
function audition(key, o) {       // o: {slug(), kit(), tempo(), swing(), part}. Same thing again = stop; anything else = switch now.
  if (hearing(key)) { stopAll(); return; }
  stopAll(); wanted = key; const token = playToken;
  renderLists();
  preloadKit(o.kit()).then(() => {
    if (token !== playToken) return;
    return startPlayer('preview', () => { const slug = o.slug(), p = live(slug); return p && { pattern: p, slug, kit: o.kit, tempo: o.tempo, swing: o.swing(), accent: 40, part: -1, gridPart: o.part }; }, token);
  }).then(() => { if (token === playToken) player.previewKey = key; boxKits().forEach(preloadKit); });   // then the rest, so a kit switch sounds at once
}

// ------------------------------------------------------------------ the box (simulator)
const sim = { tr: new Transport(0), kit: '', tempoOffset: 0, vol: 80, tone: 50, room: 65,
  kitMode: false, kitModeAt: 0, browse: -1, browseAt: 0, pop: null, popUntil: 0 };
const simSong = (i = sim.tr.song) => DB.songs[boxSongs()[i]];
// One drum machine per song, for A, B and Fill (Aaron 2026-12-02). A rhythm's own kit is only for hearing it on its own.
const songKit = (s) => (s && (s.kit || DB.patterns[s.a?.pattern]?.kit)) || boxKits()[0];
function simLoadSong() {
  const s = simSong(); if (!s) return;
  sim.kit = songKit(s);
  sim.tempoOffset = 0; sim.kitMode = false; sim.tr.songChanged = false;
  preloadKit(sim.kit);
}
function partTempo(i, part) { const s = simSong(i); if (!s) return 100; return s[PARTS[part]].tempo || s.tempo || 100; }
function simBpm(part) { return clamp(partTempo(sim.tr.song, part) + sim.tempoOffset, 30, 300); }
function boxBar(first) {
  const tr = sim.tr;
  const part = first ? tr.part() : tr.barLine();
  if (tr.songChanged) { simLoadSong(); followBoxSong(); }
  const s = simSong(); if (!s) return null;
  const slug = s[PARTS[part]].pattern, p = live(slug); if (!p) return null;
  return { pattern: p, slug, gridPart: boxSongs()[tr.song] === songSel ? part : -1, kit: () => sim.kit, tempo: () => simBpm(part), gainTempo: () => partTempo(tr.song, part), swing: s.swing || 0, accent: s.accent ?? 40, part, slot: tr.slot };
}
function boxPlay() {               // start or resume: beat 1 of A, or of the part it was paused on / A/B picked (Fill first if asked)
  if (sim.tr.playing) { stopAll(); return; }
  stopAll(); const token = playToken;
  const resume = sim.tr.paused; sim.tr.start(); if (!resume) sim.tr.barLine(); sim.browse = -1;   // paused: the same part again from its beat 1
  audio().then(() => { boxKits().forEach((k) => preloadKit(k)); return preloadKit(sim.kit); })
    .then(() => { if (sim.tr.playing && token === playToken) startPlayer('box', boxBar, token); });
}
function popUp(kind, value) { sim.pop = { kind, value }; sim.popUntil = performance.now() + 1500; }
const box = {
  songTurn(d) {
    const n = boxSongs().length; if (!n) return;
    const tr = sim.tr;
    if (tr.playing) {
      const from = sim.browse >= 0 ? sim.browse : (tr.nextSong >= 0 ? tr.nextSong : tr.song);
      sim.browse = ((from + d) % n + n) % n; sim.browseAt = performance.now();
      simSong(sim.browse) && preloadKit(songKit(simSong(sim.browse)));
    } else {
      tr.selectSong(((tr.song + d) % n + n) % n);
      if (tr.songChanged) { simLoadSong(); followBoxSong(); }
    }
  },
  songPush() {
    if (sim.tr.playing && sim.browse >= 0) { sim.tr.selectSong(sim.browse); sim.browse = -1; sim.kitMode = false; }
  },
  tempoTurn(d) {
    if (sim.kitMode) {
      const kits = boxKits(); let i = kits.indexOf(sim.kit); if (i < 0) i = 0;
      sim.kit = kits[((i + d) % kits.length + kits.length) % kits.length]; preloadKit(sim.kit);
      sim.kitModeAt = performance.now();
    } else {
      const base = partTempo(sim.tr.song, displayPart());
      sim.tempoOffset = clamp(base + sim.tempoOffset + d, 30, 300) - base; popUp('tempo');
    }
  },
  tempoPush() { sim.kitMode = !sim.kitMode; sim.kitModeAt = performance.now(); sim.pop = null; if (sim.kitMode) boxKits().forEach(preloadKit); },
  ab() { sim.tr.pressAB(); },
  fill() { sim.tr.pressFill(); },
};
function displayPart() { const m = nowMark(); return sim.tr.playing && m && player.kind === 'box' ? m.part : sim.tr.startSlot; }

// the transport bar: the EQ and room sliders (listening only, like the box's pots)
$('fxTone').addEventListener('input', () => { sim.tone = +$('fxTone').value; applyFx(); });
$('fxTone').addEventListener('dblclick', () => { $('fxTone').value = 50; sim.tone = 50; applyFx(); });
$('fxRoom').addEventListener('input', () => { sim.room = +$('fxRoom').value; applyFx(); });

// ------------------------------------------------------------------ the two rooms (Aaron 2026-12-02)
// SONGS: what goes on the box. A song is three picks from the collection, plays in its one drum machine at its tempo;
//   nothing about a beat can change there (the grid only shows what plays).
// RHYTHMS: the collection. The only place a beat can change; a rhythm plays in its own drum machine and tempo there.
let room = 'songs'; try { room = localStorage.getItem('rb.room') || 'songs'; } catch (e) { /* no storage */ }
function setRoom(r) {
  room = r; try { localStorage.setItem('rb.room', r); } catch (e) { /* no storage */ }
  $('songsRoom').classList.toggle('hidden', r !== 'songs'); $('rhythmsRoom').classList.toggle('hidden', r !== 'rhythms');
  $('roomSongs').classList.toggle('on', r === 'songs'); $('roomRhythms').classList.toggle('on', r === 'rhythms');
  document.querySelectorAll('.now').forEach((e) => e.classList.remove('now'));
  if (!DB) return;
  if (r === 'songs') { flushRhythm(); watchSlug = null; renderSongList(); renderSong(); renderPick(); }
  else {
    if (!cur.slug || !DB.patterns[cur.slug]) openRhythm(DB.songs[songSel]?.[PARTS[target]]?.pattern || Object.keys(DB.patterns)[0]);
    renderRhythmFilters(); renderRhythmList(); renderEditor(); revealRhythm(cur.slug);
  }
}
$('roomSongs').onclick = () => setRoom('songs');
$('roomRhythms').onclick = () => { backTo = null; setRoom('rhythms'); };
const renderLists = () => { if (room === 'songs') renderPick(); else renderRhythmList(); };

document.addEventListener('keydown', (e) => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && !['checkbox', 'range', 'button'].includes(document.activeElement.type);
  if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); flushRhythm(); return; }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing && room === 'songs') { e.preventDefault(); undo(); return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space') { e.preventDefault(); if (room === 'rhythms') toggleRhythm(); else playButton(); return; }
  if (room !== 'songs') return;
  const k = e.key.toLowerCase();
  if (k === 'b') box.ab();
  else if (k === 'f') { if (!e.repeat) { box.fill(); sim.tr.fillHold(true); } }   // held = the fill repeats (like the box, 2026-12-03)
  else if (e.key === 'ArrowRight') { e.preventDefault(); box.songTurn(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); box.songTurn(-1); }
  else if (e.key === 'Enter') box.songPush();
  else if (e.key === 'ArrowUp') { e.preventDefault(); box.tempoTurn(1); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); box.tempoTurn(-1); }
  else if (e.key === 'Escape') boxStop();
});

document.addEventListener('keyup', (e) => { if (e.key.toLowerCase() === 'f') sim.tr.fillHold(false); });
window.addEventListener('blur', () => sim.tr.fillHold(false));

function drawBox() {
  requestAnimationFrame(drawBox);
  if (!DB) return;
  const now = performance.now(), tr = sim.tr, list = boxSongs();
  if (sim.browse >= 0 && now - sim.browseAt > 4000) sim.browse = -1;
  const m = player.kind === 'box' ? nowMark() : null;
  const playing = tr.playing && !!m;
  const part = playing ? m.part : tr.startSlot, slot = playing ? m.slot : tr.startSlot;
  const s = simSong(); if (!s) return;
  const blink = Math.floor(now / 125) % 2 === 1;
  const waitAB = playing && tr.abWaiting, waitFill = tr.fill === 1;   // stopped: a lead-in fill
  const frac = playing ? clamp((ctx.currentTime - m.t) / m.dur, 0, 1) : 0;
  const next = tr.nextSong >= 0 ? tr.nextSong : (sim.browse >= 0 && sim.browse !== tr.song ? sim.browse : -1);
  const name = (i) => `${i + 1} ${(DB.songs[list[i]] || {}).name || '?'}`;
  const prev = player.on && player.kind === 'preview' ? (nowMark() || player.bar || {}).pattern : null;
  const txt = prev ? `hearing ${prev.name}` : name(tr.song) + (tr.paused ? `  ‖ paused: space = back in on ${LET[tr.startSlot]}` : '') + (next >= 0 ? `  →  ${name(next)}${tr.nextSong >= 0 ? '' : ' (enter)'}` : '');
  if ($('nowSong').textContent !== txt) $('nowSong').textContent = txt;
  $('nowSong').classList.toggle('waiting', tr.nextSong >= 0 && blink);
  const bpm = `${player.on && player.kind === 'preview' && player.bar ? player.bar.tempo() : simBpm(part)} BPM`; if ($('nowTempo').textContent !== bpm) $('nowTempo').textContent = bpm;
  if (room === 'songs') {
    // the song's rows light like the box: playing = lit, waiting = blinking
    const here = list[tr.song] === songSel;
    const mk = player.on && player.kind === 'preview' ? nowMark() : null;
    const loopPart = mk ? mk.gridPart : -1, lfrac = mk ? clamp((ctx.currentTime - mk.t) / mk.dur, 0, 1) : 0;
    document.querySelectorAll('.part').forEach((el, i) => {
      if (loopPart === i || (wanted === partKey(i) && !mk)) { el.classList.add('live'); el.classList.remove('waiting'); setBar(el, true, lfrac); return; }
      const live = here && playing && part === i;
      const wait = here && (i === 2 ? waitFill : (waitAB && slot !== i));
      el.classList.toggle('live', live); el.classList.toggle('waiting', wait && blink);
      setBar(el, live, frac);
    });
    const pl = $('pickList').querySelector('li.playing'); if (pl) setBar(pl, !!mk, lfrac);
  } else {
    const gp = gridPlaying(), gb = $('gridPlay');
    if (gb.classList.contains('on') !== gp) { gb.classList.toggle('on', gp); gb.innerHTML = gp ? '&#9632;' : '&#9654;'; }
  }
  // the moving line: on the grid that shows the rhythm playing right now
  if (player.on && ctx) {
    let st = null; for (const x of player.stepMarks) if (x.t <= ctx.currentTime) st = x;
    if (st && st !== drawBox.lastStep) {
      drawBox.lastStep = st;
      document.querySelectorAll('.now').forEach((e) => e.classList.remove('now'));
      if (room === 'rhythms' && st.slug === cur.slug) $('grid').querySelectorAll(`[data-step="${st.step}"]`).forEach((e) => e.classList.add('now'));
    }
  }
  document.querySelectorAll('#songList li').forEach((li) => li.classList.toggle('onbox', +li.dataset.i === tr.song));
}
requestAnimationFrame(drawBox);

// ------------------------------------------------------------------ SONGS: saving and undo
let songSaveTimer = null, songPending = new Set();
// every change to a song (and the song order, and deleting a song) can be taken back, many steps (⌘Z or Undo)
const undoStack = [], songLast = {};
let lastPush = { slug: null, at: 0 };
function snapshotSongs() { for (const [k, s] of Object.entries(DB.songs)) songLast[k] = JSON.stringify(s); }
function showUndo() { $('undoSong').disabled = !undoStack.length; }
function pushUndo(e) { undoStack.push(e); if (undoStack.length > 300) undoStack.shift(); showUndo(); }
function recordSong(slug) {        // call after changing DB.songs[slug]; typing bursts (under 1 s) count as one step
  const now = JSON.stringify(DB.songs[slug] ?? null), before = songLast[slug], t = performance.now();
  if (before !== undefined && before !== now && !(lastPush.slug === slug && t - lastPush.at < 1000))
    pushUndo({ slug, json: before, bank: DB.bank.songs.slice() });
  if (before !== now) lastPush = { slug, at: t };
  songLast[slug] = now;
}
async function undo() {
  const e = undoStack.pop(); showUndo();
  if (!e) { msg('nothing to undo'); return; }
  stopAll(); await flushSongs();
  const boxSlug = boxSongs()[sim.tr.song];
  if (e.slug) { const s = JSON.parse(e.json); DB.songs[e.slug] = s; songLast[e.slug] = e.json; await api('PUT', `/api/songs/${e.slug}`, s); songSel = e.slug; }
  if (JSON.stringify(e.bank) !== JSON.stringify(DB.bank.songs)) { DB.bank.songs = e.bank; await saveBank(); }
  sim.tr.song = Math.max(0, boxSongs().indexOf(boxSlug)); simLoadSong();
  lastPush = { slug: null, at: 0 }; watchSlug = null;
  renderSongList(); renderSong(); renderPickFilters(); renderPick(); renderKitChecks();
  msg(e.slug ? `undone: ${DB.songs[e.slug].name} is back as it was` : 'undone: song order');
}
$('undoSong').onclick = undo;
$('revertSong').onclick = async () => {
  const s = DB.songs[songSel]; if (!s) return;
  const r = await fetch(`/api/defaults/songs/${songSel}`);
  if (!r.ok) { msg('no default saved for this song', true); return; }
  stopAll(); DB.songs[songSel] = await r.json(); recordSong(songSel); lastPush = { slug: null, at: 0 };
  saveSongSoon(songSel); if (boxSongs()[sim.tr.song] === songSel) simLoadSong();
  watchSlug = null; renderSongList(); renderSong(); renderPick();
  msg(`${DB.songs[songSel].name} is back to its default (Undo = your version again)`);
};
$('saveDefSong').onclick = async () => {
  const s = DB.songs[songSel]; if (!s) return;
  if (!confirm(`Make this version of "${s.name}" its default? "Back to default" will bring back this version from now on.`)) return;
  await flushSongs();
  try { await api('PUT', `/api/defaults/songs/${songSel}`, s); msg(`${s.name}: this version is now its default`); } catch (e) { msg(e.message, true); }
};
function saveSongSoon(slug) {
  recordSong(slug);
  songPending.add(slug); clearTimeout(songSaveTimer);
  songSaveTimer = setTimeout(flushSongs, 250);
}
async function flushSongs() {
  clearTimeout(songSaveTimer); songSaveTimer = null;
  const slugs = [...songPending]; songPending.clear();
  for (const slug of slugs) {
    if (!DB.songs[slug]) continue;
    try { await api('PUT', `/api/songs/${slug}`, DB.songs[slug]); $('songErrors').textContent = ''; }
    catch (e) { $('songErrors').textContent = e.message; }
  }
  if (slugs.length) renderSongList();
}
// closing the window: send anything not yet written (keepalive lets the request finish after the page is gone)
function saveEverythingNow() {
  const put = (url, body) => fetch(url, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (rhythmSaveTimer && cur.slug) { clearTimeout(rhythmSaveTimer); rhythmSaveTimer = null; put(`/api/patterns/${cur.slug}`, cur.p); }
  for (const slug of songPending) if (DB.songs[slug]) put(`/api/songs/${slug}`, DB.songs[slug]);
  songPending.clear(); clearTimeout(songSaveTimer);
}
window.addEventListener('pagehide', saveEverythingNow);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveEverythingNow(); });
async function saveBank() { try { await api('PUT', '/api/bank', DB.bank); } catch (e) { msg(e.message, true); } }

// ------------------------------------------------------------------ SONGS: the list, the song, its three parts
// likes: hold the song knob 1 s on the box = a heart here too (firmware v0.7). Asked for when the studio opens and when
// its window comes back to the front (after playing the box), at most every 5 s.
let LIKED = new Set(), likesAsked = 0;
async function refreshLikes() {
  if (Date.now() - likesAsked < 5000) return; likesAsked = Date.now();
  try { const r = await fetch('/api/likes'); LIKED = new Set((await r.json()).songs || []); renderSongList(); } catch (e) { }
}
window.addEventListener('focus', refreshLikes);
setTimeout(refreshLikes, 500);
function renderSongList() {
  const list = boxSongs();
  $('songList').innerHTML = list.map((slug, i) => {
    const s = DB.songs[slug];
    return `<li draggable="true" data-i="${i}" data-slug="${slug}" class="${slug === songSel ? 'selected' : ''}"><span class="num">${i + 1}</span><span class="name">${esc(s.name)}${LIKED.has(slug) ? ' <span class="liked" title="liked on the box">♥</span>' : ''}</span><span class="meta">${s.tempo}</span></li>`;
  }).join('');
  $('songList').querySelectorAll('li').forEach((li) => {
    li.onclick = () => pickSong(li.dataset.slug);
    li.ondragstart = (e) => { e.dataTransfer.setData('text/plain', li.dataset.i); li.classList.add('dragging'); };
    li.ondragend = () => li.classList.remove('dragging');
    li.ondragover = (e) => { e.preventDefault(); li.classList.add('over'); };
    li.ondragleave = () => li.classList.remove('over');
    li.ondrop = (e) => {
      e.preventDefault(); li.classList.remove('over');
      const from = +e.dataTransfer.getData('text/plain'), to = +li.dataset.i; if (from === to) return;
      const boxSlug = boxSongs()[sim.tr.song]; pushUndo({ slug: null, bank: DB.bank.songs.slice() });
      const b = DB.bank.songs.filter((s) => DB.songs[s]); const [x] = b.splice(from, 1); b.splice(to, 0, x);
      DB.bank.songs = b; sim.tr.song = Math.max(0, b.indexOf(boxSlug)); saveBank(); renderSongList(); renderSong();
    };
  });
  const off = Object.keys(DB.songs).filter((s) => !DB.bank.songs.includes(s)).sort();
  $('offBox').innerHTML = off.length ? `<div class="paneTitle small">NOT ON THE BOX</div><ul class="list short">${off.map((s) => `<li data-slug="${s}"><span class="name">${esc(DB.songs[s].name)}</span><button class="small add" data-slug="${s}">+ box</button></li>`).join('')}</ul>` : '';
  $('offBox').querySelectorAll('li').forEach((li) => li.onclick = () => { songSel = li.dataset.slug; watchSlug = null; renderSongList(); renderSong(); renderPick(); });
  $('offBox').querySelectorAll('.add').forEach((b) => b.onclick = (e) => { e.stopPropagation(); DB.bank.songs = boxSongs().concat(b.dataset.slug); saveBank(); renderSongList(); renderSong(); });
}
function pickSong(slug) {          // clicking a song: it comes in on A (A is the main part), like the box
  const looping = !!(wanted && wanted.startsWith('part:'));
  const songOn = sim.tr.playing && player.kind === 'box';
  const changed = slug !== songSel;
  songSel = slug; watchSlug = null;
  if (changed && target !== 0) { target = 0; renderPickFilters(); }
  const i = boxSongs().indexOf(slug);
  if (looping) {
    stopAll(); if (i >= 0) { sim.tr.selectSong(i); if (sim.tr.songChanged) simLoadSong(); }
    renderSongList(); renderSong(); renderPick(); hearPart(changed ? 0 : target); return;
  }
  renderSongList(); renderSong(); renderPick();
  if (i < 0) return;
  if (songOn) { if (!changed) return; stopAll(); sim.tr.selectSong(i); if (sim.tr.songChanged) simLoadSong(); boxPlay(); return; }
  sim.tr.selectSong(i); if (sim.tr.songChanged) simLoadSong();
}
function followBoxSong() {          // the song list and the song follow the box's song
  const slug = boxSongs()[sim.tr.song];
  if (slug && slug !== songSel) { songSel = slug; watchSlug = null; renderSongList(); renderSong(); renderPick(); }
}
function kitOptions(selected) {
  const on = boxKits();
  let h = on.map((k) => `<option value="${k}">${esc(DB.kits[k].name)}</option>`).join('');
  if (selected && !on.includes(selected)) h += `<option value="${selected}">${esc(DB.kits[selected]?.name || selected)} (not on the box)</option>`;
  return h;
}
let target = 0;                  // the selected part: 0 A, 1 B, 2 Fill. The pick list offers rhythms (or fills) for it.
const partKey = (pi) => `part:${songSel}:${pi}`;
function hearPart(pi) {      // looks the song up on every step (saves reload DB.songs), so kit, tempo or rhythm changes are heard at once
  const slug = songSel, k = PARTS[pi], S = () => DB.songs[slug] || {};
  audition(partKey(pi), { slug: () => S()[k]?.pattern, kit: () => songKit(S()), tempo: () => S()[k]?.tempo || S().tempo || 100, swing: () => S().swing || 0, part: pi });
}
// A part row plays at once: click = that part, looping; the same row again = stop; another row = switch now; double-click = open it in RHYTHMS.
// (The box waits for the bar line; keys B and F, with space to start the song, do it the box's way here.)
function selectPart(pi) {
  const changed = pi !== target; target = pi; watchSlug = null;
  if (changed) renderPickFilters();
  renderSong(); renderPick();
}
function renderSong() {
  const s = DB.songs[songSel]; if (!s) { $('parts').innerHTML = ''; return; }
  const i = boxSongs().indexOf(songSel);
  $('songNum').textContent = i >= 0 ? i + 1 : '–';
  if (document.activeElement !== $('sName')) $('sName').value = s.name || '';
  if (document.activeElement !== $('sTempo')) $('sTempo').value = s.tempo || 100;
  $('sSwing').value = s.swing || 0;
  $('sKit').innerHTML = kitOptions(songKit(s)); $('sKit').value = songKit(s);
  $('parts').innerHTML = PARTS.map((k, pi) => {
    const pt = s[k] || {}, p = DB.patterns[pt.pattern];
    return `<div class="part ${pi === target ? 'target' : ''}" data-pi="${pi}" title="click: play it · again: stop · double-click: open it in RHYTHMS · drag onto another row: swap them">
      <div class="pl">${LET[pi]}</div>
      <div class="pinfo"><div class="pname">${esc(p ? p.name : '(pick one below)')} ${barSpan(p)}</div><div class="pmeta">${p ? `${meterLabel(p)} · ${esc(styleOf(p))}` : ''}${pt.tempo ? ` · own tempo ${pt.tempo}` : ''}</div></div>
      <canvas class="mini" width="280" height="64"></canvas>
    </div>`;
  }).join('');
  $('parts').querySelectorAll('.part').forEach((el) => {
    const pi = +el.dataset.pi, k = PARTS[pi];
    const p = live(s[k].pattern); if (p) drawMini(el.querySelector('.mini'), p);
    el.onclick = (e) => { if (e.target.closest('select,input,button')) return; selectPart(pi); hearPart(pi); };
    el.ondblclick = (e) => { if (e.target.closest('select,input,button')) return; stopAll(); goEdit(pi); };   // double-click = open the rhythm in RHYTHMS
    // drop a rhythm from the pick list here = it replaces this part; drop another row here = they swap
    el.draggable = true;
    el.ondragstart = (e) => { if (e.target.closest('select,input,button')) return e.preventDefault(); e.dataTransfer.setData('application/x-part', String(pi)); e.dataTransfer.effectAllowed = 'move'; document.body.classList.add('dragging-rhythm'); };
    el.ondragend = () => document.body.classList.remove('dragging-rhythm');
    el.ondragover = (e) => { const t = e.dataTransfer.types; if (t.includes('application/x-rhythm') || t.includes('application/x-part')) { e.preventDefault(); el.classList.add('drop'); } };
    el.ondragleave = () => el.classList.remove('drop');
    el.ondrop = (e) => {
      el.classList.remove('drop'); document.body.classList.remove('dragging-rhythm');
      const from = e.dataTransfer.getData('application/x-part');
      if (from !== '') { e.preventDefault(); swapParts(+from, pi); return; }
      const slug = e.dataTransfer.getData('application/x-rhythm');
      if (!slug) return; e.preventDefault();
      if (target !== pi) { target = pi; renderPickFilters(); }
      usePattern(pi, slug); stopAll(); hearPart(pi);
    };
  });
}
function swapParts(a, b) {          // drag a part onto another: they change places
  const s = DB.songs[songSel]; if (!s || a === b) return;
  [s[PARTS[a]], s[PARTS[b]]] = [s[PARTS[b]], s[PARTS[a]]];
  watchSlug = null; saveSongSoon(songSel); renderSong(); renderPick();
  msg(`${LET[a]} and ${LET[b]} swapped`);
}
function usePattern(pi, slug) {       // the part takes the rhythm; it plays in the song's drum machine, at the song's tempo
  const s = DB.songs[songSel], p = DB.patterns[slug]; if (!s || !p) return;
  s[PARTS[pi]] = { pattern: slug };
  watchSlug = null; saveSongSoon(songSel); renderSong(); renderPick(); msg(`${LET[pi]} = ${p.name}`);
}
function drawMini(cv, p) {
  const g = cv.getContext('2d'), lanes = DB.lanes.filter((l) => p.lanes[l]), n = steps(p);
  g.clearRect(0, 0, cv.width, cv.height);
  const rh = Math.min(8, cv.height / Math.max(1, lanes.length)), cw = cv.width / n;
  lanes.forEach((l, r) => {
    for (let i = 0; i < n; i++) {
      const c = p.lanes[l][i];
      g.fillStyle = c === '.' ? (Math.floor(i / p.steps_per_beat) % 2 ? '#2a2e36' : '#23262d') : c === 'X' ? '#ffb000' : c === 'o' ? '#8a4a10' : c === 'f' ? '#ff3b6b' : '#ff6a00';
      g.fillRect(i * cw + 0.5, r * rh + 0.5, cw - 1, rh - 1);
    }
  });
}
$('sName').addEventListener('input', () => { const s = DB.songs[songSel]; s.name = $('sName').value; saveSongSoon(songSel); });
$('sTempo').addEventListener('change', () => { const s = DB.songs[songSel]; s.tempo = clamp(parseInt($('sTempo').value, 10) || 100, 30, 300); saveSongSoon(songSel); renderSong(); });
$('sSwing').addEventListener('change', () => { DB.songs[songSel].swing = +$('sSwing').value; saveSongSoon(songSel); });
$('sKit').addEventListener('change', () => {          // the song's one drum machine
  const s = DB.songs[songSel]; s.kit = $('sKit').value; saveSongSoon(songSel); preloadKit(s.kit);
  if (boxSongs()[sim.tr.song] === songSel) sim.kit = s.kit;
  renderKitChecks();
});
$('newSong').onclick = async () => {
  const base = DB.songs[songSel] || DB.songs[boxSongs()[0]];
  let n = 1, slug; do { slug = `new-song-${n++}`; } while (DB.songs[slug]);
  const s = clone(base); s.name = 'New song'; s.note = '';
  try {
    await api('PUT', `/api/songs/${slug}`, s); DB.songs[slug] = s;
    DB.bank.songs = boxSongs().concat(slug); await saveBank();
    songSel = slug; watchSlug = null; renderSongList(); renderSong(); renderPick(); $('sName').focus(); $('sName').select();
  } catch (e) { msg(e.message, true); }
};
$('dupSong').onclick = async () => {
  const s = DB.songs[songSel]; if (!s) return;
  await flushSongs(); await flushRhythm();
  let n = 2, name; do { name = `${s.name} ${n++}`; } while (Object.values(DB.songs).some((x) => x.name === name));
  let slug = slugify(name); while (DB.songs[slug]) slug += '-x';
  const c = clone(s); c.name = name; c.note = `copy of ${s.name}, ${new Date().toISOString().slice(0, 10)}`;
  try {
    await api('PUT', `/api/songs/${slug}`, c); DB.songs[slug] = c;
    const list = DB.bank.songs.filter((x) => DB.songs[x] && x !== slug), at = list.indexOf(songSel);
    list.splice(at < 0 ? list.length : at + 1, 0, slug); DB.bank.songs = list; await saveBank();
    stopAll(); pickSong(slug); msg(`${name}: a copy to play with; ${s.name} stays as it was`);
  } catch (e) { msg(e.message, true); }
};
$('delSong').onclick = async () => {
  const s = DB.songs[songSel]; if (!s) return;
  if (!confirm(`Delete the song "${s.name}"? Its rhythms stay in the collection, and Undo brings the song back.`)) return;
  try {
    const boxSlug = boxSongs()[sim.tr.song];
    pushUndo({ slug: songSel, json: JSON.stringify(s), bank: DB.bank.songs.slice() });
    await api('DELETE', `/api/songs/${songSel}`); delete songLast[songSel];
    delete DB.songs[songSel]; DB.bank.songs = DB.bank.songs.filter((x) => x !== songSel); await saveBank();
    sim.tr.song = Math.max(0, boxSongs().indexOf(boxSlug)); sim.tr.songChanged = true; simLoadSong();
    songSel = boxSongs()[sim.tr.song]; watchSlug = null; renderSongList(); renderSong(); renderPick();
  } catch (e) { msg(e.message, true); }
};

// ------------------------------------------------------------------ SONGS: what plays, shown like the box's screen
// A small bar right after the name of whatever plays (a part, or a rhythm tried from the pick list), same size everywhere:
// it fills across the bar, a tick per beat (Aaron 2026-12-02: "just a small bar next to the name").
let watchSlug = null;
const barSpan = (p) => { const n = p ? p.beats_per_bar : 4; return '<span class="barBar"><i></i>' + Array.from({ length: n - 1 }, (_, b) => `<b style="left:${((b + 1) / n) * 100}%"></b>`).join('') + '</span>'; };
function setBar(el, on, frac) {
  const b = el.querySelector('.barBar'); if (!b) return;
  b.classList.toggle('show', on); b.firstChild.style.width = on ? (frac * 100) + '%' : '0';
}

// ------------------------------------------------------------------ SONGS: picking rhythms from the collection
const roleOf = (p) => p.role || 'pattern';
const pickRole = () => (target === 2 ? 'fill' : 'pattern');
function fillFilters(styleId, meterId, pats) {
  const keep = (id, opts, all) => { const sel = $(id), v = sel.value; sel.innerHTML = `<option value="">${all}</option>` + opts.map((o) => `<option>${esc(o)}</option>`).join(''); sel.value = opts.includes(v) ? v : ''; };
  keep(styleId, [...new Set(pats.map(styleOf))].sort(), 'any style');
  keep(meterId, [...new Set(pats.map(meterLabel))].sort(), 'any meter');
}
function listItems(role, q, style, meter) {
  q = q.toLowerCase();
  return Object.entries(DB.patterns).filter(([slug, p]) => {
    if (role && roleOf(p) !== role) return false;
    if (style && styleOf(p) !== style) return false;
    if (meter && meterLabel(p) !== meter) return false;
    const hay = [slug, p.name, p.source, (p.tags || []).join(' '), p.note].join(' ').toLowerCase();
    return !q || hay.includes(q);
  }).sort((a, b) => a[1].name.localeCompare(b[1].name, undefined, { numeric: true }));
}
function renderPickFilters() { fillFilters('pStyle', 'pMeter', Object.values(DB.patterns).filter((p) => roleOf(p) === pickRole())); }
function renderPick() {
  if (!DB) return;
  const s = DB.songs[songSel], role = pickRole();
  $('pickTitle').textContent = role === 'fill' ? 'FILLS' : 'RHYTHMS';
  $('pickHint').textContent = `click = hear it in this song · double-click = put it in ${LET[target]} · or drag it onto A, B or F`;
  const items = listItems(role, $('pSearch').value, $('pStyle').value, $('pMeter').value);
  $('pCount').textContent = `${items.length}`;
  const inSong = (slug) => (s ? PARTS.map((k, i) => (s[k].pattern === slug ? LET[i] : '')).join('') : '');
  $('pickList').innerHTML = items.map(([slug, p]) => {
    const used = usedIn(slug).length, here = inSong(slug), on = hearing('pick:' + slug);
    return `<li draggable="true" data-slug="${slug}" class="${on ? 'playing' : ''}">
      <span class="name">${on ? '&#9654; ' : ''}${esc(p.name)} ${on ? barSpan(p) : ''}</span>${here ? `<span class="here">${here}</span>` : ''}
      <span class="meta">${esc(styleOf(p))} · ${meterLabel(p)}${used ? ` · in ${used} song${used > 1 ? 's' : ''}` : ''}</span></li>`;
  }).join('');
  $('pickList').querySelectorAll('li').forEach((li) => {
    const slug = li.dataset.slug, S = () => DB.songs[songSel] || {};
    // heard as it would be in this song: the song's drum machine, tempo and swing (Aaron 2026-12-02)
    const hear = () => audition('pick:' + slug, { slug: () => slug, kit: () => songKit(S()), tempo: () => S().tempo || 100, swing: () => S().swing || 0, part: -1 });
    li.ondragstart = (e) => { e.dataTransfer.setData('application/x-rhythm', slug); e.dataTransfer.effectAllowed = 'copy'; document.body.classList.add('dragging-rhythm'); };
    li.ondragend = () => document.body.classList.remove('dragging-rhythm');
    clicks(li, hear, () => { usePattern(target, slug); if (!hearing(partKey(target))) hearPart(target); else renderPick(); });
  });
}
['pSearch', 'pStyle', 'pMeter'].forEach((id) => $(id).addEventListener('input', renderPick));

// ------------------------------------------------------------------ RHYTHMS: the collection
let backTo = null;                // {song, part}: came here from a song's "edit rhythm"; the back link returns there
const usedIn = (slug) => Object.entries(DB.songs).filter(([, s]) => PARTS.some((k) => s[k] && s[k].pattern === slug))
  .map(([k, s]) => ({ song: k, name: s.name, parts: PARTS.map((q, i) => (s[q].pattern === slug ? i : -1)).filter((i) => i >= 0) }));
function renderRhythmFilters() { const kind = $('rKind').value; fillFilters('rStyle', 'rMeter', Object.values(DB.patterns).filter((p) => !kind || roleOf(p) === kind)); }
function renderRhythmList() {
  if (!DB) return;
  const items = listItems($('rKind').value, $('rSearch').value, $('rStyle').value, $('rMeter').value);
  $('rCount').textContent = `${items.length}`;
  $('rhythmList').innerHTML = items.map(([slug, p]) => {
    const used = usedIn(slug).length, on = hearing('rhy:' + slug);
    return `<li data-slug="${slug}" class="${slug === cur.slug ? 'selected' : ''} ${on ? 'playing' : ''}">
      <span class="name">${on ? '&#9654; ' : ''}${esc(p.name)}</span>
      <span class="meta">${esc(styleOf(p))} · ${meterLabel(p)}${used ? ` · in ${used} song${used > 1 ? 's' : ''}` : ''}</span></li>`;
  }).join('');
  $('rhythmList').querySelectorAll('li').forEach((li) => { li.onclick = () => { openRhythm(li.dataset.slug); hearRhythm(li.dataset.slug); }; });
}
function revealRhythm(slug) {      // scroll the list (not the page) so the open rhythm shows
  const ul = $('rhythmList'), li = ul.querySelector(`li[data-slug="${CSS.escape(slug || '')}"]`); if (!li) return;
  if (li.offsetTop < ul.scrollTop || li.offsetTop > ul.scrollTop + ul.clientHeight - 30) ul.scrollTop = Math.max(0, li.offsetTop - ul.clientHeight / 3);
}
$('rKind').addEventListener('input', () => { renderRhythmFilters(); renderRhythmList(); });
['rSearch', 'rStyle', 'rMeter'].forEach((id) => $(id).addEventListener('input', renderRhythmList));
function goEdit(pi) {              // a song's "edit rhythm": open that part's rhythm in RHYTHMS, with a way back
  const s = DB.songs[songSel], slug = s?.[PARTS[pi]]?.pattern; if (!slug || !DB.patterns[slug]) return;
  backTo = { song: songSel, part: pi };
  $('rKind').value = roleOf(DB.patterns[slug]); $('rSearch').value = ''; $('rStyle').value = ''; $('rMeter').value = '';
  openRhythm(slug); setRoom('rhythms');
}
$('backLink').onclick = (e) => {
  e.preventDefault(); if (!backTo) return;
  songSel = backTo.song; target = backTo.part; renderPickFilters(); setRoom('songs');
};
// hearing a rhythm here: on its own, in its own drum machine and tempo; the editor's version plays, so edits are heard at once
function hearRhythm(slug) {
  const own = () => live(slug) || {};
  audition('rhy:' + slug, { slug: () => slug, kit: () => own().kit || boxKits()[0], tempo: () => own().tempo || 100, swing: () => own().swing || 0, part: -1 });
}
function gridPlaying() {
  if (!cur.slug) return false;
  if (wanted === 'rhy:' + cur.slug) return true;
  const m = player.on ? nowMark() : null; return !!(m && m.slug === cur.slug);
}
function toggleRhythm() { if (!cur.slug) return; if (gridPlaying()) stopAll(); else hearRhythm(cur.slug); }
$('gridPlay').onclick = toggleRhythm;

// ------------------------------------------------------------------ RHYTHMS: the editor
let rhythmSaveTimer = null;
function openRhythm(slug) {
  if (!slug || !DB.patterns[slug]) return;
  if (slug !== cur.slug) {
    flushRhythm(); unlockedSlug = null;          // another rhythm: locked again
    cur = { slug, p: clone(DB.patterns[slug]) }; sel = null;
    $('cellStatus').innerHTML = ''; $('patErrors').textContent = ''; $('dirty').textContent = '';
  }
  if (room === 'rhythms') { renderEditor(); renderRhythmList(); revealRhythm(slug); }
}
function renderEditor() {
  const p = cur.p; if (!p) return;
  const nm = $('pName');      // keep what is being typed, but only while it is still the same rhythm
  if (document.activeElement !== nm || nm.dataset.slug !== cur.slug) { nm.value = p.name || ''; nm.dataset.slug = cur.slug; }
  if (document.activeElement !== $('pTempo')) $('pTempo').value = p.tempo || 100;
  $('pBeats').value = p.beats_per_bar; $('pSteps').value = p.steps_per_beat;
  const k = p.kit || boxKits()[0]; $('gridKit').innerHTML = kitOptions(k); $('gridKit').value = k;
  edTitle(); renderGrid();
  $('backBar').classList.toggle('hidden', !backTo || !DB.songs[backTo.song]);
  if (backTo && DB.songs[backTo.song]) $('backLink').textContent = `← back to ${DB.songs[backTo.song].name}`;
}
function edTitle() {
  // where it comes from: "260 Patterns p.59" (as printed; opens the book there), "modified from …", "my copy of …", or "custom"
  const r = bookRef(cur.p), bl = $('bookLink');
  bl.classList.toggle('custom', !r);
  if (r) {
    bl.href = `/book/${encodeURIComponent(r.book.file)}#page=${r.page + (r.book.pdf_offset || 0)}`;
    const where = `${r.book.short || r.title} p.${r.page}`;
    bl.textContent = r.kind === 'book' ? where : r.kind === 'copy' ? `my copy of ${where}` : `modified from ${where}`;
    bl.title = `open ${r.title} at this page`;
  } else {
    // no book PDF: a web source links to the site ("drum-patterns.com/beat-it by henry"); rhythms Claude wrote say so
    const src = cur.p?.source || '', web = /(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?)/i.exec(src);
    if (web && !/^Claude/.test(src)) {
      bl.classList.remove('custom'); bl.href = 'https://' + web[1];
      bl.textContent = web[1].split('/')[0] + (/ by (\S+)/.exec(src) ? ` · by ${/ by (\S+)/.exec(src)[1]}` : '');
      bl.title = `open ${web[1]} in the browser`;
    } else { bl.removeAttribute('href'); bl.textContent = /^Claude/.test(src) ? 'made by Claude' : 'custom'; bl.title = src; }
  }
  const used = usedIn(cur.slug);
  $('usedIn').innerHTML = used.length ? 'in ' + used.map((u) => `<a href="#" data-song="${u.song}" data-part="${u.parts[0]}">${esc(u.name)} (${u.parts.map((i) => LET[i]).join(', ')})</a>`).join(', ') : '<span class="small">in no song yet</span>';
  $('usedIn').querySelectorAll('a').forEach((a) => a.onclick = (e) => { e.preventDefault(); songSel = a.dataset.song; target = +a.dataset.part; renderPickFilters(); setRoom('songs'); });
  const book = r && r.kind !== 'copy';
  $('revertPattern').textContent = book ? 'Back to default (book)' : 'Back to default';
  $('saveDefPattern').classList.toggle('hidden', !!book);       // a book rhythm's default is the book
  $('delPattern').classList.toggle('hidden', used.length > 0);
  showLock();
}
function setDirty(d) { if (d) { markModified(); saveRhythmSoon(); } }
function markModified() {        // the first change to the beat of a book rhythm: its source says it is no longer as printed
  const r = bookRef(cur.p);
  if (r && r.kind === 'book') { cur.p.source = `modified from ${r.title} p.${r.page}`; edTitle(); }
}
function saveRhythmSoon() {
  if (!cur.slug) return;
  $('dirty').textContent = 'saving…';
  clearTimeout(rhythmSaveTimer); rhythmSaveTimer = setTimeout(flushRhythm, 300);
}
async function flushRhythm() {
  if (!rhythmSaveTimer) return;
  clearTimeout(rhythmSaveTimer); rhythmSaveTimer = null;
  const slug = cur.slug, p = clone(cur.p);
  try { await api('PUT', `/api/patterns/${slug}`, p); DB.patterns[slug] = p; $('dirty').textContent = ''; $('patErrors').textContent = ''; }
  catch (e) { $('patErrors').textContent = e.message; $('dirty').textContent = 'not saved'; }
}
const editKit = () => cur.p?.kit || boxKits()[0];
function changeMeter() {
  if (!guard()) { renderEditor(); return; }
  const beats = clamp(+$('pBeats').value || 4, 1, 16), spb = +$('pSteps').value;
  const p = cur.p, n = beats * spb;
  const refit = (s) => (s || '').slice(0, n).padEnd(n, '.');
  p.beats_per_bar = beats; p.steps_per_beat = spb;
  for (const l in p.lanes) p.lanes[l] = refit(p.lanes[l]);
  sel = null; setDirty(true); renderGrid();
}
$('pName').addEventListener('input', () => { if (!guard()) return; cur.p.name = $('pName').value.trim() || cur.p.name; saveRhythmSoon(); });
$('pName').addEventListener('change', () => { flushRhythm().then(() => { renderRhythmList(); edTitle(); }); });
$('pTempo').addEventListener('change', () => { if (!guard()) { renderEditor(); return; } cur.p.tempo = clamp(parseInt($('pTempo').value, 10) || 100, 30, 300); $('pTempo').value = cur.p.tempo; saveRhythmSoon(); });
$('pBeats').addEventListener('change', changeMeter); $('pSteps').addEventListener('change', changeMeter);
$('gridKit').addEventListener('change', () => {     // the drum machine it plays in on its own; not a change to the beat
  if (!guard()) { renderEditor(); return; }
  cur.p.kit = $('gridKit').value; preloadKit(cur.p.kit); saveRhythmSoon();
});

// the grid: the editor's (all 12 drums, click = hit on/off, level sliders) or the read-only one in SONGS
function renderGridInto(g, p, editable) {
  if (!p) { g.innerHTML = ''; return; }
  const n = steps(p), spb = p.steps_per_beat;
  g.style.gridTemplateColumns = `${editable ? 104 : 34}px repeat(${n}, ${editable ? 26 : 20}px)`;
  let h = '<div class="lab"></div>';
  for (let i = 0; i < n; i++) h += `<div class="num" data-step="${i}">${i % spb === 0 ? (i / spb + 1) : ''}</div>`;
  for (const l of DB.lanes) {      // all 12 always: the grid keeps its height, so nothing below it jumps
    const str = p.lanes[l] || '', lv = (p.levels || {})[l] ?? 100;
    const slider = editable && l in p.lanes ? `<input type="range" class="lvlSlider" min="0" max="100" value="${lv}" data-lane="${l}" title="${l} level ${lv}%">` : '';
    h += `<div class="lab ${l in p.lanes ? 'used' : ''}" title="${esc(DB.laneNames[l] || l)}">${slider}<span>${l}</span></div>`;
    for (let i = 0; i < n; i++) {
      const c = str[i] || '.', isSel = editable && sel && sel.lane === l && sel.i === i;
      h += `<div class="cell ${Math.floor(i / spb) % 2 ? 'beat' : ''} ${i % spb === 0 ? 'barline' : ''} ${c !== '.' ? c : ''} ${isSel ? 'selected' : ''}" data-lane="${l}" data-step="${i}">${editable && c !== '.' ? c : ''}</div>`;
    }
  }
  g.innerHTML = h;
  if (!editable) return;
  g.querySelectorAll('.cell').forEach((cell) => {
    cell.onclick = () => toggleCell(cell.dataset.lane, +cell.dataset.step, false);
    cell.oncontextmenu = (e) => { e.preventDefault(); toggleCell(cell.dataset.lane, +cell.dataset.step, true); };
  });
  g.querySelectorAll('.lvlSlider').forEach((sl) => {
    sl.oninput = () => { if (!guard()) { sl.value = (p.levels || {})[sl.dataset.lane] ?? 100; return; } const l = sl.dataset.lane, v = +sl.value; p.levels = p.levels || {}; if (v === 100) delete p.levels[l]; else p.levels[l] = v; if (!Object.keys(p.levels).length) delete p.levels; sl.title = `${l} level ${v}%`; setDirty(true); };
    sl.onchange = () => { const st = p.lanes[sl.dataset.lane] || ''; const c = [...st].find((ch) => ch !== '.'); if (c) hitNow(editKit(), sl.dataset.lane, VEL[c], +sl.value); };
  });
  showLock();
}
function renderGrid() { renderGridInto($('grid'), cur.p, true); }

// ---- the lock (Aaron 2026-12-02): every rhythm opens LOCKED; the lock button opens the one in the editor for changes.
// It locks again as soon as another rhythm is opened. A new rhythm and "Make my own copy" open unlocked.
let unlockedSlug = null;
const locked = () => !cur.slug || cur.slug !== unlockedSlug;
function guard() {             // false (and a nudge) when the rhythm in the editor is locked
  if (!locked()) return true;
  const b = $('lockBtn'); b.classList.remove('nudge'); void b.offsetWidth; b.classList.add('nudge');
  msg('locked: click the lock to change this rhythm');
  return false;
}
function showLock() {
  const l = locked();
  $('lockBtn').innerHTML = l ? '&#128274; locked' : '&#128275; unlocked';
  $('lockBtn').classList.toggle('open', !l); $('editorPane').classList.toggle('locked', l);
  ['pName', 'pTempo', 'pBeats', 'pSteps', 'gridKit', 'revertPattern', 'saveDefPattern', 'delPattern'].forEach((id) => { $(id).disabled = l; });
  document.querySelectorAll('#grid .lvlSlider').forEach((s) => { s.disabled = l; });
  const used = cur.slug ? usedIn(cur.slug) : [];
  $('sharedWarn').classList.toggle('hidden', l || !used.length);
  if (!l && used.length) $('sharedWarn').textContent = used.length > 1 ? `Changes are heard in every song that uses it: ${used.map((u) => u.name).join(', ')}. For a version just for one song: Make my own copy.` : `Changes are heard in ${used[0].name}.`;
}
$('lockBtn').onclick = () => { if (!cur.slug) return; unlockedSlug = locked() ? cur.slug : null; showLock(); };
let sel = null;   // the cell last clicked: {lane, i}; the line under the grid sets its level
function setCell(lane, i, c) {
  if (!guard()) return;
  const p = cur.p, n = steps(p);
  const s = (p.lanes[lane] || '.'.repeat(n)).split(''); s[i] = c; p.lanes[lane] = s.join('');
  if (!/[^.]/.test(p.lanes[lane])) delete p.lanes[lane];
  if (c !== '.') hitNow(editKit(), lane, VEL[c], (p.levels || {})[lane] ?? 100, partGain(p, editKit(), p.tempo || 100));
  sel = { lane, i }; setDirty(true); renderGrid(); describeCell(lane, i);
}
function toggleCell(lane, i, clear) {
  const c = (cur.p.lanes[lane] || '')[i] || '.';
  setCell(lane, i, clear || c !== '.' ? '.' : 'x');
}
const KIND_WORDS = { '.': ['rest', 'nothing plays here'], x: ['normal', 'a normal hit'], X: ['loud', 'plays at full volume'], o: ['soft', 'plays quieter'], f: ['flam', 'a quick grace note just before the hit'] };
function describeCell(lane, i) {
  const p = cur.p, el = $('cellStatus');
  const beat = Math.floor(i / p.steps_per_beat) + 1, sub = (i % p.steps_per_beat) + 1;
  const where = `<b>${lane}</b> ${DB.laneNames[lane] ? '(' + DB.laneNames[lane] + ')' : ''} beat ${beat}.${sub}`;
  const c = (p.lanes[lane] || '')[i] || '.';
  if (c === '.') { el.innerHTML = `${where} &rarr; <span class="kind rest">rest</span>`; return; }
  const btns = ['o', 'x', 'X', 'f'].map((k) => `<button class="lvl ${k} ${k === c ? 'cur' : ''}" data-k="${k}" title="${KIND_WORDS[k][1]}">${KIND_WORDS[k][0]}</button>`).join('');
  el.innerHTML = `${where} &rarr; ${btns}`;
  el.querySelectorAll('.lvl').forEach((b) => b.onclick = () => setCell(lane, i, b.dataset.k));
}

// ---- books (book/books.json): a rhythm's source names its book and printed page, e.g. "260 Drum Machine Patterns p.59"
let BOOKS = {};
fetch('/book/books.json').then((r) => r.json()).then((j) => { BOOKS = j; if (cur.p && room === 'rhythms') edTitle(); }).catch(() => {});
const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function bookRef(p) {            // {title, book, page, kind: 'book' (as printed) | 'modified' | 'copy' (Aaron's copy)} or null
  const src = (p && p.source) || '';
  for (const [title, book] of Object.entries(BOOKS)) {
    if (title.startsWith('_')) continue;
    const m = new RegExp(reEsc(title) + ' p\\.(\\d+)').exec(src);
    if (m) return { title, book, page: +m[1], kind: src.startsWith(title) ? 'book' : /^Aaron, from/.test(src) ? 'copy' : 'modified' };
  }
  return null;
}

// ---- the buttons under the grid
function uniqueName(base) { let name = base, n = 2; while (Object.values(DB.patterns).some((x) => x.name === name) || DB.patterns[slugify(name)]) name = `${base} ${n++}`; return name; }
async function addRhythm(p, note) {   // a new rhythm file in the collection, opened unlocked
  const slug = slugify(p.name);
  await api('PUT', `/api/patterns/${slug}`, p); DB.patterns[slug] = clone(p);
  if (roleOf(p) !== $('rKind').value && $('rKind').value) $('rKind').value = roleOf(p);
  $('rSearch').value = ''; $('rStyle').value = ''; $('rMeter').value = '';
  stopAll(); openRhythm(slug); unlockedSlug = slug; renderRhythmFilters(); renderRhythmList(); renderEditor(); revealRhythm(slug);
  if (note) msg(note);
  return slug;
}
$('newPattern').onclick = async () => {
  const role = $('rKind').value === 'fill' ? 'fill' : 'pattern', base = cur.p;
  try {
    await addRhythm({ name: uniqueName(role === 'fill' ? 'New fill' : 'New rhythm'), role, source: 'Aaron', beats_per_bar: 4, steps_per_beat: 4,
      tempo: base?.tempo || 100, swing: 0, kit: base?.kit || boxKits()[0], lanes: { BD: 'x...............' } }, 'a new rhythm, unlocked: name it, click the grid; then pick it in a song');
    $('pName').focus(); $('pName').select();
  } catch (e) { $('patErrors').textContent = e.message; }
};
$('copyPattern').onclick = async () => {     // a version that is yours to change; the original stays as it is
  if (!cur.p) return;
  await flushRhythm();
  const p0 = cur.p, from = cur.slug, r0 = bookRef(p0), p = clone(p0);
  p.name = uniqueName(p0.name);   // the next free number, e.g. "Rock 3 2" (Aaron 2026-12-03: no "(mine)") p.source = `Aaron, from ${p0.name}` + (r0 ? ` (${r0.title} p.${r0.page})` : ''); delete p.note;
  try {
    const slug = await addRhythm(p);
    // came here from a song's part that uses the original: the copy takes its place there (that is why you copied it)
    const s = backTo && DB.songs[backTo.song], k = backTo && PARTS[backTo.part];
    if (s && s[k]?.pattern === from) { s[k].pattern = slug; saveSongSoon(backTo.song); edTitle(); renderRhythmList(); msg(`${p.name}: yours to change, and now ${LET[backTo.part]} of ${s.name}. ${p0.name} stays as it was.`); }
    else msg(`${p.name}: yours to change. ${p0.name} stays as it was.`);
  } catch (e) { $('patErrors').textContent = e.message; }
};
$('revertPattern').onclick = async () => {
  if (!cur.slug || !guard()) return;
  const r0 = bookRef(cur.p), r = await fetch(`/api/defaults/patterns/${cur.slug}`);
  if (!r.ok) { $('patErrors').textContent = 'no default saved for this rhythm'; return; }
  if (!confirm(r0 && r0.kind !== 'copy' ? `Put ${cur.p.name} back to its default, exactly as printed in the book?` : `Put ${cur.p.name} back to its default?`)) return;
  clearTimeout(rhythmSaveTimer); rhythmSaveTimer = null;
  cur.p = await r.json();
  await api('PUT', `/api/patterns/${cur.slug}`, cur.p);
  DB.patterns[cur.slug] = clone(cur.p); renderEditor(); renderRhythmList();
  msg(`${cur.p.name} is back to its default`);
};
$('saveDefPattern').onclick = async () => {
  if (!cur.slug || !guard()) return;
  if (!confirm(`Make this version of ${cur.p.name} its default? "Back to default" will bring back this version from now on.`)) return;
  await flushRhythm();
  try { await api('PUT', `/api/defaults/patterns/${cur.slug}`, cur.p); msg(`${cur.p.name}: this version is now its default`); } catch (e) { msg(e.message, true); }
};
$('delPattern').onclick = async () => {
  if (!cur.slug || usedIn(cur.slug).length || !guard()) return;
  if (!confirm(`Delete the rhythm ${cur.p.name}?`)) return;
  clearTimeout(rhythmSaveTimer); rhythmSaveTimer = null;
  const gone = cur.slug, items = listItems($('rKind').value, $('rSearch').value, $('rStyle').value, $('rMeter').value).map(([s]) => s);
  const next = items[items.indexOf(gone) + 1] || items[items.indexOf(gone) - 1];
  await api('DELETE', `/api/patterns/${gone}`);
  delete DB.patterns[gone]; cur = { slug: null, p: null }; stopAll();
  renderRhythmFilters(); openRhythm(next || Object.keys(DB.patterns)[0]);
};

// ------------------------------------------------------------------ drum machines on the box, flash, build / send
function renderKitChecks() {
  const on = boxKits();
  $('kitChecks').innerHTML = Object.keys(DB.kits).sort((a, b) => DB.kits[a].name.localeCompare(DB.kits[b].name)).map((k) =>
    `<label class="kchk" title="${esc(DB.kits[k].name)}"><input type="checkbox" data-k="${k}" ${on.includes(k) ? 'checked' : ''}> ${esc(DB.kits[k].name)}</label>`).join('');
  $('kitChecks').querySelectorAll('input').forEach((cb) => cb.onchange = () => {
    const k = cb.dataset.k;
    let list = boxKits().filter((x) => x !== k); if (cb.checked) list.push(k);
    if (!list.length) { cb.checked = true; return; }
    const users = Object.entries(DB.songs).filter(([slug, s]) => DB.bank.songs.includes(slug) && songKit(s) === k).map(([, s]) => s.name);
    if (!cb.checked && users.length && !confirm(`${DB.kits[k].name} is used by ${users.join(', ')}. Take it off the box anyway? (Those songs then need another kit before Send.)`)) { cb.checked = true; return; }
    DB.bank.kits = list.length === Object.keys(DB.kits).length ? 'all' : Object.keys(DB.kits).filter((x) => list.includes(x));
    saveBank(); updateFlash(); renderSong();
  });
}
let flashTimer = null;
function updateFlash() {
  clearTimeout(flashTimer);
  flashTimer = setTimeout(async () => {
    try {
      const j = await (await fetch('/api/banksize?kits=' + encodeURIComponent(boxKits().join(',')))).json();
      $('flashBar').firstChild.style.width = Math.min(100, j.pct) + '%';
      $('flashBar').classList.toggle('full', j.pct > 100);
      $('flashText').textContent = `flash about ${j.pct}% (${boxKits().length} drum machines, ${boxSongs().length} songs)`;
    } catch (e) { $('flashText').textContent = ''; }
  }, 200);
}
async function runLog(url) {
  const log = $('log'); log.classList.remove('hidden'); log.textContent = '';
  const r = await fetch(url, { method: 'POST' });
  const reader = r.body.getReader(), dec = new TextDecoder();
  for (;;) { const { done, value } = await reader.read(); if (done) break; log.textContent += dec.decode(value); log.scrollTop = log.scrollHeight; }
}
$('send').onclick = async () => { await flushRhythm(); await flushSongs(); stopAll(); runLog('/api/send'); };
$('toggleLog').onclick = () => $('log').classList.toggle('hidden');

// files changed on disk (Claude or the CLI edited them): reload when nothing is unsaved
setInterval(async () => {
  try {
    const j = await (await fetch('/api/changed')).json();
    if (j.mtime > knownMtime + 0.001 && !rhythmSaveTimer) { await load(); msg('reloaded from disk'); }
  } catch (e) { /* server gone */ }
}, 3000);

setRoom(room);
load();
