import "./styles.css";

const assetUrls = import.meta.glob("../assets/**/*.png", { eager: true, query: "?url", import: "default" });

const STAGE_W = 1280;
const STAGE_H = 720;
const TILE = 32;
const COLS = 36;
const ROWS = 18;
const OX = 64;
const OY = 80;
const DT = 1 / 120;
const COLORS = {
  fog: "#03060c",
  floor: "#0a1422",
  wall: "#16293d",
  rim: "#24506b",
  player: "#46f0e0",
  plankton: "#b8f5c8",
  sonar: "#5ef2ff",
  amber: "#ffd166",
  violet: "#c46bff",
  orange: "#ff7a59",
  ink: "#0b0a1f",
  text: "#e6edf3",
  sub: "#8a94a6",
};
const DIRS = {
  up: { x: 0, y: -1, frame: 2 },
  down: { x: 0, y: 1, frame: 0 },
  left: { x: -1, y: 0, frame: 4 },
  right: { x: 1, y: 0, frame: 6 },
};
const OPP = { up: "down", down: "up", left: "right", right: "left" };
const KEYS = {
  ArrowUp: "up", KeyW: "up",
  ArrowDown: "down", KeyS: "down",
  ArrowLeft: "left", KeyA: "left",
  ArrowRight: "right", KeyD: "right",
};

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
ctx.imageSmoothingEnabled = false;

const loadImages = () => {
  const images = {};
  const jobs = Object.entries(assetUrls).map(([path, url]) => new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => resolve();
    img.src = url;
    const m = path.match(/assets\/([^/]+)\/(\d+)\.png$/);
    if (m) {
      images[m[1]] ??= [];
      images[m[1]][Number(m[2])] = img;
    }
  }));
  return Promise.all(jobs).then(() => images);
};

class RNG {
  constructor(seed = 1) { this.s = seed >>> 0 || 1; }
  next() {
    this.s = (1664525 * this.s + 1013904223) >>> 0;
    return this.s / 4294967296;
  }
  pick(items) { return items[Math.floor(this.next() * items.length)] ?? items[0]; }
}

const tc = (tx) => OX + tx * TILE + TILE / 2;
const tr = (ty) => OY + ty * TILE + TILE / 2;
const tileOf = (x, y) => ({ tx: Math.max(0, Math.min(COLS - 1, Math.floor((x - OX) / TILE))), ty: Math.max(0, Math.min(ROWS - 1, Math.floor((y - OY) / TILE))) });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const nearCenter = (e) => Math.abs(e.x - tc(e.tx)) < 0.8 && Math.abs(e.y - tr(e.ty)) < 0.8;
const roundTile = (e) => { e.x = tc(e.tx); e.y = tr(e.ty); };

function makeMaze() {
  const g = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => "#"));
  const open = (c, r) => { if (c >= 0 && c < COLS && r >= 0 && r < ROWS) g[r][c] = "."; };
  for (let r = 1; r < ROWS - 1; r += 2) for (let c = 1; c < COLS - 1; c++) open(c, r);
  for (const c of [4, 9, 14, 21, 26, 31]) for (let r = 1; r < ROWS - 2; r++) open(c, r);
  for (const c of [2, 7, 12, 16, 19, 23, 28, 33]) for (const r of [4, 8, 12]) open(c, r);
  for (const r of [7, 8, 9]) for (const c of [16, 17, 18, 19]) g[r][c] = "d";
  g[6][17] = "g";
  g[6][18] = "#";
  open(17, 5);
  open(17, 6);
  open(0, 11);
  open(COLS - 1, 11);
  for (let c = 1; c < COLS - 1; c++) open(c, 11);
  return g.map((r) => r.join(""));
}

class Game {
  constructor(images) {
    this.images = images;
    this.autoStep = true;
    this.debug = false;
    this.audio = null;
    this.reset({ seed: 7 });
  }

  reset(options = {}) {
    this.rng = new RNG(options.seed ?? 7);
    this.screen = "title";
    this.menu = 0;
    this.pauseMenu = 0;
    this.gameOverMenu = 0;
    this.depth = 1;
    this.score = 0;
    this.lives = 3;
    this.muted = false;
    this.seed = options.seed ?? 7;
    this.held = new Set();
    this.autoStep = false;
    this.creatureAI = true;
    this.newBoard();
    this.simTime = 0;
    return this.snapshot();
  }

  newBoard(keepScore = true) {
    this.tiles = makeMaze();
    this.visibility = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => "u"));
    this.plankton = new Set();
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
      if (this.isCorridor(x, y) && y !== 11 && x !== 0 && x !== COLS - 1) this.plankton.add(`${x},${y}`);
    }
    this.playerStart = { tx: 17, ty: 15 };
    this.forager = { tx: 17, ty: 15, x: tc(17), y: tr(15), dir: "left", desired: null, speed: 128, moving: false };
    this.brightness = 0;
    this.brightHold = 0;
    this.sonarCooldown = 0;
    this.inkCooldown = 0;
    this.countdown = 2.1;
    this.clearTimer = 0;
    this.pulses = [];
    this.inkClouds = [];
    this.drifters = [];
    this.drifterTimer = 20;
    this.predators = this.makePredators();
    this.revealLight();
  }

  makePredators() {
    const roster = ["lanternjaw", "gloamfin", "flarefish"];
    if (this.depth >= 2) roster.push("gloamfin");
    if (this.depth >= 3) roster.push("lanternjaw");
    if (this.depth >= 4) roster.push("flarefish");
    return roster.map((kind, i) => ({
      kind, id: i, tx: 17 + (i % 2), ty: 8, x: tc(17 + (i % 2)), y: tr(8),
      dir: i % 2 ? "right" : "left", desired: null, state: "den", releaseAt: i * 5,
      heldDen: false, speed: 0, fix: null, linger: 0, alert: 0, mark: 0,
      pingTimer: 1.5 + i, lastPing: -99, search: 0, hearingLock: false,
      flareTimer: 2.5 + i * 1.4, flarePhase: "idle", flareTime: 0,
      turnSlow: 0,
    }));
  }

  isOpen(tx, ty, predator = false) {
    if (tx < 0 || tx >= COLS || ty < 0 || ty >= ROWS) return false;
    const ch = this.tiles[ty][tx];
    if (ch === "#") return false;
    if ((ch === "d" || ch === "g") && !predator) return false;
    return true;
  }
  isCorridor(tx, ty) { return this.tiles[ty]?.[tx] === "."; }
  passableDirs(e, predator = false) {
    return Object.keys(DIRS).filter((d) => this.nextTile(e.tx, e.ty, d, predator));
  }
  nextTile(tx, ty, dir, predator = false) {
    let nx = tx + DIRS[dir].x, ny = ty + DIRS[dir].y;
    if (ty === 11 && dir === "left" && tx === 0) nx = COLS - 1;
    if (ty === 11 && dir === "right" && tx === COLS - 1) nx = 0;
    return this.isOpen(nx, ny, predator) ? { tx: nx, ty: ny } : null;
  }
  tileCenter(t) { return { x: tc(t.tx), y: tr(t.ty) }; }
  visionRadius() { return 192 + 128 * this.brightness; }
  lightRadius() { return 96 + 64 * this.brightness; }
  sonarRange() { return Math.max(5, 9 - (this.depth - 1)); }
  detectRange() { return 128 + 192 * this.brightness; }

  startDive() {
    this.depth = 1; this.score = 0; this.lives = 3; this.simTime = 0;
    this.newBoard(false); this.screen = "countdown"; this.countdown = 2.1; this.playCue("start");
  }
  beginPlay() {
    if (["countdown", "cleared"].includes(this.screen)) {
      this.screen = "playing"; this.countdown = 0; this.predators.forEach((p, i) => { if (!p.heldDen) p.releaseAt = i * 5; });
    }
  }
  setDepth(d) { this.depth = Math.max(1, Math.floor(d)); this.newBoard(); }

  keyDown(code) {
    this.ensureAudio();
    this.held.add(code);
    if (code === "Backquote") this.debug = !this.debug;
    const dir = KEYS[code];
    if (dir) this.handleDir(dir);
    if (["Enter", "Space"].includes(code)) this.confirm();
    if (code === "Escape" || code === "KeyP") this.pauseOrBack();
    if (code === "KeyM") this.muted = !this.muted;
    if (this.screen === "playing" && code === "Space") this.fireSonar();
    if (this.screen === "playing" && (code === "ShiftLeft" || code === "ShiftRight")) this.dropInk();
  }
  keyUp(code) { this.held.delete(code); }
  press(code) { this.keyDown(code); this.keyUp(code); }
  handleDir(dir) {
    if (this.screen === "title") this.menu = dir === "down" ? Math.min(1, this.menu + 1) : dir === "up" ? Math.max(0, this.menu - 1) : this.menu;
    else if (this.screen === "paused") this.pauseMenu = dir === "down" ? Math.min(2, this.pauseMenu + 1) : dir === "up" ? Math.max(0, this.pauseMenu - 1) : this.pauseMenu;
    else if (this.screen === "gameover") this.gameOverMenu = dir === "down" ? Math.min(1, this.gameOverMenu + 1) : dir === "up" ? Math.max(0, this.gameOverMenu - 1) : this.gameOverMenu;
    else if (this.screen === "playing") this.forager.desired = dir;
  }
  confirm() {
    if (this.screen === "title") this.menu === 0 ? this.startDive() : this.screen = "howto";
    else if (this.screen === "howto") this.screen = "title";
    else if (this.screen === "paused") {
      if (this.pauseMenu === 0) this.screen = "playing";
      if (this.pauseMenu === 1) this.startDive();
      if (this.pauseMenu === 2) this.screen = "title";
    } else if (this.screen === "gameover") this.gameOverMenu === 0 ? this.startDive() : this.screen = "title";
  }
  pauseOrBack() {
    if (this.screen === "playing") this.screen = "paused";
    else if (this.screen === "paused" || this.screen === "howto") this.screen = this.screen === "paused" ? "playing" : "title";
  }

  step(ticks) {
    if (!Number.isInteger(ticks) || ticks < 0) throw new Error("step(ticks) requires a non-negative integer");
    this.autoStep = false;
    for (let i = 0; i < ticks; i++) this.tick();
  }

  tick() {
    if (!["countdown", "playing", "cleared"].includes(this.screen)) return;
    this.simTime += DT;
    if (this.screen === "countdown") {
      this.countdown -= DT;
      this.revealLight();
      if (this.countdown <= 0) this.beginPlay();
      return;
    }
    if (this.screen === "cleared") {
      this.clearTimer -= DT;
      if (this.clearTimer <= 0) { this.depth++; this.newBoard(); this.screen = "countdown"; this.playCue("descend"); }
      return;
    }
    this.updateCooldowns();
    this.updatePlayer();
    this.updatePulses();
    this.updateInk();
    this.revealLight();
    this.updateDrifters();
    this.updatePredators();
    this.checkContacts();
  }

  updateCooldowns() {
    this.sonarCooldown = Math.max(0, this.sonarCooldown - DT);
    this.inkCooldown = Math.max(0, this.inkCooldown - DT);
    if (this.brightHold > 0) this.brightHold -= DT;
    else this.brightness *= Math.pow(0.5, DT / 0.9);
  }

  moveEntity(e, speed, predator = false) {
    if (!e.dir) return false;
    const oldDir = e.dir;
    if (e.desired && e.desired === OPP[e.dir]) e.dir = e.desired;
    if (nearCenter(e)) {
      roundTile(e);
      if (e.desired && this.nextTile(e.tx, e.ty, e.desired, predator)) e.dir = e.desired;
      else if (!this.nextTile(e.tx, e.ty, e.dir, predator)) { e.moving = false; return false; }
    }
    const d = DIRS[e.dir];
    e.x += d.x * speed * DT;
    e.y += d.y * speed * DT;
    if (e.ty === 11 && e.dir === "left" && e.x < tc(0) - TILE / 2) e.x = tc(COLS - 1) - (tc(0) - TILE / 2 - e.x);
    if (e.ty === 11 && e.dir === "right" && e.x > tc(COLS - 1) + TILE / 2) e.x = tc(0) + (e.x - (tc(COLS - 1) + TILE / 2));
    const t = tileOf(e.x, e.y);
    if (this.isOpen(t.tx, t.ty, predator)) { e.tx = t.tx; e.ty = t.ty; }
    e.moving = true;
    return oldDir !== e.dir;
  }

  updatePlayer() {
    for (const code of this.held) if (KEYS[code]) this.forager.desired = KEYS[code];
    this.moveEntity(this.forager, 128, false);
    const key = `${this.forager.tx},${this.forager.ty}`;
    if (this.plankton.delete(key)) {
      this.score += 10; this.brightness = clamp(this.brightness + 0.34, 0, 1); this.brightHold = 1; this.playCue("eat");
      if (this.plankton.size === 0) { this.score += 500; this.screen = "cleared"; this.clearTimer = 2; this.playCue("descend"); }
    }
    this.drifters = this.drifters.filter((d) => {
      if (dist(this.forager, d) < 22) { this.score += 200; this.playCue("eat"); return false; }
      return true;
    });
  }

  flood(tx, ty, range) {
    const seen = new Map([[`${tx},${ty}`, { tx, ty, d: 0, from: null }]]);
    const q = [{ tx, ty, d: 0, from: null }];
    for (let i = 0; i < q.length; i++) {
      const cur = q[i];
      if (cur.d >= range) continue;
      for (const dir of Object.keys(DIRS)) {
        const n = this.nextTile(cur.tx, cur.ty, dir, true);
        if (!n) continue;
        const k = `${n.tx},${n.ty}`;
        if (!seen.has(k)) { const v = { ...n, d: cur.d + 1, from: dir }; seen.set(k, v); q.push(v); }
      }
    }
    return [...seen.values()];
  }

  fireSonar(source = "forager", owner = null, tint = "cyan", range = this.sonarRange()) {
    if (source === "forager" && this.sonarCooldown > 0) return;
    const e = owner ?? this.forager;
    const cells = this.flood(e.tx, e.ty, range);
    this.pulses.push({ source, tint, ox: e.x, oy: e.y, tx: e.tx, ty: e.ty, front: 0, range, cells, age: 0 });
    if (source === "forager") { this.sonarCooldown = 1.5; this.playCue("sonar"); }
    else this.playCue("enemy");
  }
  updatePulses() {
    for (const pulse of this.pulses) {
      pulse.age += DT;
      pulse.front = pulse.age * 18;
      for (const c of pulse.cells) if (c.d <= pulse.front) {
        if (pulse.source === "forager") this.revealAround(c.tx, c.ty);
        for (const p of this.predators) if (p.tx === c.tx && p.ty === c.ty) {
          if (pulse.source === "forager" && p.kind !== "lanternjaw") {
            p.mark = 1.5;
            if (p.kind === "gloamfin") this.acquire(p, { tx: this.forager.tx, ty: this.forager.ty }, true);
          }
        }
        if (pulse.source === "gloamfin" && c.tx === this.forager.tx && c.ty === this.forager.ty) {
          const g = this.predators.find((p) => p.x === pulse.ox && p.y === pulse.oy);
          if (g) this.acquire(g, { tx: this.forager.tx, ty: this.forager.ty }, true);
        }
      }
    }
    this.pulses = this.pulses.filter((p) => p.front < p.range + 2);
    this.predators.forEach((p) => { p.mark = Math.max(0, p.mark - DT); p.alert = Math.max(0, p.alert - DT); });
  }

  dropInk() {
    if (this.inkCooldown > 0) return;
    this.inkClouds.push({ x: this.forager.x, y: this.forager.y, radius: 80, remaining: 3 });
    this.inkCooldown = 8; this.playCue("ink");
    for (const p of this.predators) if ((p.kind === "lanternjaw" || p.kind === "flarefish") && this.inkBlinds(p)) this.loseFix(p);
  }
  updateInk() { this.inkClouds.forEach((i) => i.remaining -= DT); this.inkClouds = this.inkClouds.filter((i) => i.remaining > 0); }
  inkBlinds(p) {
    return this.inkClouds.some((i) => Math.hypot(p.x - i.x, p.y - i.y) < i.radius || this.lineIntersectsCircle(p, this.forager, i));
  }
  lineIntersectsCircle(a, b, c) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = clamp(((c.x - a.x) * dx + (c.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    return Math.hypot(a.x + dx * t - c.x, a.y + dy * t - c.y) < c.radius;
  }

  updateDrifters() {
    this.drifterTimer -= DT;
    if (this.drifterTimer <= 0 && this.drifters.length < 2 && this.plankton.size) {
      this.spawnDrifter({ tx: 17, ty: 6 }); this.drifterTimer = 25;
    }
    if (!this.creatureAI) return;
    for (const d of this.drifters) this.wander(d, 64, false);
  }
  spawnDrifter(state = {}) {
    const tx = state.tx ?? 17, ty = state.ty ?? 6;
    const d = { tx, ty, x: tc(tx), y: tr(ty), dir: "up", desired: "up", moving: false };
    this.drifters.push(d);
    return d;
  }
  wander(e, speed, predator = true) {
    if (nearCenter(e)) {
      const dirs = this.passableDirs(e, predator).filter((d) => d !== OPP[e.dir]);
      e.desired = this.rng.pick(dirs.length ? dirs : this.passableDirs(e, predator));
    }
    this.moveEntity(e, speed, predator);
  }

  updatePredators() {
    for (const p of this.predators) {
      if (p.heldDen) continue;
      if (p.state === "den" && this.simTime >= p.releaseAt) { p.state = "wander"; p.tx = 17; p.ty = 6; p.x = tc(17); p.y = tr(6); p.dir = "up"; }
      if (p.state === "den") continue;
      if (!this.creatureAI) continue;
      if (p.kind === "lanternjaw") this.updateLightHunter(p, false);
      if (p.kind === "flarefish") this.updateFlarefish(p);
      if (p.kind === "gloamfin") this.updateGloamfin(p);
    }
  }

  updateLightHunter(p, alertOnAcquire) {
    if (this.inkBlinds(p)) this.loseFix(p);
    const canSee = !this.inkBlinds(p) && dist(p, this.forager) <= this.detectRange() && this.hasLine(p, this.forager, true);
    if (canSee) this.acquire(p, { tx: this.forager.tx, ty: this.forager.ty }, alertOnAcquire);
    else if (p.state === "chase") { p.linger -= DT; if (p.linger <= 0 && p.tx === p.fix?.tx && p.ty === p.fix?.ty) this.loseFix(p); }
    if (p.state === "chase") this.pathToward(p, p.fix, 116);
    else this.wander(p, p.kind === "lanternjaw" ? 64 : 116, true);
  }
  updateFlarefish(p) {
    this.updateLightHunter(p, true);
    if (p.state === "chase") { p.flarePhase = "idle"; return; }
    p.flareTimer -= DT;
    if (p.flarePhase === "idle" && p.flareTimer <= 0) { p.flarePhase = "charge"; p.flareTime = 0.5; p.alert = Math.max(p.alert, 0.1); this.playCue("enemy"); }
    if (p.flarePhase !== "idle") {
      p.flareTime -= DT;
      if (p.flarePhase === "charge" && p.flareTime <= 0) { p.flarePhase = "bloom"; p.flareTime = 1; }
      else if (p.flarePhase === "bloom") {
        this.revealDisc(p.x, p.y, 192);
        if (!this.inkBlinds(p) && dist(p, this.forager) <= 192) this.acquire(p, { tx: this.forager.tx, ty: this.forager.ty }, true);
        if (p.flareTime <= 0) { p.flarePhase = "fade"; p.flareTime = 0.4; }
      } else if (p.flarePhase === "fade" && p.flareTime <= 0) { p.flarePhase = "idle"; p.flareTimer = 7; }
    }
  }
  updateGloamfin(p) {
    p.hearingLock = dist(p, this.forager) <= 64;
    if (p.hearingLock) this.acquire(p, { tx: this.forager.tx, ty: this.forager.ty }, true);
    if (p.state === "wander") {
      p.pingTimer -= DT;
      if (!p.hearingLock && p.pingTimer <= 0 && this.simTime - p.lastPing > 3) { this.fireSonar("gloamfin", p, "violet", 10); p.pingTimer = 4; p.lastPing = this.simTime; }
      this.wander(p, 116, true);
    } else if (p.state === "chase") {
      p.turnSlow = Math.max(0, p.turnSlow - DT);
      const cap = 134 - 19 * (p.turnSlow / 2);
      this.pathToward(p, p.fix, cap);
      if (p.tx === p.fix?.tx && p.ty === p.fix?.ty && !p.hearingLock) { p.state = "search"; p.search = 1.2; }
    } else if (p.state === "search") {
      p.search -= DT;
      this.wander(p, 116, true);
      if (p.search <= 0 && this.simTime - p.lastPing > 3) { this.fireSonar("gloamfin", p, "orange", 10); p.lastPing = this.simTime; p.search = 5; }
      if (p.search < -5) this.loseFix(p);
    }
  }
  acquire(p, fix, alert) {
    const fresh = p.state !== "chase" || p.fix?.tx !== fix.tx || p.fix?.ty !== fix.ty;
    p.state = "chase"; p.fix = { ...fix }; p.linger = 2;
    if (alert && fresh) p.alert = 0.5;
  }
  loseFix(p) { p.state = "wander"; p.fix = null; p.linger = 0; if (p.kind === "flarefish") { p.flarePhase = "idle"; p.flareTimer = 7; } }
  pathToward(p, goal, speed) {
    if (!goal) return this.wander(p, speed, true);
    if (nearCenter(p)) {
      const path = this.shortest(p.tx, p.ty, goal.tx, goal.ty);
      if (path[0]) {
        const old = p.dir;
        p.desired = path[0];
        if (p.kind === "gloamfin" && old !== p.desired && old !== OPP[p.desired]) p.turnSlow = 2;
      }
    }
    p.speed = speed;
    this.moveEntity(p, speed, true);
  }
  shortest(sx, sy, gx, gy) {
    const q = [{ tx: sx, ty: sy, path: [] }], seen = new Set([`${sx},${sy}`]);
    for (let i = 0; i < q.length; i++) {
      const c = q[i];
      if (c.tx === gx && c.ty === gy) return c.path;
      for (const d of Object.keys(DIRS)) {
        const n = this.nextTile(c.tx, c.ty, d, true);
        if (!n) continue;
        const k = `${n.tx},${n.ty}`;
        if (!seen.has(k)) { seen.add(k); q.push({ ...n, path: [...c.path, d] }); }
      }
    }
    return [];
  }

  hasLine(a, b, stopAtWall = false) {
    const steps = Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) / 8);
    for (let i = 1; i <= steps; i++) {
      const x = a.x + (b.x - a.x) * (i / steps), y = a.y + (b.y - a.y) * (i / steps);
      const t = tileOf(x, y);
      if (this.tiles[t.ty]?.[t.tx] === "#") return false;
    }
    return true;
  }
  revealLight() {
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (this.visibility[y][x] === "l") this.visibility[y][x] = "r";
    const r = this.lightRadius();
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
      const c = { x: tc(x), y: tr(y) };
      if (Math.hypot(c.x - this.forager.x, c.y - this.forager.y) <= r && this.hasLine(this.forager, c)) this.revealAround(x, y);
    }
  }
  revealAround(tx, ty) {
    if (this.visibility[ty]?.[tx]) this.visibility[ty][tx] = "l";
    for (const d of Object.values(DIRS)) {
      const x = tx + d.x, y = ty + d.y;
      if (this.visibility[y]?.[x]) this.visibility[y][x] = this.visibility[y][x] === "l" ? "l" : "r";
    }
  }
  revealDisc(x, y, r) {
    for (let ty = 0; ty < ROWS; ty++) for (let tx = 0; tx < COLS; tx++) if (Math.hypot(tc(tx) - x, tr(ty) - y) <= r) this.visibility[ty][tx] = "l";
  }
  currentVis(tx, ty) {
    const inWindow = Math.hypot(tc(tx) - this.forager.x, tr(ty) - this.forager.y) <= this.visionRadius();
    const flared = this.predators.some((p) => p.kind === "flarefish" && p.flarePhase === "bloom" && Math.hypot(tc(tx) - p.x, tr(ty) - p.y) <= 192);
    if (!inWindow && !flared) return "u";
    return flared ? "l" : this.visibility[ty][tx];
  }
  predatorLit(p) {
    if (p.alert > 0 || p.mark > 0) return true;
    if (p.kind !== "lanternjaw" && this.currentVis(p.tx, p.ty) === "l") return true;
    if (p.kind === "lanternjaw" && Math.hypot(p.x - this.forager.x, p.y - this.forager.y) <= this.lightRadius() && this.hasLine(this.forager, p)) return true;
    return this.predators.some((f) => f.kind === "flarefish" && f.flarePhase === "bloom" && Math.hypot(p.x - f.x, p.y - f.y) <= 192);
  }
  checkContacts() {
    for (const p of this.predators) if (p.state !== "den" && dist(p, this.forager) < 22) return this.caught();
  }
  caught() {
    this.playCue("caught");
    this.lives--;
    if (this.lives <= 0) { this.screen = "gameover"; return; }
    const eaten = new Set(this.plankton);
    const vis = this.visibility.map((r) => [...r]);
    this.newBoard();
    this.plankton = eaten;
    this.visibility = vis;
    this.screen = "countdown";
  }

  setForager(s) {
    if (s.tx != null && s.ty != null && this.isOpen(s.tx, s.ty, false)) { this.forager.tx = s.tx; this.forager.ty = s.ty; roundTile(this.forager); }
    if (s.dir && DIRS[s.dir]) this.forager.dir = s.dir;
    this.forager.desired = null; this.forager.moving = false; this.revealLight();
  }
  setBrightness(g) { this.brightness = clamp(Number(g), 0, 1); this.brightHold = 1; this.revealLight(); }
  setPredator(kind, s) {
    let p = this.predators.find((x) => x.kind === kind);
    if (!p) { p = this.makePredators().find((x) => x.kind === kind); this.predators.push(p); }
    if (s.tx != null && s.ty != null && this.isOpen(s.tx, s.ty, true)) { p.tx = s.tx; p.ty = s.ty; roundTile(p); }
    if (s.dir && DIRS[s.dir]) p.dir = s.dir;
    if (s.mode) { p.state = s.mode === "den" ? "den" : s.mode; p.heldDen = s.mode === "den"; if (s.mode === "chase") p.fix = { tx: this.forager.tx, ty: this.forager.ty }; }
  }
  poseLastPlankton() {
    const dirs = this.passableDirs(this.forager, false);
    const n = this.nextTile(this.forager.tx, this.forager.ty, dirs[0], false);
    this.plankton = new Set([`${n.tx},${n.ty}`]);
  }
  clearCooldowns() { this.sonarCooldown = 0; this.inkCooldown = 0; }
  setCreatureAI(v) { this.creatureAI = !!v; }

  snapshot() {
    return {
      version: 1, screen: this.screen, depth: this.depth, score: this.score, lives: this.lives, muted: this.muted,
      planktonRemaining: this.plankton.size, brightness: this.brightness, visionRadius: this.lightRadius(), windowRadius: this.visionRadius(),
      sonar: { ready: this.sonarCooldown <= 0, cooldown: this.sonarCooldown, range: this.sonarRange() },
      ink: { ready: this.inkCooldown <= 0, cooldown: this.inkCooldown },
      grid: { cols: COLS, rows: ROWS, tile: TILE, originX: OX, originY: OY },
      tiles: this.tiles, visibility: this.visibility.map((r, y) => r.map((_, x) => this.currentVis(x, y)).join("")),
      forager: { x: this.forager.x, y: this.forager.y, tx: this.forager.tx, ty: this.forager.ty, dir: this.forager.dir, moving: !!this.forager.moving },
      drifters: this.drifters.map((d) => ({ x: d.x, y: d.y, tx: d.tx, ty: d.ty })),
      predators: this.predators.map((p) => ({
        kind: p.kind, x: p.x, y: p.y, tx: p.tx, ty: p.ty, dir: p.dir, state: p.state, speed: p.speed || (p.state === "den" ? 0 : 116),
        alert: p.alert > 0, lit: this.predatorLit(p),
        detectRange: p.kind === "gloamfin" ? null : this.detectRange(),
        hearingRange: p.kind === "gloamfin" ? 64 : null, hearingLock: p.kind === "gloamfin" ? !!p.hearingLock : null,
        flareCharging: p.kind === "flarefish" && p.flarePhase === "charge",
        flaring: p.kind === "flarefish" && p.flarePhase === "bloom",
        flareRadius: p.kind === "flarefish" && p.flarePhase === "bloom" ? 192 : 0,
      })),
      pulses: this.pulses.map((p) => ({ source: p.source, tint: p.tint, ox: p.ox, oy: p.oy, front: p.front, range: p.range })),
      inkClouds: this.inkClouds.map((i) => ({ ...i })),
      simTime: this.simTime,
    };
  }

  ensureAudio() {
    if (this.audio || this.muted) return;
    try { this.audio = new (window.AudioContext || window.webkitAudioContext)(); } catch {}
  }
  playCue(kind) {
    if (this.muted || !this.audio) return;
    const now = this.audio.currentTime, osc = this.audio.createOscillator(), gain = this.audio.createGain();
    const freq = { eat: 740, sonar: 420, ink: 160, enemy: 110, caught: 70, descend: 520, start: 300 }[kind] || 300;
    osc.type = kind === "ink" ? "sawtooth" : "sine"; osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now); gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02); gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    osc.connect(gain).connect(this.audio.destination); osc.start(now); osc.stop(now + 0.2);
  }

  render() {
    ctx.clearRect(0, 0, STAGE_W, STAGE_H);
    ctx.fillStyle = COLORS.fog; ctx.fillRect(0, 0, STAGE_W, STAGE_H);
    this.drawScene();
    if (this.screen === "title") this.drawTitle();
    if (this.screen === "howto") this.drawHowTo();
    if (this.screen === "countdown") this.drawCountdown();
    if (this.screen === "paused") this.drawPause();
    if (this.screen === "cleared") this.drawCleared();
    if (this.screen === "gameover") this.drawGameOver();
    if (this.debug) this.drawDebug();
  }
  drawScene() {
    this.drawHUD();
    ctx.save();
    ctx.beginPath(); ctx.rect(OX, OY, COLS * TILE, ROWS * TILE); ctx.clip();
    const grad = ctx.createRadialGradient(this.forager.x, this.forager.y, 20, this.forager.x, this.forager.y, this.visionRadius());
    grad.addColorStop(0, "rgba(70,240,224,.16)"); grad.addColorStop(1, "rgba(70,240,224,0)");
    ctx.fillStyle = grad; ctx.fillRect(OX, OY, COLS * TILE, ROWS * TILE);
    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) this.drawTile(x, y);
    this.drawPlankton();
    this.drawInk();
    this.drawDrifters();
    this.drawPredators();
    this.drawForager();
    this.drawPulses();
    ctx.restore();
  }
  drawTile(x, y) {
    const vis = this.currentVis(x, y);
    const px = OX + x * TILE, py = OY + y * TILE;
    if (vis === "u") { this.img("trench-walls", 17, px, py); return; }
    const ch = this.tiles[y][x];
    const alpha = vis === "l" ? 1 : 0.34;
    ctx.save(); ctx.globalAlpha = alpha;
    if (ch === "#") this.img("trench-walls", this.wallMask(x, y), px, py);
    else this.img("trench-walls", ch === "g" ? 18 : 16, px, py);
    ctx.restore();
  }
  wallMask(x, y) {
    let m = 0;
    if (this.tiles[y - 1]?.[x] === "#") m += 1;
    if (this.tiles[y]?.[x + 1] === "#") m += 2;
    if (this.tiles[y + 1]?.[x] === "#") m += 4;
    if (this.tiles[y]?.[x - 1] === "#") m += 8;
    return m;
  }
  img(name, frame, x, y, w = TILE, h = TILE) {
    const im = this.images[name]?.[frame];
    if (im?.complete) ctx.drawImage(im, x, y, w, h);
  }
  drawHUD() {
    ctx.fillStyle = "#07101b"; ctx.fillRect(0, 0, STAGE_W, 80); ctx.fillRect(0, 656, STAGE_W, 64);
    ctx.fillStyle = COLORS.text; ctx.font = "48px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText(String(this.score).padStart(6, "0"), 64, 55);
    ctx.fillStyle = COLORS.sub; ctx.font = "18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.textAlign = "right"; ctx.fillText("KINDLE", 1216, 32); ctx.textAlign = "left";
    for (let i = 0; i < this.lives; i++) this.img("glimmerfin", 6, 72 + i * 38, 674, 24, 24);
    this.gauge(475, 678, 150, "SONAR", 1 - this.sonarCooldown / 1.5, COLORS.sonar);
    this.gauge(660, 678, 150, "INK", 1 - this.inkCooldown / 8, COLORS.violet);
    ctx.fillStyle = COLORS.text; ctx.font = "24px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.textAlign = "right"; ctx.fillText(`DEPTH ${this.depth}`, 1216, 699); ctx.textAlign = "left";
  }
  gauge(x, y, w, label, fill, color) {
    ctx.strokeStyle = COLORS.rim; ctx.strokeRect(x, y, w, 14);
    ctx.fillStyle = color; ctx.fillRect(x + 2, y + 2, (w - 4) * clamp(fill, 0, 1), 10);
    ctx.fillStyle = COLORS.sub; ctx.font = "14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText(label, x, y - 8);
  }
  drawPlankton() {
    for (const key of this.plankton) {
      const [x, y] = key.split(",").map(Number), vis = this.currentVis(x, y);
      if (vis === "u") continue;
      ctx.save(); ctx.globalAlpha = vis === "l" ? 1 : 0.35; this.glow(tc(x), tr(y), 4, COLORS.plankton); ctx.restore();
    }
  }
  drawInk() { for (const i of this.inkClouds) this.glow(i.x, i.y, i.radius, COLORS.ink, 0.75); }
  drawDrifters() {
    for (const d of this.drifters) {
      const inside = Math.hypot(d.x - this.forager.x, d.y - this.forager.y) <= this.visionRadius();
      if (!inside) continue;
      this.glow(d.x, d.y, 14, COLORS.amber);
      if (this.currentVis(d.tx, d.ty) === "l") this.img("drifter", Math.floor(this.simTime * 8) % 8, d.x - 16, d.y - 16);
    }
  }
  drawPredators() {
    for (const p of this.predators) {
      if (p.kind === "flarefish") this.drawFlare(p);
      if (p.kind === "lanternjaw" && Math.hypot(p.x - this.forager.x, p.y - this.forager.y) <= this.visionRadius()) this.glow(p.x, p.y, 14, COLORS.amber);
      if (p.alert > 0) this.alert(p);
      if (!this.predatorLit(p)) continue;
      const base = DIRS[p.dir].frame, anim = Math.floor(this.simTime * 8) % 2;
      let frame = base + anim;
      if (p.kind === "lanternjaw" && p.state !== "chase") frame = 8 + Math.floor(this.simTime * 8) % 8;
      this.img(p.kind, frame, p.x - 16, p.y - 16);
    }
  }
  drawFlare(p) {
    if (p.flarePhase === "idle") return;
    const phase = p.flarePhase, t = phase === "charge" ? 0.5 - p.flareTime : phase === "bloom" ? 1 - p.flareTime : 0.4 - p.flareTime;
    const frames = phase === "charge" ? [0, 1, 2] : phase === "bloom" ? [3, 4, 5] : [6, 7];
    const frame = frames[Math.min(frames.length - 1, Math.floor(t * frames.length * 2))];
    ctx.save(); ctx.globalCompositeOperation = "lighter"; this.img("flare-bloom", frame, p.x - 192, p.y - 192, 384, 384); ctx.restore();
  }
  drawForager() {
    this.glow(this.forager.x, this.forager.y, this.lightRadius(), COLORS.player, 0.20);
    const frame = DIRS[this.forager.dir].frame + (this.forager.moving ? Math.floor(this.simTime * 9) % 2 : 0);
    this.img("glimmerfin", frame, this.forager.x - 16, this.forager.y - 16);
  }
  drawPulses() {
    for (const p of this.pulses) {
      const color = p.tint === "cyan" ? COLORS.sonar : p.tint === "orange" ? COLORS.orange : COLORS.violet;
      ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.shadowColor = color; ctx.shadowBlur = 12;
      for (const c of p.cells) if (Math.abs(c.d - p.front) < 1.15) {
        const x = tc(c.tx), y = tr(c.ty), r = 10 + (1 - Math.abs(c.d - p.front)) * 6;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.shadowBlur = 0;
    }
  }
  alert(p) {
    const color = p.kind === "gloamfin" ? COLORS.violet : COLORS.orange;
    ctx.save(); ctx.globalAlpha = p.alert / 0.5; ctx.strokeStyle = color; ctx.lineWidth = 4; ctx.shadowColor = color; ctx.shadowBlur = 18;
    ctx.beginPath(); ctx.arc(p.x, p.y, 24 + (0.5 - p.alert) * 120, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  }
  glow(x, y, r, color, alpha = 0.55) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color); g.addColorStop(0.25, `${color}aa`); g.addColorStop(1, `${color}00`);
    ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = alpha; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  }
  panel() { ctx.fillStyle = "rgba(3,6,12,.82)"; ctx.fillRect(0, 0, STAGE_W, STAGE_H); }
  drawTitle() {
    this.panel(); ctx.textAlign = "center"; ctx.fillStyle = COLORS.text; ctx.font = "96px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText("FATHOM", 640, 250);
    ctx.fillStyle = COLORS.sonar; ctx.font = "24px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText("HUNT IN THE DARK", 640, 294);
    ["DIVE", "HOW TO PLAY"].forEach((m, i) => { ctx.fillStyle = this.menu === i ? COLORS.player : COLORS.sub; ctx.font = "34px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText(`${this.menu === i ? "> " : "  "}${m}`, 640, 390 + i * 52); });
    ctx.textAlign = "left";
  }
  drawHowTo() {
    this.panel(); ctx.fillStyle = COLORS.text; ctx.font = "42px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText("HOW TO PLAY", 120, 130);
    const lines = ["ARROWS / WASD move through tile-locked corridors.", "SPACE sends sonar around corners. It can wake the Gloamfin.", "SHIFT drops ink. It blinds Lanternjaw and Flarefish.", "Eat plankton to score and glow. Brightness widens sight but gives you away.", "Amber glimmers may be bonus drifters or Lanternjaw bait.", "ESC returns."];
    ctx.font = "24px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; lines.forEach((l, i) => { ctx.fillStyle = i % 2 ? COLORS.sub : COLORS.text; ctx.fillText(l, 120, 210 + i * 46); });
  }
  drawCountdown() { ctx.textAlign = "center"; ctx.fillStyle = COLORS.text; ctx.font = "72px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText(`DIVE ${Math.max(1, Math.ceil(this.countdown))}`, 640, 370); ctx.textAlign = "left"; }
  drawPause() {
    this.panel(); ctx.textAlign = "center"; ctx.fillStyle = COLORS.text; ctx.font = "58px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText("PAUSED", 640, 260);
    ["RESUME", "RESTART", "QUIT TO MENU"].forEach((m, i) => { ctx.fillStyle = this.pauseMenu === i ? COLORS.player : COLORS.sub; ctx.font = "30px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText(`${this.pauseMenu === i ? "> " : "  "}${m}`, 640, 350 + i * 44); }); ctx.textAlign = "left";
  }
  drawCleared() { ctx.textAlign = "center"; ctx.fillStyle = COLORS.text; ctx.font = "58px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText(`DEPTH ${this.depth} CLEARED`, 640, 360); ctx.textAlign = "left"; }
  drawGameOver() {
    this.panel(); ctx.textAlign = "center"; ctx.fillStyle = COLORS.orange; ctx.font = "72px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText("GAME OVER", 640, 245);
    ctx.fillStyle = COLORS.text; ctx.font = "30px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"; ctx.fillText(`FINAL SCORE ${this.score}   DEPTH ${this.depth}`, 640, 310);
    ["PLAY AGAIN", "MENU"].forEach((m, i) => { ctx.fillStyle = this.gameOverMenu === i ? COLORS.player : COLORS.sub; ctx.fillText(`${this.gameOverMenu === i ? "> " : "  "}${m}`, 640, 390 + i * 48); }); ctx.textAlign = "left";
  }
  drawDebug() {
    const s = this.snapshot(); ctx.fillStyle = "rgba(0,0,0,.72)"; ctx.fillRect(12, 90, 420, 260);
    ctx.fillStyle = COLORS.text; ctx.font = "14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    const lines = [`screen ${s.screen} depth ${s.depth}`, `score ${s.score} lives ${s.lives}`, `G ${s.brightness.toFixed(2)} V ${s.visionRadius.toFixed(0)} R ${s.windowRadius.toFixed(0)}`, `sonar ${s.sonar.cooldown.toFixed(2)} ink ${s.ink.cooldown.toFixed(2)}`, `plankton ${s.planktonRemaining}`, `forager ${s.forager.tx},${s.forager.ty} ${s.forager.dir}`, ...s.predators.map((p) => `${p.kind} ${p.state} ${p.tx},${p.ty} v${p.speed.toFixed(0)} alert ${p.alert}`)];
    lines.forEach((l, i) => ctx.fillText(l, 24, 115 + i * 18));
  }
}

loadImages().then((images) => {
  const game = new Game(images);
  window.__fathom = {
    version: 1,
    reset: (o) => game.reset(o),
    step: (n) => game.step(n),
    setAutoStep: (v) => { game.autoStep = !!v; },
    snapshot: () => game.snapshot(),
    startDive: () => game.startDive(),
    beginPlay: () => game.beginPlay(),
    setDepth: (d) => game.setDepth(d),
    setForager: (s) => game.setForager(s),
    setBrightness: (g) => game.setBrightness(g),
    setPredator: (k, s) => game.setPredator(k, s),
    spawnDrifter: (s) => game.spawnDrifter(s),
    setCreatureAI: (v) => game.setCreatureAI(v),
    poseLastPlankton: () => game.poseLastPlankton(),
    clearCooldowns: () => game.clearCooldowns(),
    keyDown: (c) => game.keyDown(c),
    keyUp: (c) => game.keyUp(c),
    press: (c) => game.press(c),
  };
  window.addEventListener("keydown", (e) => { game.keyDown(e.code); if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault(); });
  window.addEventListener("keyup", (e) => game.keyUp(e.code));
  let last = performance.now(), acc = 0;
  const frame = (now) => {
    if (game.autoStep) {
      acc += Math.min(0.1, (now - last) / 1000);
      while (acc >= DT) { game.tick(); acc -= DT; }
    }
    last = now;
    game.render();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
});
