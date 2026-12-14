// transport.js - what the box plays next: A, B or Fill, and song changes. The same state machine as
// firmware/rhythm_box/transport.h (read the rules there); firmware/host_sim/run.sh proves the two agree, bar for bar.
// Loaded by the studio (index.html) and require()-able from node for that test.
'use strict';
const PART_A = 0, PART_B = 1, PART_FILL = 2;
const FILL_NONE = 0, FILL_WAITING = 1, FILL_PLAYING = 2;

class Transport {
  constructor(song = 0) {
    this.playing = false; this.paused = false; this.song = song; this.nextSong = -1; this.slot = PART_A; this.startSlot = PART_A;
    this.abWaiting = false; this.fill = FILL_NONE; this.fillAgain = false; this.songChanged = true; this.fillHeld = false;
  }
  part() { return this.fill === FILL_PLAYING ? PART_FILL : this.slot; }
  start() {      // stopped: then barLine() for the first bar (a waiting fill plays first). Paused: carry on, no bar line.
    if (this.paused) { this.playing = true; this.paused = false; return; }
    const lead = this.fill === FILL_WAITING ? FILL_WAITING : FILL_NONE;
    this.playing = true; this.paused = false; this.slot = this.startSlot; this.abWaiting = false; this.fill = lead; this.fillAgain = false; this.nextSong = -1;
  }
  pause() {
    if (!this.playing) return;
    this.playing = false; this.paused = true;   // a true pause: everything else stays as it is
  }
  stop() { this.playing = false; this.paused = false; this.startSlot = PART_A; this.slot = PART_A; this.abWaiting = false; this.fill = FILL_NONE; this.fillAgain = false; this.nextSong = -1; }
  pressAB() {
    if (!this.playing && !this.paused) { this.startSlot ^= 1; this.slot = this.startSlot; return; }
    this.abWaiting = !this.abWaiting;               // the last press wins: a waiting fill (or fill again) is dropped
    if (this.fill === FILL_WAITING) this.fill = FILL_NONE;
    this.fillAgain = false;
  }
  abNow() {      // A/B held: playing, the other part at once (the caller calls barLine and restarts the bar)
    if (!this.playing) return false;
    this.abWaiting = true; this.fill = FILL_NONE; this.fillAgain = false;
    return true;
  }
  fillHold(held) { this.fillHeld = !!held; }   // Fill held: the fill repeats at every bar line while it is down (2026-12-03)
  pressFill() {
    if (!this.playing && !this.paused) { this.fill = FILL_WAITING; return; }   // lead-in for the next Play (no double-tap cancel)
    this.abWaiting = false;                           // the last press wins: a waiting A/B is dropped
    if (this.fill === FILL_NONE) this.fill = FILL_WAITING;
    else if (this.fill === FILL_PLAYING) this.fillAgain = true; // during the fill: once more
  }
  selectSong(song) {
    if (!this.playing) {
      if (song !== this.song) {
        this.song = song; this.songChanged = true;
        this.paused = false; this.startSlot = PART_A; this.slot = PART_A; this.abWaiting = false; this.fill = FILL_NONE; this.fillAgain = false; this.nextSong = -1;
      } else this.nextSong = -1;
      return;
    }
    this.nextSong = song === this.song ? -1 : song;
  }
  barLine() {
    if (this.nextSong >= 0) {
      this.song = this.nextSong; this.nextSong = -1; this.songChanged = true;
      this.slot = PART_A; this.abWaiting = false; this.fill = FILL_NONE; this.fillAgain = false;
      return this.part();
    }
    if (this.fill === FILL_PLAYING) { if (this.fillAgain) this.fillAgain = false; else if (!this.fillHeld) this.fill = FILL_NONE; }
    else if (this.fill === FILL_WAITING) this.fill = FILL_PLAYING;
    if (this.abWaiting && this.fill !== FILL_PLAYING) { this.slot ^= 1; this.abWaiting = false; }
    return this.part();
  }
}

if (typeof module !== 'undefined') module.exports = { Transport, PART_A, PART_B, PART_FILL, FILL_NONE, FILL_WAITING, FILL_PLAYING };
