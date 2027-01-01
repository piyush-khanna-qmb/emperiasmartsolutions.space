import * as THREE from './three.module.min.js';

/*
 * Coordinate convention:
 *   X: left wall (entrance side, -X) .. right wall (reception side, +X)
 *   Z: front wall / entrance door corner (+Z) .. window wall (-Z)
 *   Y: floor (0) .. ceiling (ROOM.height)
 * Camera starts just inside the entrance door on the -X wall, facing
 * roughly toward -Z (the window wall), matching Front.jpeg's vantage.
 */

// Which way the room opens, taken from the visitor's own clock (Phase 7's
// last item). This chooses the STARTING state only — the RetroHub Day/Night
// presets still override it at any moment, which is the "manually
// overridable" half of that item. Evaluated once, so a visit landing exactly
// on the boundary cannot give two different answers to two readers.
const VISIT_DAY_START = 6, VISIT_DAY_END = 18; // local hours
const BOOT_MODE = (() => {
  const h = new Date().getHours();
  return h >= VISIT_DAY_START && h < VISIT_DAY_END ? 'day' : 'night';
})();

const ROOM = { width: 13.5, depth: 21, height: 5.1 };
const HW = ROOM.width / 2;
const HD = ROOM.depth / 2;
const EYE_HEIGHT = 1.6;
const SOFA_Z = -HD + 2.0; // anchor for the sofa nook near the window, shared by wall decor placement
const SOFA_CENTER_X = 0.4; // shared with the seated-people placement
// --- sofa sectional, shared by buildSofaArea + buildSofaPeople -------------
// SEAT_DEPTH is the number everything else hangs off. A seated adult's
// buttock-to-knee is ~0.60m, so a seat any deeper than this puts their knees
// BEHIND its front edge and their shins have nowhere to go but down through
// the cushion. (That was the real cause of the legs-through-sofa bug: the
// seat was 0.90m deep and the femur was being stretched to compensate.)
const SEAT_DEPTH = 0.76;          // back plane to front edge
const BACK_TH = 0.18;             // backrest thickness -> 0.58m of usable seat
const MAIN_W = 3.6;               // long sofa width
const ARM_LEN = 2.2;              // arm sofa length
const SOFA_BACK_Z = SOFA_Z + 0.4; // back plane of the whole sectional
const SEAT_TOP_Y = 0.485;         // top of the cushions (seatH/2+0.1+seatTh/2)
// top edge of a sofa's backrest: seatH + base + backH, as built in
// buildSofaArea / buildVisitorSofaSet
const SOFA_BACK_TOP_Y = 0.42 + 0.1 + 0.55;

// Seated-figure anthropometry for a ~1.75m adult, in metres, measured from
// the SEAT SURFACE (local y = 0) and the body's own centre line. These are
// real proportions — sitting height ~0.90, femur 0.56, arm ~0.60 — so the
// figure can be dropped on any seat by passing that seat's height and how
// far its front edge is (seatFrontZ). Nothing here may be stretched to make
// a pose reach something; move the person or fix the furniture instead.
// Declared up here because the reception desk is built long before the sofa
// section and also seats a figure.
const BODY = {
  femur: 0.56,      // buttock-to-knee, seated
  thighR: 0.07,
  shinR: 0.055,
  hipZ: 0.02,       // hip joint, forward of the body centre line
  hipPivotY: 0.12,  // where the torso hinges when slouching forward
  shoulderY: 0.58,  // seat surface -> acromion, seated
  shoulderX: 0.18,  // half the biacromial width
  headY: 0.76,      // seat surface -> head centre (=> ~0.90 sitting height)
  headR: 0.105,
};
// Head width was narrowed to 0.74 once, to chase a more realistic 0.155m
// skull. REVERTED (Piyush, Sprint 4): "the faces have become longer and
// people's faces now look like peanuts, even poorer than what they looked
// like before." Against the 1.08 vertical stretch already in makeHeadGeo,
// narrowing the width just elongated the face. Do not reintroduce a width
// scale on its own — if head proportion is revisited, the vertical stretch
// has to come down at the same time.
// The torso's own top radius is forced down to exactly this value (see
// torsoProfile) and the neck lathe starts at the same radius, so the two
// meet with zero step — no visible seam ring where separate meshes join.
const NECK_BASE_R = 0.052;

// Reception desk heights, shared so the counter, the work surface, the chair
// and the receptionist's arm pose all stay in agreement.
const DESK_SEAT_Y = 0.52;    // chair seat
const DESK_WORK_Y = 0.76;    // working surface she types on
const DESK_COUNTER_Y = 1.06; // raised transaction counter facing the visitor
const FLOOR_TOP = 0.025;          // floor slab is centred on y=0 and 0.05 thick
const SEAT_FRONT_Z = SOFA_BACK_Z + SEAT_DEPTH;        // long sofa's front edge
const ARM_INNER_X = MAIN_W / 2;                        // arm sofas' inner faces, ±from centre
// Gap has to be wide enough that a seated person's knees — which stick out
// ~0.16 past the seat's front edge — stay clear of the tabletop.
const TABLE_GAP = 0.26;
const TABLE_NEAR_Z = SEAT_FRONT_Z + TABLE_GAP;
// Width of the wood door that used to be on the front wall. The door is gone
// (removed per Piyush) but its width now sizes the vacant front-wall sofa set.
const FRONT_ARM_W = 1.1;

const GOLD = 0xd8b467;
const GOLD_EMISSIVE = 0xffb347;

// ---------- fatal-error surfacing (so failures show on screen, not just a black canvas) ----------

function showFatal(label, err) {
  const pre = document.createElement('pre');
  pre.style.cssText = 'position:fixed;inset:0;z-index:9999;margin:0;padding:24px;background:#1a0505;color:#ffb4a8;font:12px/1.5 monospace;white-space:pre-wrap;overflow:auto;';
  pre.textContent = label + '\n' + (err && err.stack ? err.stack : String(err));
  document.body.appendChild(pre);
}
window.addEventListener('error', e => showFatal('window error', e.error || e.message));
window.addEventListener('unhandledrejection', e => showFatal('unhandled rejection', e.reason));

// ---------- renderer / scene / camera ----------

const canvasHost = document.body;
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true });
} catch (err) {
  showFatal('WebGLRenderer construction failed', err);
  throw err;
}
if (!renderer.getContext()) {
  showFatal('No WebGL context', 'renderer.getContext() returned null');
}
// PERFORMANCE (Piyush, 2026-09-25: movement + UGV laggy): capped at 2 a
// Retina/4K display renders 4x the fragments of a 1x display; every light
// in the scene gets evaluated per fragment (see the light-count cuts
// below), so pixel ratio directly multiplies that cost. 1.5 cuts fragment
// count ~44% vs 2 with a barely-perceptible sharpness difference.
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
// Phase 14 / Sprint 3. Nothing in this room cast a shadow until now, which
// is the single biggest reason the non-living items read as CG: every object
// sat on the floor with no contact. Exactly ONE light casts (the sun) — a
// second caster means a second full depth pass, and point lights cost six,
// so the count stays at one and night grounding comes from the baked contact
// decals instead. See applyShadowFlags() for which meshes take part.
// MEASURED COST, not estimated: +325 draw calls at a wide view (739 -> 1064),
// because the map is a second full pass over every caster. That is the one
// Sprint 3 feature the 4GB-phone target cannot absorb, and does not have to:
// the contact decals ground every object for a SINGLE draw call and are what
// carry the night look regardless, since the sun sits at 0.05 after dark and
// its map contributes nothing visible then. So the map is the enhancement and
// the decals are the floor, not the other way round.
const LOW_POWER = matchMedia('(pointer: coarse)').matches
  || (navigator.deviceMemory || 8) <= 4
  || (navigator.hardwareConcurrency || 8) <= 4;
renderer.shadowMap.enabled = !LOW_POWER;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
canvasHost.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0806);

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 100);
// Phase 7: free-look needs real pitch now, not just yaw. 'YXZ' order (yaw
// applied before pitch) keeps that decomposition roll-free regardless of
// how far yaw has wandered — set before lookAt so the very first
// decomposition below already uses it.
camera.rotation.order = 'YXZ';
const camStartX = -HW + 2.3;
const camStartZ = HD - 1.5;
camera.position.set(camStartX, EYE_HEIGHT, camStartZ);
camera.lookAt(new THREE.Vector3(2, EYE_HEIGHT, -HD + 1));
// Free-roam heading/pitch, tracked independently of camera.rotation/
// .quaternion — see updateNavigation for why (Three's Euler decomposition
// can't survive a round-trip through a scripted view once yaw passes
// +-90deg, which is exactly why this is re-derived every frame instead of
// nudging camera.rotation directly).
let freeYaw = camera.rotation.y;
let freePitch = camera.rotation.x;

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------- shared typography ----------
// Piyush (2026-12-27) signed off on the UniHub brochure's type treatment —
// "the text style for this card is completely correct... use the same
// writing and font style in other parts of the room including the plinth,
// the banners and even the RetroHub". That treatment is: a serif display
// face for headings, Manrope for body, an uppercase letterspaced kicker
// above the heading, and a short gold rule under it. These helpers are the
// single definition of that, so the surfaces can't drift apart again.
// Headings are Georgia, because that is the face the Emperia wordmark itself
// is set in — measured off the trademark artwork, not assumed: its x-height/cap
// is 0.719 against Georgia Bold's 0.699 and its p-descender/cap 0.316 against
// 0.313, while the alternatives miss by 20%+ on one or both. Gelasio sits
// behind it, metrically identical, for machines without Georgia. The old stack
// named "Playfair Display" second and never loaded it, so it was always
// rendering Georgia anyway — correct by accident. Body copy is Source Serif 4.
const TYPE = {
  serif: 'Georgia, "Gelasio", serif',
  sans: 'Manrope, "Segoe UI", sans-serif',
  bodySerif: '"Source Serif 4", Georgia, serif',
  gold: '#e8c987',
  goldDim: '#b8863f',
  text: '#f1e6cf',
  textDim: '#a99a7c',
  // Ink for type sitting inside a thrown field of light, where the panel is
  // the bright surface and the glyphs are where light is withheld.
  ink: '#1a1309',
  inkDim: '#6b5a3e',
};

// Canvas has no letter-spacing before fairly recent browsers, and this file
// has to run without one — drawn per-character instead so the kicker looks
// the same everywhere.
// o.face overrides the body face.
function drawKicker(ctx, text, x, y, size = 13, color = TYPE.goldDim, spacing = 0.16, o = {}) {
  ctx.save();
  ctx.font = `600 ${size}px ${o.face || TYPE.sans}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = color;
  let cx = x;
  for (const ch of text.toUpperCase()) {
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + size * spacing;
  }
  ctx.restore();
  return cx - x; // drawn width, so callers can centre or rule under it
}

function kickerWidth(ctx, text, size = 13, spacing = 0.16, face = TYPE.sans) {
  ctx.save();
  ctx.font = `600 ${size}px ${face}`;
  let w = 0;
  for (const ch of text.toUpperCase()) w += ctx.measureText(ch).width + size * spacing;
  ctx.restore();
  return w;
}

function goldRule(ctx, x, y, w, lw = 3, color = 'rgba(184,134,63,0.85)') {
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = lw;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.stroke();
  ctx.restore();
}

// ---------- canvas texture helper ----------

function makeTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

const textureLoader = new THREE.TextureLoader();
const birdLogoTex = textureLoader.load('./emperia-bird.png');
birdLogoTex.colorSpace = THREE.SRGBColorSpace;
const trademarkLogoTex = textureLoader.load('./emperia-trademark-logo.png');
trademarkLogoTex.colorSpace = THREE.SRGBColorSpace;

// Real photos supplied by Piyush, Phase 6 (2026-10-11/12) — a real, static
// cover-cropped photo drawn straight onto the panel's canvas for anyone in
// this map. Everyone else still gets the initials-avatar placeholder in
// drawPersonProjection below — no fabricated photo for anyone not in this map.
// Piyush (2026-10-12): the 3D spin/flip card built on top of this (front =
// portfolio, back = room photo, real rotating geometry) was reverted —
// repositioning the camera to fix its rotation math changed the framing
// margins for every person's text and photo, not just the 3 with two
// photos. Not worth that blast radius; back to the simple static photo
// that was already working for everyone.
// Replaced with a fresh portfolio-shot batch for all 7 team members
// (2027-01-01) — every name now uses its own dedicated portfolio photo.
// The files are pre-cropped on disk to a common head-and-chest framing, so
// the panel just fits the box to each image's own aspect and draws it whole.
// The earlier three-mode in-code cropping ('chest'/'full'/default) is gone
// with them: it existed only to re-frame uncropped source shots at draw time.
const PERSON_PHOTOS = {
  Piyush: { src: './team-photos/piyush-portfolio.jpg', focusY: 0.5 },
  Jain: { src: './team-photos/jain-portfolio.jpg', focusY: 0.5 },
  Govind: { src: './team-photos/govind-portfolio.jpg', focusY: 0.5 },
  Vaibhav: { src: './team-photos/vaibhav-portfolio.jpg', focusY: 0.5 },
  Ayush: { src: './team-photos/ayush-portfolio.jpg', focusY: 0.5 },
  Vansh: { src: './team-photos/vansh-portfolio.jpg', focusY: 0.5 },
  Yusuf: { src: './team-photos/yusuf-portfolio.jpg', focusY: 0.5 },
};
const personPhotoImages = {};
Object.entries(PERSON_PHOTOS).forEach(([name, { src }]) => {
  const img = new Image();
  // The panel may already be open (or get opened) before this finishes
  // loading — redraw if we're still looking at this exact person once it does.
  img.onload = () => {
    if (state.personProjection && state.personProjection.currentName === name) {
      showPersonProjection(name);
    }
  };
  img.src = src;
  personPhotoImages[name] = img;
});

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// Draws `img` into the x/y/w/h box fully covering it (no letterboxing),
// cropped around (focusX, focusY) in the source image's own [0,1] space —
// the canvas-context equivalent of CSS object-fit:cover with object-position.
function drawImageCover(ctx, img, x, y, w, h, focusX = 0.5, focusY = 0.5) {
  const scale = Math.max(w / img.width, h / img.height);
  const sw = w / scale, sh = h / scale;
  const sx = clamp(img.width * focusX - sw / 2, 0, img.width - sw);
  const sy = clamp(img.height * focusY - sh / 2, 0, img.height - sh);
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

// ---------- materials ----------

// PHASE 2 — procedural maps for the plinth exhibits.
// linear (non-colour) data map, for roughness channels
function makeDataTexture(w, h, draw) {
  const t = makeTexture(w, h, draw);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

// brushed stainless: fine directional streaks + a matching roughness break-up
const brushedTex = makeTexture(512, 512, (ctx, w, h) => {
  ctx.fillStyle = '#b6bcc1'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 2800; i++) {
    const y = Math.random() * h, len = 40 + Math.random() * 180;
    const a = 0.03 + Math.random() * 0.10;
    ctx.strokeStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(64,74,82,${a})`;
    ctx.lineWidth = 0.5 + Math.random() * 1.3;
    ctx.beginPath(); ctx.moveTo(Math.random() * w, y); ctx.lineTo(Math.random() * w + len, y); ctx.stroke();
  }
});
const brushedRoughTex = makeDataTexture(256, 256, (ctx, w, h) => {
  ctx.fillStyle = '#787878'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 1400; i++) {
    const y = Math.random() * h, a = 0.05 + Math.random() * 0.2;
    ctx.strokeStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.lineWidth = 0.6 + Math.random() * 1.6;
    ctx.beginPath(); ctx.moveTo(Math.random() * w, y); ctx.lineTo(Math.random() * w + 120, y); ctx.stroke();
  }
});

// dark speckled granite for the plinth body
const graniteTex = makeTexture(512, 512, (ctx, w, h) => {
  ctx.fillStyle = '#141416'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 9000; i++) {
    const x = Math.random() * w, y = Math.random() * h, r = 0.3 + Math.random() * 1.7, v = Math.random();
    ctx.fillStyle = v < 0.60 ? `rgba(58,58,64,${0.25 + Math.random() * 0.40})`
      : v < 0.90 ? `rgba(122,120,128,${0.14 + Math.random() * 0.30})`
      : `rgba(196,172,118,${0.10 + Math.random() * 0.28})`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
});

// mottled bronze
const bronzeTex = makeTexture(256, 256, (ctx, w, h) => {
  ctx.fillStyle = '#b08a4e'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 700; i++) {
    const x = Math.random() * w, y = Math.random() * h, r = 3 + Math.random() * 16;
    ctx.fillStyle = Math.random() < 0.5
      ? `rgba(214,180,118,${0.05 + Math.random() * 0.14})`
      : `rgba(112,80,38,${0.05 + Math.random() * 0.16})`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
});

// Subtle woven-fabric relief (Piyush, 2026-09-26 "materials" pass): a fine
// crosshatch of perpendicular "threads", used as roughnessMap + bumpMap only
// (no colour map) so it layers onto each garment's own flat colour instead
// of needing a separate colour-matched texture per outfit. Originally built
// for the sofa, which has since moved to leather (below) — now used for
// the sofa PEOPLE's clothes instead, per Piyush: "Give fabric finishing to
// the clothes of people."
const fabricWeaveTex = makeDataTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#d9d9d9'; ctx.fillRect(0, 0, w, h);
  const step = 4;
  for (let x = 0; x < w; x += step) {
    ctx.fillStyle = (x / step) % 2 === 0 ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.10)';
    ctx.fillRect(x, 0, step / 2, h);
  }
  for (let y = 0; y < h; y += step) {
    ctx.fillStyle = (y / step) % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(0, y, w, step / 2);
  }
});
fabricWeaveTex.wrapS = fabricWeaveTex.wrapT = THREE.RepeatWrapping;
fabricWeaveTex.repeat.set(40, 40);
// finer weave for close-up garments (clothes are viewed much closer than the
// sofa ever is), same recipe at a tighter repeat
const clothWeaveTex = fabricWeaveTex.clone();
clothWeaveTex.repeat.set(70, 70);

// ---------- Sprint 4: people and robot skins ----------
// The weave above is relief ONLY — roughness and bump, no colour — so every
// garment was still a mathematically uniform colour underneath, which is
// what kept them reading as flat fills at close range. This is the missing
// colour half: faint thread-level lightness variation, kept near white
// because MeshStandardMaterial.color MULTIPLIES the map, so anything darker
// would quietly dull all 18 outfits at once.
const clothColourTex = makeTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#f2f2f2'; ctx.fillRect(0, 0, w, h);
  const step = 4;
  for (let x = 0; x < w; x += step) {
    ctx.fillStyle = (x / step) % 2 === 0 ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(x, 0, step / 2, h);
  }
  for (let y = 0; y < h; y += step) {
    ctx.fillStyle = (y / step) % 2 === 0 ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.045)';
    ctx.fillRect(0, y, w, step / 2);
  }
  for (let i = 0; i < 2600; i++) {
    const a = 0.02 + Math.random() * 0.05;
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1.6, 1.6);
  }
});
clothColourTex.wrapS = clothColourTex.wrapT = THREE.RepeatWrapping;
clothColourTex.repeat.set(70, 70);

// Hair read as a moulded helmet: one flat colour at a uniform roughness, so
// it had no direction. Real hair is anisotropic — it carries a sheen band
// across the strand direction. These are strand streaks rather than noise,
// which is what gives it that.
const hairTex = makeTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#241a12'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 900; i++) {
    const x = Math.random() * w, a = 0.05 + Math.random() * 0.22;
    ctx.strokeStyle = Math.random() < 0.45 ? `rgba(120,96,66,${a})` : `rgba(0,0,0,${a})`;
    ctx.lineWidth = 0.5 + Math.random() * 1.3;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + (Math.random() - 0.5) * 14, h); ctx.stroke();
  }
});
hairTex.wrapS = hairTex.wrapT = THREE.RepeatWrapping;
hairTex.repeat.set(5, 3); // finer strands — 3x2 read as coarse stripes
const hairRoughTex = makeDataTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#d8d8d8'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 800; i++) {
    const x = Math.random() * w, a = 0.05 + Math.random() * 0.16;
    ctx.strokeStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.lineWidth = 0.6 + Math.random() * 1.8;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + (Math.random() - 0.5) * 14, h); ctx.stroke();
  }
});
hairRoughTex.wrapS = hairRoughTex.wrapT = THREE.RepeatWrapping;
hairRoughTex.repeat.copy(hairTex.repeat);

// Leather grain for the sofa. Follow-up (Piyush, 2026-09-26: "this looks
// like wood") — the first version's blotches were too big (18-55px) and too
// few (70) at a low tile repeat (2-3x across the whole sofa), plus 8 long
// bezier "crease" strokes — combined, that's almost exactly a wood-grain
// generator (a handful of big swirling dark clouds + streaks), not leather.
// Real leather mottling is much finer and lower-contrast than that relative
// to the piece size. Rebuilt: blotches shrunk 6-10x and their alpha halved,
// crease strokes removed entirely, and tiled much denser so many small
// blotches land across the sofa instead of a few big ones stretching across
// it.
function makeLeatherTex(w, h, base) {
  return makeTexture(w, h, (ctx, w, h) => {
    ctx.fillStyle = base; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 140; i++) {
      const x = Math.random() * w, y = Math.random() * h, r = 3 + Math.random() * 7;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, Math.random() < 0.5 ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.05)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = 0; i < 6000; i++) {
      const x = Math.random() * w, y = Math.random() * h, r = 0.3 + Math.random() * 0.7;
      ctx.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.045)';
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  });
}
// roughnessMap's channel MULTIPLIES the material's base roughness per pixel
// — this was filled mid-grey (~0.35 average), which was the real reason the
// sofa still looked shiny even after raising the base roughness above: 0.88
// x 0.35 =~ 0.31 effective, glossy regardless of the base number. Brightened
// close to white so the multiplication barely changes anything, leaving
// only the intended subtle grain variation.
const leatherRoughTex = makeDataTexture(256, 256, (ctx, w, h) => {
  ctx.fillStyle = '#e8e8e8'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 3000; i++) {
    const x = Math.random() * w, y = Math.random() * h, r = 0.5 + Math.random() * 1.2;
    const v = 205 + Math.random() * 50;
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
});
leatherRoughTex.wrapS = leatherRoughTex.wrapT = THREE.RepeatWrapping;
// same warm taupe family as the sofa's existing flat colours, just given
// leather's mottling/grain instead of switching to a stereotypical brown.
// Repeat raised 3x2/2x2 -> 10x6/8x6 so the (now much smaller) mottling
// tiles finely across the actual sofa surface instead of stretching a
// couple of texture repeats across the whole thing.
const sofaLeatherTex = makeLeatherTex(512, 512, '#a79a85');
sofaLeatherTex.wrapS = sofaLeatherTex.wrapT = THREE.RepeatWrapping;
sofaLeatherTex.repeat.set(10, 6);
leatherRoughTex.repeat.copy(sofaLeatherTex.repeat);
const cushionLeatherTex = makeLeatherTex(512, 512, '#998a72');
cushionLeatherTex.wrapS = cushionLeatherTex.wrapT = THREE.RepeatWrapping;
cushionLeatherTex.repeat.set(8, 6);
const cushionLeatherRoughTex = leatherRoughTex.clone();
cushionLeatherRoughTex.repeat.copy(cushionLeatherTex.repeat);

// Metals with metalness ~0.85 and no environment map render almost black —
// the brushed/bronze maps above simply cannot read without one. This builds a
// tiny procedural env map and is attached PER-MATERIAL below, not to
// scene.environment, so nothing outside the plinth changes appearance.
let roomEnvMap = null;
try {
  const envSrc = makeTexture(256, 128, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0.00, '#3a3226');
    g.addColorStop(0.34, '#cdbfa2');
    g.addColorStop(0.50, '#f0dcb4');
    g.addColorStop(0.66, '#8a7d66');
    g.addColorStop(1.00, '#2b2620');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,232,190,0.85)';
    ctx.fillRect(0, h * 0.40, w, h * 0.09);      // window band
    ctx.fillStyle = 'rgba(255,214,150,0.55)';
    for (let i = 0; i < 10; i++) ctx.fillRect(i * w / 10 + 6, h * 0.05, w / 22, h * 0.05); // ceiling lamps
  });
  envSrc.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  roomEnvMap = pmrem.fromEquirectangular(envSrc).texture;
  pmrem.dispose();
} catch (err) {
  console.warn('env map unavailable, metals will read flatter', err);
}

// Reference (Room/Front.jpeg, Angled.jpeg): warm cream polished marble laid
// as large mitred slabs with soft grey-gold veining and a glossy reflective
// finish. draws a marble canvas with real slab joint lines baked in — reused
// for the floor (large tiles) and, at a different repeat, the reception
// desk's marble cap/returns (small tiles) via marbleTexAt().
function makeMarbleTexture(w, h, tilesPerAxis, base, veinA, veinB, jointColor) {
  return makeTexture(w, h, (ctx, w, h) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 0.35;
    for (let i = 0; i < 30; i++) {
      ctx.strokeStyle = i % 3 === 0 ? veinA : veinB;
      ctx.lineWidth = Math.random() * 1.6 + 0.3;
      ctx.beginPath();
      const sx = Math.random() * w, sy = Math.random() * h;
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(
        sx + (Math.random() - 0.5) * 260, sy + (Math.random() - 0.5) * 260,
        sx + (Math.random() - 0.5) * 260, sy + (Math.random() - 0.5) * 260,
        sx + (Math.random() - 0.5) * 300, sy + (Math.random() - 0.5) * 300
      );
      ctx.stroke();
    }
    // finer secondary veining for depth, thinner + more numerous
    ctx.globalAlpha = 0.16;
    for (let i = 0; i < 40; i++) {
      ctx.strokeStyle = veinB;
      ctx.lineWidth = Math.random() * 0.8 + 0.2;
      ctx.beginPath();
      const sx = Math.random() * w, sy = Math.random() * h;
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(
        sx + (Math.random() - 0.5) * 140, sy + (Math.random() - 0.5) * 140,
        sx + (Math.random() - 0.5) * 140, sy + (Math.random() - 0.5) * 140,
        sx + (Math.random() - 0.5) * 160, sy + (Math.random() - 0.5) * 160
      );
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // large-format slab joints (mitred lines), per the reference's tile grid
    if (tilesPerAxis > 1) {
      ctx.strokeStyle = jointColor;
      ctx.lineWidth = Math.max(1, w / 340);
      for (let i = 1; i < tilesPerAxis; i++) {
        const x = (w / tilesPerAxis) * i;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        const y = (h / tilesPerAxis) * i;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      }
    }
  });
}
// mottled roughness break-up so the polish reads as real stone, not a flat mirror
function makeMarbleRoughTex(w, h) {
  return makeDataTexture(w, h, (ctx, w, h) => {
    ctx.fillStyle = '#3c3c3c'; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 3000; i++) {
      const x = Math.random() * w, y = Math.random() * h, r = 0.5 + Math.random() * 2.2;
      const v = 30 + Math.random() * 60;
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  });
}

const marbleTex = makeMarbleTexture(768, 768, 3, '#ece5d5', '#c9a86a', '#bdb2a0', 'rgba(201,168,106,0.35)');
marbleTex.wrapS = marbleTex.wrapT = THREE.RepeatWrapping;
marbleTex.repeat.set(ROOM.width / 4, ROOM.depth / 4);
const marbleRoughTex = makeMarbleRoughTex(256, 256);
marbleRoughTex.wrapS = marbleRoughTex.wrapT = THREE.RepeatWrapping;
marbleRoughTex.repeat.copy(marbleTex.repeat);

// same marble, retiled small for the reception desk's cap/returns/work
// surface — a fresh texture+canvas rather than cloning, so its repeat can
// differ from the floor's without the two drifting off each other's settings
const deskMarbleTex = makeMarbleTexture(512, 512, 2, '#f1ebdd', '#c9a86a', '#bdb2a0', 'rgba(201,168,106,0.5)');
deskMarbleTex.wrapS = deskMarbleTex.wrapT = THREE.RepeatWrapping;
deskMarbleTex.repeat.set(1.6, 0.7);
const deskMarbleRoughTex = makeMarbleRoughTex(256, 256);
deskMarbleRoughTex.wrapS = deskMarbleRoughTex.wrapT = THREE.RepeatWrapping;
deskMarbleRoughTex.repeat.copy(deskMarbleTex.repeat);

// ---------- wood textures ----------
// Directional grain streaks + occasional knots. Reused at different repeats:
// mid-brown for the front-wall wood panel, near-black walnut for the coffee
// tables and (per Angled.jpeg) the reception desk's front counter face.
function makeWoodTexture(w, h, base, dark, light) {
  return makeTexture(w, h, (ctx, w, h) => {
    ctx.fillStyle = base; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 240; i++) {
      let px = Math.random() * w;
      const wobble = 6 + Math.random() * 16;
      ctx.strokeStyle = Math.random() < 0.5 ? dark : light;
      ctx.globalAlpha = 0.05 + Math.random() * 0.13;
      ctx.lineWidth = 0.5 + Math.random() * 1.6;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      for (let y = 16; y <= h; y += 16) {
        px += (Math.random() - 0.5) * wobble;
        ctx.lineTo(px, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (let i = 0; i < 4; i++) {
      const kx = Math.random() * w, ky = Math.random() * h, r = 16 + Math.random() * 14;
      const rg = ctx.createRadialGradient(kx, ky, 1, kx, ky, r);
      rg.addColorStop(0, dark);
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rg;
      ctx.beginPath(); ctx.arc(kx, ky, r, 0, Math.PI * 2); ctx.fill();
    }
  });
}
function makeWoodRoughTex(w, h) {
  return makeDataTexture(w, h, (ctx, w, h) => {
    ctx.fillStyle = '#8c8c8c'; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 1000; i++) {
      let px = Math.random() * w;
      const a = 0.06 + Math.random() * 0.18;
      ctx.strokeStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
      ctx.lineWidth = 0.6 + Math.random() * 1.4;
      ctx.beginPath(); ctx.moveTo(px, 0);
      for (let y = 16; y <= h; y += 16) { px += (Math.random() - 0.5) * 10; ctx.lineTo(px, y); }
      ctx.stroke();
    }
  });
}
// mid-brown, for the front-wall panel — matches the old woodSlat colour (#4b3626)
const woodSlatTex = makeWoodTexture(512, 512, '#4b3626', '#2b1c12', '#6b4f37');
woodSlatTex.wrapS = woodSlatTex.wrapT = THREE.RepeatWrapping;
woodSlatTex.repeat.set(1.4, 1.4);
// near-black walnut, for coffee tables — matches the old woodTable colour (#2c2018)
const woodTableTex = makeWoodTexture(512, 512, '#2c2018', '#160f0a', '#3f2c1d');
woodTableTex.wrapS = woodTableTex.wrapT = THREE.RepeatWrapping;
woodTableTex.repeat.set(1.6, 1);
const woodRoughTex = makeWoodRoughTex(256, 256);
woodRoughTex.wrapS = woodRoughTex.wrapT = THREE.RepeatWrapping;
// same walnut, retiled for the reception desk's front counter face (Angled.jpeg)
const deskWoodTex = makeWoodTexture(512, 512, '#241a12', '#120b07', '#382519');
deskWoodTex.wrapS = deskWoodTex.wrapT = THREE.RepeatWrapping;
deskWoodTex.repeat.set(2.4, 1);
const deskWoodRoughTex = makeWoodRoughTex(256, 256);
deskWoodRoughTex.wrapS = deskWoodRoughTex.wrapT = THREE.RepeatWrapping;
deskWoodRoughTex.repeat.copy(deskWoodTex.repeat);

// ---------- false-ceiling texture ----------
// matte painted gypsum board: soft blotchy variation, no strong pattern — the
// tray steps/cove strips are already real geometry (buildShell), this just
// keeps the flat panels from reading as a solid flat colour up close
const ceilingTex = makeTexture(512, 512, (ctx, w, h) => {
  ctx.fillStyle = '#e6ddc9'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 2200; i++) {
    const x = Math.random() * w, y = Math.random() * h, r = 3 + Math.random() * 10;
    const v = Math.random();
    ctx.fillStyle = v < 0.5 ? `rgba(255,252,240,${0.03 + Math.random() * 0.05})` : `rgba(150,138,108,${0.03 + Math.random() * 0.05})`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
});
ceilingTex.wrapS = ceilingTex.wrapT = THREE.RepeatWrapping;
ceilingTex.repeat.set(ROOM.width / 2.2, ROOM.depth / 2.2);

// ---------- wall tile texture ----------
// Piyush (2026-09-25): "make the color of all walls same, and add tile
// effect... make even the wall that has the robot of same color as that of
// other walls" — one texture, one material, used on every solid wall
// including the entrance/robot-gallery wall's gap panel.
// Follow-up: "the tile on walls has exactly same texture of marble on
// floor... replace the wall tiles with marbles itself" — the previous two
// passes (a bespoke warm-stone texture, then a brightened/cooled one to
// fight the room's warm lighting) both invented their own palette instead
// of just reusing the floor's. This uses the EXACT SAME base/vein colours
// as marbleTex below (not just the same generator function) so the walls
// are, colour-for-colour, the floor's marble stood on end.
const wallTileTex = makeMarbleTexture(1024, 1024, 5, '#ece5d5', '#c9a86a', '#bdb2a0', 'rgba(201,168,106,0.35)');
wallTileTex.wrapS = wallTileTex.wrapT = THREE.RepeatWrapping;
// ~1.3m tiles, tuned off the longer side walls (depth) since those read
// bigger/more prominently than the front wall in most camera views — the
// front wall reuses the same material, so its tiles come out a bit
// narrower rather than perfectly square, an acceptable trade for one shared
// material instead of three near-identical ones
const WALL_TILE_SIZE = 1.3;
wallTileTex.repeat.set(ROOM.depth / WALL_TILE_SIZE, ROOM.height / WALL_TILE_SIZE);
// matching roughness break-up, same recipe as the floor's marbleRoughTex,
// so the wall polishes like real stone instead of a flat mirror
const wallTileRoughTex = makeMarbleRoughTex(256, 256);
wallTileRoughTex.wrapS = wallTileRoughTex.wrapT = THREE.RepeatWrapping;
wallTileRoughTex.repeat.copy(wallTileTex.repeat);

// Realistic skin texture (Piyush, 2026-09-26: "Give realistic texture to
// skin") — subtle warm/cool blotching (a crude stand-in for the colour
// variation real subsurface scattering gives skin) plus fine pore noise,
// instead of one flat colour across every figure.
// Piyush (2026-09-26): "most of characters need to be fair colored" — base
// tone lightened from the previous tan (#c98f6f) to a fair warm beige. This
// is the shared default for every figure (robot gallery + all 8 seated
// people) since none of them had a specified skin tone in the original
// brief; say if specific named people should be a different tone and I'll
// split this into per-person materials rather than guessing who.
// Softened (Piyush: the old blotching read as "dark patchy... pig meat", not
// skin) — far lower opacity/count on both the blotches and the pore noise,
// so the variation stays a subtle soft-fair undertone instead of mottling.
const skinTex = makeTexture(256, 256, (ctx, w, h) => {
  ctx.fillStyle = '#e8c3ab'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 24; i++) {
    const x = Math.random() * w, y = Math.random() * h, r = 20 + Math.random() * 45;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, Math.random() < 0.5 ? 'rgba(222,160,138,0.045)' : 'rgba(188,140,125,0.035)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  for (let i = 0; i < 3000; i++) {
    const x = Math.random() * w, y = Math.random() * h, r = 0.3 + Math.random() * 0.6;
    ctx.fillStyle = Math.random() < 0.5 ? 'rgba(120,80,70,0.025)' : 'rgba(255,230,215,0.02)';
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
});
skinTex.wrapS = skinTex.wrapT = THREE.RepeatWrapping;
skinTex.repeat.set(2, 2);
// Piyush: "Why is the character's skin so shiny... looks like hot dog" —
// same bug as the leather fix: this map's channel MULTIPLIES the material's
// base roughness, and it was filled mid-grey (~0.55 average) — 0.55 base x
// 0.55 map =~ 0.30 effective, glossy regardless of the base number.
// Brightened near-white so the multiplication barely moves the base value;
// base roughness raised too (0.55->0.78) for a proper matte skin finish.
const skinRoughTex = makeDataTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#e8e8e8'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 3000; i++) {
    const x = Math.random() * w, y = Math.random() * h, r = 0.4 + Math.random() * 0.8;
    const v = 205 + Math.random() * 50;
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
});
skinRoughTex.wrapS = skinRoughTex.wrapT = THREE.RepeatWrapping;
skinRoughTex.repeat.copy(skinTex.repeat);

// ---------- rug + pot (Sprint 3: non-living items) ----------
// Both were flat untextured colours, which is what made them read as painted
// cardboard next to the floor and desk that got real materials in Phase 2.
// The rug is a woven pile: a warp/weft checker at thread scale, then enough
// mottle that the regular grid never shows through as a pattern up close.
const rugTex = makeTexture(256, 256, (ctx, w, h) => {
  ctx.fillStyle = '#cbbfa5'; ctx.fillRect(0, 0, w, h);
  const cell = 6;
  for (let y = 0; y < h; y += cell) {
    for (let x = 0; x < w; x += cell) {
      // Low contrast on purpose: at the first attempt's 0.055/0.07 the
      // checker stopped reading as weave and started reading as graph paper.
      ctx.fillStyle = ((x / cell) + (y / cell)) % 2 === 0 ? 'rgba(255,255,255,0.028)' : 'rgba(0,0,0,0.038)';
      ctx.fillRect(x, y, cell, cell);
    }
  }
  for (let i = 0; i < 6000; i++) {
    const a = 0.02 + Math.random() * 0.05;
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(255,250,235,${a})` : `rgba(44,34,20,${a})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1.7, 1.7);
  }
});
rugTex.wrapS = rugTex.wrapT = THREE.RepeatWrapping;
rugTex.repeat.set(14, 7);
// Kept BRIGHT on purpose. roughnessMap multiplies the base, so a mid-grey
// map would quietly gloss a rug that is meant to be the most matte surface
// in the room — the same trap the leather and skin maps fell into.
const rugRoughTex = makeDataTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#dcdcdc'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 4000; i++) {
    const a = 0.05 + Math.random() * 0.14;
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  }
});
rugRoughTex.wrapS = rugRoughTex.wrapT = THREE.RepeatWrapping;
rugRoughTex.repeat.copy(rugTex.repeat);

// Pot: thrown ceramic. Horizontal wheel rings plus glaze speckle, which is
// what stops a cylinder reading as a black plastic bucket in close-up.
const potTex = makeTexture(128, 256, (ctx, w, h) => {
  ctx.fillStyle = '#3a332b'; ctx.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 3 + Math.random() * 5) {
    ctx.fillStyle = Math.random() < 0.5 ? 'rgba(255,245,230,0.055)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(0, y, w, 1 + Math.random() * 1.6);
  }
  for (let i = 0; i < 2400; i++) {
    const a = 0.03 + Math.random() * 0.08;
    ctx.fillStyle = Math.random() < 0.6 ? `rgba(206,196,176,${a})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1.4, 1.4);
  }
});
const potRoughTex = makeDataTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#c8c8c8'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 2000; i++) {
    const a = 0.05 + Math.random() * 0.16;
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  }
});

// ---------- remaining non-living items (Sprint 3, second pass) ----------
// One shared fine-grain roughness map for the surfaces that were still flat
// untextured colour: lacquer, moulded plastic and matte casework. A single
// uniform roughness value is what makes a surface read as a rendering rather
// than an object, because nothing real is uniformly rough. Kept BRIGHT for
// the same reason as the rug's: roughnessMap MULTIPLIES the base, so a
// mid-grey map silently glosses whatever it is applied to.
const fineGrainRoughTex = makeDataTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#d2d2d2'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 4500; i++) {
    const a = 0.04 + Math.random() * 0.13;
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5);
  }
});
fineGrainRoughTex.wrapS = fineGrainRoughTex.wrapT = THREE.RepeatWrapping;
fineGrainRoughTex.repeat.set(3, 3);

// Hourglass sand: individual grains, catching light at different angles.
const sandTex = makeTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#d9b878'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 5200; i++) {
    const a = 0.08 + Math.random() * 0.22;
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(255,243,214,${a})` : `rgba(122,86,40,${a})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1.3, 1.3);
  }
});
sandTex.wrapS = sandTex.wrapT = THREE.RepeatWrapping;
sandTex.repeat.set(2, 2);
const sandRoughTex = makeDataTexture(128, 128, (ctx, w, h) => {
  ctx.fillStyle = '#e4e4e4'; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 4000; i++) {
    const a = 0.06 + Math.random() * 0.2;
    ctx.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(Math.random() * w, Math.random() * h, 1.4, 1.4);
  }
});
sandRoughTex.wrapS = sandRoughTex.wrapT = THREE.RepeatWrapping;
sandRoughTex.repeat.copy(sandTex.repeat);

const mat = {
  // glossier + envMap for the wet-look polished-stone reflections in the
  // reference photos; roughnessMap breaks up the polish so it reads as real
  // stone rather than a flat mirror
  floor: new THREE.MeshStandardMaterial({ map: marbleTex, roughnessMap: marbleRoughTex, roughness: 0.10, metalness: 0.05, envMap: roomEnvMap, envMapIntensity: 0.4 }),
  ceiling: new THREE.MeshStandardMaterial({ map: ceilingTex, roughness: 0.95 }),
  // Same material recipe as mat.floor (roughnessMap + envMap), not a matte
  // plaster finish — Piyush wants this to read as the floor's marble stood
  // up, gloss included, not a separate flatter wall material.
  wallPlaster: new THREE.MeshStandardMaterial({ map: wallTileTex, roughnessMap: wallTileRoughTex, roughness: 0.16, metalness: 0.05, envMap: roomEnvMap, envMapIntensity: 0.35 }),
  wallDark: new THREE.MeshStandardMaterial({ color: 0x1c1712, roughnessMap: fineGrainRoughTex, roughness: 0.68, metalness: 0.1, envMap: roomEnvMap, envMapIntensity: 0.2 }),
  woodSlat: new THREE.MeshStandardMaterial({ map: woodSlatTex, roughnessMap: woodRoughTex, roughness: 0.5, metalness: 0.04 }),
  // Base raised 0.28 -> 0.34 so the map's ~0.82 average multiplies back to
  // roughly the original sheen; the point is the VARIATION, not a shinier
  // or duller gold. A perfectly uniform specular is what made the trim
  // read as a shader rather than as metal.
  gold: new THREE.MeshStandardMaterial({ color: GOLD, metalness: 0.9, roughnessMap: fineGrainRoughTex, roughness: 0.34, envMap: roomEnvMap, envMapIntensity: 0.9 }),
  goldEmissive: new THREE.MeshStandardMaterial({ color: 0xffe3ad, emissive: GOLD_EMISSIVE, emissiveIntensity: 1.4, roughness: 0.4 }),
  // separate clone for the ceiling cove strips ONLY (Phase 3) — goldEmissive
  // above is shared by every other gold accent in the room (gate trim, desk
  // LEDs, UGV badges, plinth trim, plaque); animating it directly would pulse
  // all of those too, so the cove strips get their own material to breathe.
  coveGlow: new THREE.MeshStandardMaterial({ color: 0xffe3ad, emissive: GOLD_EMISSIVE, emissiveIntensity: 1.4, roughness: 0.4 }),
  // Phase 3 plinth menu's "LED strips" appliance — floorLedLoop/ledStrip/
  // ledArcStrip point here (desk trim, plinth edge), NOT goldEmissive, so
  // toggling/RGB-cycling strips leaves decorative gold accents (gate trim,
  // badges, plaques) untouched. Same isolation reasoning as coveGlow above.
  ledStripGlow: new THREE.MeshStandardMaterial({ color: 0xffe3ad, emissive: GOLD_EMISSIVE, emissiveIntensity: 1.4, roughness: 0.4 }),
  // Ceiling downlight lens — MeshBasicMaterial (unlit) so it always reads as
  // "lit" regardless of scene lighting; the Phase 3 "LED bulbs" appliance
  // darkens this directly to represent the fixture being off.
  lampLens: new THREE.MeshBasicMaterial({ color: 0xffe6bd }),
  // envMap added for real reflections (Piyush, 2026-09-26) — a clear/tinted
  // glass with no reflection at all reads as flat regardless of opacity
  glass: new THREE.MeshPhysicalMaterial({ color: 0xcfe3ea, transparent: true, opacity: 0.22, roughness: 0.05, envMap: roomEnvMap, envMapIntensity: 0.6 }),
  // brushed-black-metal sheen (roughnessMap only, no colour map, so the
  // existing dark tint is untouched) — was flat, per Piyush's "material
  // brushings" ask
  mullion: new THREE.MeshStandardMaterial({ color: 0x14100c, roughness: 0.5, metalness: 0.4, roughnessMap: brushedRoughTex, envMap: roomEnvMap, envMapIntensity: 0.5 }),
  curtain: new THREE.MeshStandardMaterial({ color: 0xf3ede0, transparent: true, opacity: 0.5, side: THREE.DoubleSide, roughness: 0.9 }),
  // fabric weave (roughnessMap + bumpMap only, colour unchanged) — was a
  // flat colour with zero cloth texture
  // leather, per Piyush (2026-09-26) — colour map carries the grain/
  // mottling, roughnessMap breaks up the sheen so it doesn't read as a flat
  // mirror, lower base roughness than the old cloth (leather is glossier)
  // Piyush (2026-09-26): "Tanned leather doesn't have shiny appearance" —
  // roughness 0.5 + envMap was reading as patent/polished leather (bright
  // hard specular streaks along every edge). Tanned leather is matte;
  // roughness raised to 0.88 and the envMap dropped entirely, same as the
  // old cloth material's finish, just with the leather colour/grain map.
  sofa: new THREE.MeshStandardMaterial({ map: sofaLeatherTex, roughnessMap: leatherRoughTex, roughness: 0.88 }),
  cushion: new THREE.MeshStandardMaterial({ map: cushionLeatherTex, roughnessMap: cushionLeatherRoughTex, roughness: 0.88 }),
  rug: new THREE.MeshStandardMaterial({ map: rugTex, roughnessMap: rugRoughTex, roughness: 1 }),
  woodTable: new THREE.MeshStandardMaterial({ map: woodTableTex, roughnessMap: woodRoughTex, roughness: 0.8, metalness: 0.04 }),
  plinth: new THREE.MeshStandardMaterial({ map: graniteTex, roughness: 0.26, metalness: 0.35, envMap: roomEnvMap, envMapIntensity: 0.7 }),
  armMetal: new THREE.MeshStandardMaterial({ map: brushedTex, roughnessMap: brushedRoughTex, metalness: 0.85, roughness: 0.34, envMap: roomEnvMap, envMapIntensity: 1.0 }),
  // matte black joint/actuator housings, contrasted against the brushed
  // armMetal limb segments — real industrial arms (KUKA/UR-style) almost
  // always pair bright metal links with dark plastic joint housings; the
  // robotic arm's joints/gripper use this now instead of also being
  // armMetal, per Piyush's "make it realistic" (2026-09-26)
  armJoint: new THREE.MeshStandardMaterial({ color: 0x16161a, roughness: 0.45, metalness: 0.3, roughnessMap: brushedRoughTex, envMap: roomEnvMap, envMapIntensity: 0.5 }),
  // Gripper claw — Piyush (2026-09-27): "Do not make the claws rubbery.
  // They should be solid... ABS plastic material." Previously the last claw
  // segment used a soft rubber pad (high roughness, no sheen) while the
  // rest used armJoint's metal (metalness 0.3 + brushed texture) — neither
  // reads as solid injection-molded plastic. One uniform material for the
  // whole claw now: metalness 0 (plastic, not metal), no brushed texture,
  // roughness in the semi-gloss range actual ABS has (not rubber-matte,
  // not metal-polished), and a light envMap so it still picks up room
  // reflections the way real glossy plastic does, just far less than metal.
  clawPlastic: new THREE.MeshStandardMaterial({ color: 0x1a1a1e, roughnessMap: fineGrainRoughTex, roughness: 0.62, metalness: 0, envMap: roomEnvMap, envMapIntensity: 0.25 }),
  bronze: new THREE.MeshStandardMaterial({ map: bronzeTex, metalness: 0.8, roughness: 0.35, envMap: roomEnvMap, envMapIntensity: 0.9 }),
  // hourglass sand — warm, matte, no metalness/env reflection at all (the
  // opposite treatment of everything else on the plinth, which is deliberate:
  // sand shouldn't read as another polished surface)
  sand: new THREE.MeshStandardMaterial({ map: sandTex, roughnessMap: sandRoughTex, roughness: 1 }),
  leaf: new THREE.MeshStandardMaterial({ color: 0x3f6b3f, roughness: 0.85 }),
  // Blades are single-surface ribbons with no thickness, so they need
  // DoubleSide or they vanish from behind. Kept separate from mat.leaf, which
  // is still on the solid niche-shelf foliage.
  calatheaLeaf: new THREE.MeshStandardMaterial({ color: 0x33603a, roughness: 0.74, side: THREE.DoubleSide }),
  pot: new THREE.MeshStandardMaterial({ map: potTex, roughnessMap: potRoughTex, roughness: 0.85, envMap: roomEnvMap, envMapIntensity: 0.22 }),
  // Angled.jpeg: white/cream veined marble cap + returns + work surface,
  // dark walnut front counter face
  deskMarble: new THREE.MeshStandardMaterial({ map: deskMarbleTex, roughnessMap: deskMarbleRoughTex, roughness: 0.12, metalness: 0.05, envMap: roomEnvMap, envMapIntensity: 0.35 }),
  deskWood: new THREE.MeshStandardMaterial({ map: deskWoodTex, roughnessMap: deskWoodRoughTex, roughness: 0.4, metalness: 0.04 }),
  deskDark: new THREE.MeshStandardMaterial({ color: 0x2a2018, roughnessMap: fineGrainRoughTex, roughness: 0.66, metalness: 0.08, envMap: roomEnvMap, envMapIntensity: 0.2 }),
  // brushed-metal sheen, same reasoning as mullion above — this is the most
  // widely reused "dark metal/plastic" material in the room (chair frames,
  // monitor stands, AC vent, UGV dock), so it benefits the most
  chairDark: new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.6, metalness: 0.2, roughnessMap: brushedRoughTex, envMap: roomEnvMap, envMapIntensity: 0.4 }),
  blazer: new THREE.MeshStandardMaterial({ color: 0x18181c, roughness: 0.7 }),
  shirt: new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.7 }),
  dressWhite: new THREE.MeshStandardMaterial({ color: 0xf6f4ef, roughness: 0.68 }),
  skin: new THREE.MeshStandardMaterial({ map: skinTex, roughnessMap: skinRoughTex, roughness: 0.90, bumpMap: skinRoughTex, bumpScale: 0.0028 }),
  // Piyush (2026-09-26): "everyone is fair except ayush and jain. Make them
  // 60% tanned than others." Reuses the same skinTex/skinRoughTex (so the
  // mottling/pore detail is identical) rather than a whole new texture —
  // MeshStandardMaterial.color multiplies the map, so a tint darkens it
  // without needing a second canvas. Tint = 60%-toward-the-old-tan-tone
  // (#c98f6f, this room's tan before the fair-skin change) divided by the
  // fair base (#e0b499) component-wise, so "60% tanned" is an actual
  // computed blend, not eyeballed.
  skinTan: new THREE.MeshStandardMaterial({ map: skinTex, roughnessMap: skinRoughTex, roughness: 0.90, bumpMap: skinRoughTex, bumpScale: 0.0028, color: 0xefe0d5 }),
  // Phase 5 (Piyush, 2026-09-28): individual complexions beyond the fair/tan
  // split above. Same convention as skinTan's tint (a computed blend toward
  // the old tan tone, not eyeballed) at two different strengths: wheatish is
  // a lighter 40% blend (Vaibhav, Piyush), dark is a stronger blend that
  // goes past skinTan's own 60% (Ayush, Jain — "darker" than the existing tan).
  skinWheatish: new THREE.MeshStandardMaterial({ map: skinTex, roughnessMap: skinRoughTex, roughness: 0.90, bumpMap: skinRoughTex, bumpScale: 0.0028, color: 0xf5eae3 }),
  skinDark: new THREE.MeshStandardMaterial({ map: skinTex, roughnessMap: skinRoughTex, roughness: 0.78, color: 0xddbba4 }),
  lips: new THREE.MeshStandardMaterial({ color: 0xa8695c, roughnessMap: skinRoughTex, roughness: 0.80, envMap: roomEnvMap, envMapIntensity: 0.08 }),
  // Wet, not matte. Sharing mat.chairDark (office-furniture roughness 0.6)
  // made every eye a flat painted dot with no catchlight.
  brow: new THREE.MeshStandardMaterial({ color: 0x1d1510, roughness: 0.82 }),
  eye: new THREE.MeshStandardMaterial({ color: 0x241a13, roughness: 0.17, metalness: 0.0, envMap: roomEnvMap, envMapIntensity: 0.8 }),
  // 0.82 x the map's ~0.85 average = ~0.70 effective. Piyush: "the hair are
  // too shiny. They make them look like dolls."
  hair: new THREE.MeshStandardMaterial({ map: hairTex, roughnessMap: hairRoughTex, roughness: 0.82, envMap: roomEnvMap, envMapIntensity: 0.12 }),
  monitorBody: new THREE.MeshStandardMaterial({ color: 0xc9cace, roughnessMap: brushedRoughTex, roughness: 0.62, metalness: 0.62, envMap: roomEnvMap, envMapIntensity: 0.75 }),
  monitorScreen: new THREE.MeshStandardMaterial({ color: 0x0b1220, roughness: 0.12, metalness: 0.5, envMap: roomEnvMap, envMapIntensity: 0.85 }),
  // sofa-people clothing
  greyVest: new THREE.MeshStandardMaterial({ color: 0x8d9096, roughness: 0.85 }),
  navyPants: new THREE.MeshStandardMaterial({ color: 0x1d2a4a, roughness: 0.8 }),
  blackWear: new THREE.MeshStandardMaterial({ color: 0x181818, roughness: 0.8 }),
  whiteTee: new THREE.MeshStandardMaterial({ color: 0xf0ede4, roughness: 0.75 }),
  blueJeans: new THREE.MeshStandardMaterial({ color: 0x2f4a7a, roughness: 0.75 }),
  blueTee: new THREE.MeshStandardMaterial({ color: 0x2f6fae, roughness: 0.75 }),
  pajama: new THREE.MeshStandardMaterial({ color: 0x9aa3ad, roughness: 0.85 }),
  neutralShorts: new THREE.MeshStandardMaterial({ color: 0x4a4640, roughness: 0.85 }),
  // Govind / Ayush / Vansh outfits — Piyush asked for three distinct
  // t-shirt + shorts combinations (this closed the long-standing Open Item
  // where their colours were unspecified and sat on a neutral placeholder).
  rustTee: new THREE.MeshStandardMaterial({ color: 0x9d4a32, roughness: 0.78 }),
  khakiShorts: new THREE.MeshStandardMaterial({ color: 0xa8946d, roughness: 0.84 }),
  oliveTee: new THREE.MeshStandardMaterial({ color: 0x5f6b3a, roughness: 0.78 }),
  charcoalShorts: new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.84 }),
  stoneShorts: new THREE.MeshStandardMaterial({ color: 0x8a8578, roughness: 0.84 }),
  // sofa-people props
  pcbGreen: new THREE.MeshStandardMaterial({ color: 0x1c4d2e, roughness: 0.5 }),
  multimeterBody: new THREE.MeshStandardMaterial({ color: 0xd8a13c, roughness: 0.5 }),
  paper: new THREE.MeshStandardMaterial({ color: 0xf2efe6, roughness: 0.9 }),
  // placeholder for characters whose outfit colour wasn't specified —
  // deliberately neutral/generic so it reads as "needs real info" in Phase 2
  neutralTee: new THREE.MeshStandardMaterial({ color: 0x6b6459, roughness: 0.8 }),
  neutralPants: new THREE.MeshStandardMaterial({ color: 0x3c382f, roughness: 0.8 }),
};

// Fabric finish for the sofa people's clothes (Piyush, 2026-09-26: "Give
// fabric finishing to the clothes of people") — every garment material gets
// the woven-cloth roughness/bump variation, colour untouched, rather than
// hand-editing each of the ~19 outfit materials above individually.
['blazer', 'shirt', 'dressWhite', 'greyVest', 'navyPants', 'blackWear', 'whiteTee',
  'blueJeans', 'blueTee', 'pajama', 'neutralShorts', 'rustTee', 'khakiShorts',
  'oliveTee', 'charcoalShorts', 'stoneShorts', 'neutralTee', 'neutralPants',
].forEach(key => {
  mat[key].map = clothColourTex;
  mat[key].roughnessMap = clothWeaveTex;
  mat[key].bumpMap = clothWeaveTex;
  mat[key].bumpScale = 0.0004;
  mat[key].needsUpdate = true;
});

// ---------- generic helpers ----------

// PHASE 2 — rounded/bevelled box.
// three's RoundedBoxGeometry lives in the addons bundle, which we don't ship,
// so this builds one from an extruded rounded rectangle. The result is scaled
// to fit EXACTLY w x h x d, which is the whole point: bevelling only removes
// material from the corners and never adds any, so every clearance verified
// during Phase 1 still holds by construction and nothing can start clipping.
const _rboxCache = new Map();
function roundedBoxGeo(w, h, d, r = 0.03) {
  const key = `${w.toFixed(4)}|${h.toFixed(4)}|${d.toFixed(4)}|${r.toFixed(4)}`;
  const hit = _rboxCache.get(key);
  if (hit) return hit;

  const lim = Math.min(w, h, d) / 2 - 0.002;
  const bev = Math.max(0.004, Math.min(r, lim));
  const sw = Math.max(0.01, w - 2 * bev), sd = Math.max(0.01, d - 2 * bev);
  const cr = Math.max(0.002, Math.min(r, sw / 2 - 0.002, sd / 2 - 0.002));

  const s = new THREE.Shape();
  const x0 = -sw / 2, x1 = sw / 2, y0 = -sd / 2, y1 = sd / 2;
  s.moveTo(x0 + cr, y0);
  s.lineTo(x1 - cr, y0); s.quadraticCurveTo(x1, y0, x1, y0 + cr);
  s.lineTo(x1, y1 - cr); s.quadraticCurveTo(x1, y1, x1 - cr, y1);
  s.lineTo(x0 + cr, y1); s.quadraticCurveTo(x0, y1, x0, y1 - cr);
  s.lineTo(x0, y0 + cr); s.quadraticCurveTo(x0, y0, x0 + cr, y0);

  // PHASE 2 finishing pass: curveSegments/bevelSegments raised again
  // (2026-09-26: "add more polygons") to 9/5 (was 4->7/2->4 last round).
  // Safe to bump freely — the translate+scale below forces the result to
  // the exact w x h x d footprint regardless of segment count, so no
  // clearance verified earlier moves.
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: Math.max(0.01, h - 2 * bev), bevelEnabled: true,
    bevelThickness: bev, bevelSize: bev, bevelSegments: 5, curveSegments: 9,
  });
  geo.rotateX(-Math.PI / 2);          // extrusion axis -> Y
  geo.computeBoundingBox();
  const c = geo.boundingBox.getCenter(new THREE.Vector3());
  geo.translate(-c.x, -c.y, -c.z);    // centre on the origin like BoxGeometry
  geo.computeBoundingBox();
  const sz = geo.boundingBox.getSize(new THREE.Vector3());
  geo.scale(w / sz.x, h / sz.y, d / sz.z); // force the exact footprint
  geo.computeVertexNormals();
  _rboxCache.set(key, geo);
  return geo;
}

// scene-level rounded box, mirroring box()
function rbox(w, h, d, material, x, y, z, ry = 0, r = 0.03) {
  const m = new THREE.Mesh(roundedBoxGeo(w, h, d, r), material);
  m.position.set(x, y, z);
  m.rotation.y = ry;
  scene.add(m);
  return m;
}

// A stuffed cushion, not a bevelled box (Piyush, Sprint 3: "I see squares and
// polygons at edges and corners of pillows"). roundedBoxGeo softens the
// corners but keeps FLAT FACES joined by DEAD-STRAIGHT EDGES, and no amount
// of extra bevel segments changes that — more segments only smooth the
// corner, they cannot curve a face that is planar by construction. A
// superellipsoid has no flat face and no straight edge anywhere: the entire
// surface is one continuous curve, which is what a filled cushion is.
//   squareness -> 0 approaches a box, 1 is a plain ellipsoid; 0.4-0.5 reads
//   as upholstery. At the equator it still reaches the full w x d, so
//   cushions keep meeting their neighbours; it only draws in toward the top
//   and bottom, exactly where a real cushion does.
// Scaled to exactly w x h x d like roundedBoxGeo, so it stays inside the
// blockout volume every Phase 1 clearance was verified against.
const _pillowCache = new Map();
function pillowGeo(w, h, d, squareness = 0.44, seg = 22) {
  const key = `${w.toFixed(4)}|${h.toFixed(4)}|${d.toFixed(4)}|${squareness}|${seg}`;
  const hit = _pillowCache.get(key);
  if (hit) return hit;
  const pw = (v, n, fn) => { const t = fn(v); return Math.sign(t) * Math.pow(Math.abs(t), n); };
  const A = w / 2, B = h / 2, C = d / 2, n = squareness;
  const rows = seg, cols = seg * 2;
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= rows; i++) {
    const u = -Math.PI / 2 + (Math.PI * i) / rows;
    const cu = pw(u, n, Math.cos), su = pw(u, n, Math.sin);
    for (let j = 0; j <= cols; j++) {
      const v = -Math.PI + (2 * Math.PI * j) / cols;
      pos.push(A * cu * pw(v, n, Math.cos), B * su, C * cu * pw(v, n, Math.sin));
      uv.push(j / cols, i / rows);
    }
  }
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const a = i * (cols + 1) + j, b = a + cols + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  _pillowCache.set(key, geo);
  return geo;
}

// One continuous upholstered slab over an arbitrary footprint: rounded in
// plan, bevelled along its top and bottom edges. This exists because a
// sectional built as separate abutting pieces always shows its joins — and
// once those pieces became superellipsoids, which draw in at their ends,
// every join opened into a visible notch (Piyush: "it appears broken on the
// side sofas").
// `pts` is the footprint in XZ and must ALREADY be inset by `bevel`:
// ExtrudeGeometry grows a shape outward by bevelSize, and roundedBoxGeo's
// trick of scaling back to an exact box cannot be reused here without
// distorting a non-rectangular footprint. Shape Y becomes world -Z after the
// rotate below, which is why callers negate Z.
function softSlabGeo(pts, height, bevel, cornerR) {
  const n = pts.length;
  const shape = new THREE.Shape();
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i + n - 1) % n], cur = pts[i], next = pts[(i + 1) % n];
    const dP = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) || 1;
    const dN = Math.hypot(next[0] - cur[0], next[1] - cur[1]) || 1;
    const a = lerp(cur, prev, Math.min(cornerR, dP * 0.45) / dP);
    const b = lerp(cur, next, Math.min(cornerR, dN * 0.45) / dN);
    if (i === 0) shape.moveTo(a[0], a[1]); else shape.lineTo(a[0], a[1]);
    shape.quadraticCurveTo(cur[0], cur[1], b[0], b[1]);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.01, height - 2 * bevel), bevelEnabled: true,
    // Generous, because this slab is metres across: at 6/8 the bevel banded
    // visibly along the seat front and the plan corners stepped (Piyush:
    // "I still see low polyies for back sofa"). It is a single mesh over a
    // simple 8-corner footprint, so the extra segments are nearly free.
    bevelThickness: bevel, bevelSize: bevel, bevelSegments: 12, curveSegments: 20,
  });
  geo.rotateX(-Math.PI / 2);
  geo.computeBoundingBox();
  // Y only — X and Z stay absolute, since the footprint is given in world
  // coordinates and the mesh is placed at x=0, z=0.
  geo.translate(0, -geo.boundingBox.getCenter(new THREE.Vector3()).y, 0);
  geo.computeVertexNormals();
  return geo;
}

function softSlab(pts, height, bevel, cornerR, material, y) {
  const m = new THREE.Mesh(softSlabGeo(pts, height, bevel, cornerR), material);
  m.position.set(0, y, 0);
  scene.add(m);
  return m;
}

function pillow(w, h, d, material, x, y, z, ry = 0, squareness = 0.44) {
  const m = new THREE.Mesh(pillowGeo(w, h, d, squareness), material);
  m.position.set(x, y, z);
  m.rotation.y = ry;
  scene.add(m);
  return m;
}

// group-level rounded box, mirroring addTo()
function rAddTo(parent, w, h, d, material, x = 0, y = 0, z = 0, r = 0.03, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(roundedBoxGeo(w, h, d, r), material);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

// Extrude a flat (X,Z) footprint shape upward into a solid of the given
// height. Shapes are authored in world X/Z directly (see the Z() helper
// below on the call site) — ExtrudeGeometry extrudes in its own Z, and
// rotateX(-PI/2) maps that extrusion axis onto world +Y (so the mesh
// spans world Y from 0 to `height` — position.y = the band's own base,
// not its centre, unlike rAddTo/rbox).
function extrudeFlat(shape, height, material) {
  const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 16 });
  geo.rotateX(-Math.PI / 2);
  return new THREE.Mesh(geo, material);
}

// One rounded OUTER corner of the reception desk (Piyush, 2026-09-26: "Build
// the reception desk's curve as in reference"). This is a SOLID wedge, not
// a hole-based shape — it fills the gap between where a flat front panel
// ends (at outerX-r) and where a flat side return ends (at outerZFront-r),
// using the exact same "quadraticCurveTo with the control point AT the
// sharp corner" technique roundedBoxGeo already uses elsewhere in this file
// (proven to approximate a circular fillet well at this scale). Critically,
// the fillet is INSET from the original sharp corner (outerX, outerZFront)
// — like every rounded-rectangle corner, it can only ever remove material
// from the corner, never add beyond it — so the desk's outer footprint
// never grows past what every earlier verification pass (floor LED loop,
// receptionist clearance) already checked. `innerX`/`innerZFront` are the
// UNCHANGED interior boundary (the receptionist-facing inner face) — the
// wedge is solid between the curve and that fixed interior corner, which is
// why the corner reads as chunkier than the thin straight edges, matching
// the reference's substantial rounded-corner look.
function deskCornerShape(side, outerX, outerZFront, r, innerX, innerZFront) {
  const Zc = (worldZ) => -worldZ; // shape-local Y = -(world Z) under rotateX(-PI/2)
  const flatHalf = outerX - r, flatSideZ = outerZFront - r;
  const shape = new THREE.Shape();
  shape.moveTo(side * flatHalf, Zc(innerZFront));
  shape.lineTo(side * flatHalf, Zc(outerZFront));
  shape.quadraticCurveTo(side * outerX, Zc(outerZFront), side * outerX, Zc(flatSideZ));
  shape.lineTo(side * innerX, Zc(flatSideZ));
  shape.lineTo(side * innerX, Zc(innerZFront));
  shape.closePath();
  return shape;
}

function box(w, h, d, material, x, y, z, ry = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  m.rotation.y = ry;
  scene.add(m);
  return m;
}

function addTo(parent, geo, material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

// Phase 14 / Sprint 2 (Piyush, 2026-12-31): the old potPlant — a pot plus
// five IcosahedronGeometry blobs — is gone. It read as generic shrubbery, and
// Piyush asked for two named species: ferns flanking the entry gate, calathea
// at the back window. Both are built from the blade primitive below.
//
// mergeGeometries lives in three's addons bundle, which this project does not
// ship, so this is a minimal stand-in. Everything a plant draws collapses into
// ONE geometry, which matters here: a fern is 11 fronds and a calathea is 9
// leaves plus 9 petioles, so built naively each plant would cost 10-20 draw
// calls against a scene already measured at 852. This keeps each to 2.
// Every input must be indexed and carry position/normal/uv.
function mergeGeos(geos) {
  let vCount = 0, iCount = 0;
  geos.forEach(g => { vCount += g.attributes.position.count; iCount += g.index.count; });
  const pos = new Float32Array(vCount * 3), nor = new Float32Array(vCount * 3), uv = new Float32Array(vCount * 2);
  const idx = new Uint32Array(iCount);
  let vo = 0, io = 0;
  geos.forEach(g => {
    pos.set(g.attributes.position.array, vo * 3);
    nor.set(g.attributes.normal.array, vo * 3);
    uv.set(g.attributes.uv.array, vo * 2);
    const gi = g.index.array;
    for (let i = 0; i < gi.length; i++) idx[io + i] = gi[i] + vo;
    io += gi.length; vo += g.attributes.position.count;
    g.dispose();
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

// One leaf or frond: a ribbon swept along a quadratic Bezier spine that rises,
// reaches outward and droops under its own weight, with its half-width given
// by widthAt(t) — which is what distinguishes a serrated fern frond from a
// broad calathea oval. Built at the origin with the base at (0,0,0) and the
// spine in the XY plane, so callers position it with geometry transforms and
// hand the result straight to mergeGeos.
// The blade's surface spans the spine direction crossed with Z, which means a
// vertical blade faces outward and a drooping one faces down, exactly as real
// foliage does. `fold` dips both edges slightly below the midrib so the blade
// is gently V-channelled rather than a flat sheet.
function bladeGeo(reach, lift, droop, widthAt, segs = 16, fold = 0.2) {
  const cx = reach * 0.22, cy = lift;
  const ex = reach, ey = lift * 0.92 - droop;
  const spine = (t) => [2 * (1 - t) * t * cx + t * t * ex, 2 * (1 - t) * t * cy + t * t * ey];
  const position = [], uv = [], index = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const [x, y] = spine(t);
    const [xa, ya] = spine(Math.max(0, t - 0.01));
    const [xb, yb] = spine(Math.min(1, t + 0.01));
    let tx = xb - xa, ty = yb - ya;
    const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
    const nx = ty, ny = -tx;
    const w = Math.max(0.0006, widthAt(t));
    const dip = fold * w;
    position.push(x, y, 0, x - nx * dip, y - ny * dip, w, x - nx * dip, y - ny * dip, -w);
    uv.push(0.5, t, 1, t, 0, t);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 3, b = (i + 1) * 3;
    index.push(a, b, a + 1, b, b + 1, a + 1);
    index.push(a, a + 2, b, b, a + 2, b + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

function plantPot(g, scale) {
  addTo(g, new THREE.CylinderGeometry(0.18 * scale, 0.14 * scale, 0.28 * scale, 20), mat.pot, 0, 0.14 * scale, 0);
}

// A fern builder lived here briefly (2026-12-31) before Piyush settled on
// calathea everywhere. It is gone rather than left dead — bladeGeo is the
// reusable part and survives, so restoring a fern is just a different
// widthAt: an envelope of sin(PI * t^0.8) times a sawtooth of
// 0.2 + 0.8*|sin(PI * 12t)| for the pinnae, at 52 segments. The segment count
// matters and is the one thing worth remembering: the sawtooth needs about 4
// segments per lobe or it samples out into a smooth palm leaf.

// Calathea: far fewer, far broader blades, each held up on its own bare
// petiole and tilted outward — the upright "prayer plant" silhouette, which is
// a completely different shape from the fern's low arching crown.
function calatheaPlant(x, z, scale = 1, group = scene) {
  const g = new THREE.Group();
  plantPot(g, scale);
  const geos = [];
  const LEAVES = 9;
  const potTop = 0.27 * scale;
  for (let i = 0; i < LEAVES; i++) {
    const ang = (i / LEAVES) * Math.PI * 2 + (i % 2) * 0.34;
    const tier = i % 3;
    // Leaves are held UP and only slightly out. An earlier, flatter lean read
    // fine at scale 1.1 but at the gate's 1.6 it fanned into a spider plant.
    const lean = 0.16 + 0.12 * tier;
    const petioleLen = (0.28 + 0.09 * tier) * scale;
    const stalk = new THREE.CylinderGeometry(0.009 * scale, 0.012 * scale, petioleLen, 6);
    stalk.translate(0, petioleLen / 2, 0);
    stalk.rotateZ(-lean);
    stalk.translate(0, potTop, 0);
    stalk.rotateY(ang);
    geos.push(stalk);

    const W = (0.100 - 0.008 * tier) * scale;
    // Raised to a fractional power so the oval is broad and full through its
    // middle instead of tapering away from a single peak like the fern's.
    const widthAt = (t) => W * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.62)), 0.55);
    const blade = bladeGeo((0.19 + 0.03 * tier) * scale, (0.32 - 0.03 * tier) * scale,
      (0.05 + 0.025 * tier) * scale, widthAt, 22, 0.3);
    blade.rotateZ(-lean * 0.8);
    blade.translate(Math.sin(lean) * petioleLen, potTop + Math.cos(lean) * petioleLen, 0);
    blade.rotateY(ang);
    geos.push(blade);
  }
  g.add(new THREE.Mesh(mergeGeos(geos), mat.calatheaLeaf));
  g.position.set(x, 0, z);
  group.add(g);
  return g;
}

// ---------- room shell ----------

// Ceiling cove geometry, shared by the strips and the downlight ring so they
// stay in step. Outer strip sits far enough in to leave a perimeter band wide
// enough for the recessed downlights, which is how Back.jpeg is laid out.
const COVE_OUTER_INSET = 1.2;
const COVE_INNER_INSET = 2.8;
const LAMP_RING_INSET = 0.6;                                   // outside the outer strip
const LAMP_MID_INSET = (COVE_OUTER_INSET + COVE_INNER_INSET) / 2; // between the two strips

// one rectangular run of emissive strip, inset from all four walls
function coveRect(inset, y) {
  const w = ROOM.width - inset * 2;
  const d = ROOM.depth - inset * 2;
  [
    [0, y, HD - inset, w, 0.05, 0.06],
    [0, y, -HD + inset, w, 0.05, 0.06],
    [HW - inset, y, 0, 0.06, 0.05, d],
    [-HW + inset, y, 0, 0.06, 0.05, d],
  ].forEach(([x, yy, z, bw, bh, bd]) => box(bw, bh, bd, mat.coveGlow, x, yy, z));
}

function buildShell() {
  box(ROOM.width, 0.05, ROOM.depth, mat.floor, 0, 0, 0);
  box(ROOM.width, 0.05, ROOM.depth, mat.ceiling, 0, ROOM.height, 0);

  // Cove lighting: TWO concentric rectangles, per Back.jpeg — the reference
  // ceiling is a stepped tray with a glowing line tracing the outer step and
  // a second, smaller one framing the central recessed panel.
  coveRect(COVE_OUTER_INSET, ROOM.height - 0.06);
  coveRect(COVE_INNER_INSET, ROOM.height - 0.10);

  // front wall (behind camera start) — centered wood-panel Emperia signage + a
  // door, per Back.jpeg: this wall was missed in the first pass.
  box(ROOM.width, ROOM.height, 0.15, mat.wallPlaster, 0, ROOM.height / 2, HD);
  // side walls upper band (plaster), lower band handled per-wall below
  box(0.15, ROOM.height, ROOM.depth, mat.wallPlaster, -HW, ROOM.height / 2, 0);
  box(0.15, ROOM.height, ROOM.depth, mat.wallPlaster, HW, ROOM.height / 2, 0);

  buildWindowWall();
  buildCeilingExtras();
  buildFrontWall();
}

// Lights built before the lighting section sets up the day/night list, so
// they're collected here and folded into it further down.
const signGlowLights = [];
const ceilingLampLights = [];
const plinthUpLights = [];
const deskGlowLights = [];
const robotGalleryLights = [];

// A glowing strip traced into the floor, paired with real PointLights along
// it so it actually casts light onto the surrounding floor instead of just
// looking bright — an emissive material alone doesn't illuminate anything
// around it, which was the bug: the plinth's floor loop and the desk had no
// paired light source at all. `parent` lets this sit either directly in the
// scene (world coords, e.g. the plinth) or inside a rotated/translated group
// (local coords, e.g. the reception desk) — Object3D.add() resolves both
// meshes and lights against the parent's transform identically, so no
// separate world-space math is needed either way.
function floorLedLoop(parent, cx, cz, w, d, lightsArr, opts = {}) {
  const y = opts.y ?? 0.006, thick = opts.thick ?? 0.03;
  const lightY = opts.lightY ?? 0.05, color = opts.color ?? 0xffd08a;
  const intensity = opts.intensity ?? 0.35, range = opts.range ?? 1.8, decay = opts.decay ?? 2;
  // lights per side. 1 (default) puts a single light at each side's
  // midpoint — 4 total, which reads as 4 distinct hotspots/"bulbs" up close.
  // >1 spaces that many lights evenly along each side instead, each much
  // dimmer, so the combined effect blends into one continuous glow running
  // the length of the strip rather than a handful of separate blobs.
  const density = opts.density ?? 1;
  [
    [cx, y, cz - d / 2, w, thick, 0.04],
    [cx, y, cz + d / 2, w, thick, 0.04],
    [cx - w / 2, y, cz, 0.04, thick, d],
    [cx + w / 2, y, cz, 0.04, thick, d],
  ].forEach(([x, yy, z, bw, bh, bd]) => addTo(parent, new THREE.BoxGeometry(bw, bh, bd), mat.ledStripGlow, x, yy, z));

  const addLight = (x, z) => {
    const l = new THREE.PointLight(color, intensity, range, decay);
    l.position.set(x, lightY, z);
    parent.add(l);
    lightsArr.push(l);
  };
  if (density <= 1) {
    [[cx, cz - d / 2], [cx, cz + d / 2], [cx - w / 2, cz], [cx + w / 2, cz]].forEach(([x, z]) => addLight(x, z));
  } else {
    for (let i = 0; i < density; i++) {
      const t = (i + 0.5) / density - 0.5; // -0.5..0.5, evenly spaced along each side
      addLight(cx + t * w, cz - d / 2);
      addLight(cx + t * w, cz + d / 2);
      addLight(cx - w / 2, cz + t * d);
      addLight(cx + w / 2, cz + t * d);
    }
  }
}

// Same "actually glows" fix as floorLedLoop, but for a single straight trim
// bar (e.g. the desk's counter-edge skirting/lip lines) instead of a 4-sided
// floor loop: the glowing box, plus (unless opts.light===false) a small
// real PointLight at its centre. The no-light option exists because real
// lights are the expensive part (three's default forward renderer loops
// every light for every fragment of every mesh in the scene) — the
// emissive box alone is what most segments actually need to read as "lit
// trim"; only a couple per fixture need to be genuine light sources.
function ledStrip(parent, w, h, d, x, y, z, lightsArr, opts = {}) {
  addTo(parent, new THREE.BoxGeometry(w, h, d), mat.ledStripGlow, x, y, z, 0, opts.ry ?? 0, 0);
  if (opts.light === false) return;
  const l = new THREE.PointLight(opts.color ?? 0xffd08a, opts.intensity ?? 0.25, opts.range ?? 1.2, 2);
  l.position.set(x, y, z);
  parent.add(l);
  lightsArr.push(l);
}

// A straight box can only ever be a CHORD across a rounded corner — it either
// floats proud of the curve or cuts inside it, which is what made the desk's
// corner trim read as "a tube light glued onto a rounded surface" (Piyush,
// screenshot). This instead follows the exact same quadratic curve the
// corner's own fillet geometry is built from (p0 -> control -> p2, in the
// parent's local X/Z plane, matching ledStrip's convention), so the strip is
// literally coincident with the surface it's supposed to hug, not a straight
// approximation of it.
function ledArcStrip(parent, p0, control, p2, y, radius, lightsArr, opts = {}) {
  const curve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(p0.x, 0, p0.z),
    new THREE.Vector3(control.x, 0, control.z),
    new THREE.Vector3(p2.x, 0, p2.z),
  );
  const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, radius, 8, false), mat.ledStripGlow);
  tube.position.y = y;
  parent.add(tube);
  if (opts.light === false) return;
  const mid = curve.getPoint(0.5);
  const l = new THREE.PointLight(opts.color ?? 0xffd08a, opts.intensity ?? 0.25, opts.range ?? 1.2, 2);
  l.position.set(mid.x, y, mid.z);
  parent.add(l);
  lightsArr.push(l);
}

// Big 3D glow sign board carrying the complete Emperia logo, mounted on the
// plywood panel above the visitor's sofa (per Piyush). This is now the only
// place the full logo + wordmark appears in the room — it was moved here off
// the plinth's LED screen.
// cy is the midpoint of the open wall between the visitor's sofa's top edge
// and the ceiling — NOT the plywood panel's centre, which sits lower because
// the panel runs all the way to the floor behind the sofa.
function buildGlowSign(cx, cy, panelFaceZ) {
  const boardW = 4.0, boardH = 1.5;
  const bodyD = 0.14;
  const bodyZ = panelFaceZ - bodyD / 2;      // box sits flush against the plywood
  const faceZ = bodyZ - bodyD / 2;           // its room-facing face

  // sign body, standing proud of the panel so it reads as a 3D box
  box(boardW, boardH, bodyD, mat.chairDark, cx, cy, bodyZ);
  // recessed dark face
  box(boardW - 0.18, boardH - 0.18, 0.02, mat.wallDark, cx, cy, faceZ - 0.01);

  // glowing gold edge trim around the front face
  const trimZ = faceZ - 0.02;
  const hw = boardW / 2, hh = boardH / 2;
  box(boardW + 0.05, 0.05, 0.06, mat.goldEmissive, cx, cy + hh, trimZ);
  box(boardW + 0.05, 0.05, 0.06, mat.goldEmissive, cx, cy - hh, trimZ);
  box(0.05, boardH + 0.05, 0.06, mat.goldEmissive, cx - hw, cy, trimZ);
  box(0.05, boardH + 0.05, 0.06, mat.goldEmissive, cx + hw, cy, trimZ);

  // NB: a PlaneGeometry faces +Z, and this wall is at +Z — so anything here
  // has to be turned to face back into the room, or it gets back-face
  // culled and renders as nothing.

  // Logo glow-board, third pass (Piyush, 2026-09-25: "completely pixelated
  // and blurred"). The previous round composited everything from
  // emperia-trademark-logo.png, which is only 481x145px — stretched across
  // a 3.4m sign and viewed up close, that source resolution is the hard
  // ceiling; no amount of destination-canvas size or filtering can add
  // detail that isn't there. Raster upscaling has a resolution ceiling,
  // vector text doesn't, so "Emperia" is drawn as real vector text again
  // (crisp at ANY zoom, per-letter halo baked in via shadowBlur on the
  // glyph outlines themselves) — this is the dominant, most-visible part of
  // the board and the part that most needed to stop being blurry. The bird
  // stays raster (no vector source exists for it), but sized modestly
  // rather than blown up large, cropped directly from its own region of
  // the source instead of being resampled twice, and given proper texture
  // filtering (no mipmaps, max anisotropy) — softer than the text by
  // nature of being a photo-scale asset, but no longer mush.
  // Screen-left/right for this board is MIRRORED from world X: the plane
  // faces back into the room (rotation.y = Math.PI, on the far/+Z wall),
  // so for a viewer facing +Z, screen-right is world -X. Text (wants
  // screen-left) goes at +X; bird (wants screen-right) goes at -X.
  const wordmarkTex = makeTexture(1536, 576, (ctx, w, h) => {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = "900 285px Georgia, 'Playfair Display', serif";
    const cx2 = w / 2, cy2 = h / 2 + 14;
    ctx.shadowColor = 'rgba(230,242,255,0.95)';
    [[46, 0.55], [26, 0.75], [12, 0.95]].forEach(([blur, alpha]) => {
      ctx.shadowBlur = blur;
      ctx.fillStyle = `rgba(230,242,255,${alpha})`;
      ctx.fillText('Emperia', cx2, cy2);
    });
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#100e0b';
    ctx.fillText('Emperia', cx2, cy2);
  });
  wordmarkTex.generateMipmaps = false;
  wordmarkTex.minFilter = THREE.LinearFilter;
  const wordmarkAspect = 1536 / 576;
  const wordmarkW = 2.6;
  const textCx = cx + 0.35, textCy = cy - 0.05;
  // depthWrite:false — the plane is wider than the actual letters (the
  // canvas has transparent margin either side of "Emperia"), and it
  // overlaps the bird's plane at nearly the same z. Without this, a
  // transparent material still writes solid depth across its WHOLE quad,
  // so that invisible margin can occlude the bird behind it depending on
  // render order — the rectangular dark patch Piyush spotted cutting
  // through the bird.
  const wordmark = new THREE.Mesh(new THREE.PlaneGeometry(wordmarkW, wordmarkW / wordmarkAspect),
    new THREE.MeshBasicMaterial({ map: wordmarkTex, transparent: true, depthWrite: false }));
  wordmark.rotation.y = Math.PI;
  wordmark.position.set(textCx, textCy, trimZ - 0.03);
  scene.add(wordmark);

  const birdCx = cx - 1.0, birdCy = cy + 0.15;
  const birdHaloTex = makeTexture(256, 256, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,214,140,0.9)');
    g.addColorStop(0.5, 'rgba(232,180,96,0.35)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
  const birdHalo = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1),
    new THREE.MeshBasicMaterial({ map: birdHaloTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  birdHalo.rotation.y = Math.PI;
  birdHalo.position.set(birdCx, birdCy, trimZ - 0.015);
  scene.add(birdHalo);

  // Cropping the bird out of the combined trademark-logo PNG turned out to
  // be impossible with a simple rectangular cut: the bird's own bounding
  // box (x >= 304 of 481px) overlaps the text's (extends to x = 391,
  // measured off the alpha channel) — the "a" in "Emperia" sits partly
  // BELOW the bird's leftmost point, not fully to its left, so any vertical
  // split cuts through one or the other. Using emperia-bird.png instead —
  // the same standalone, pre-isolated bird asset already used everywhere
  // else in the room (reception desk emblem, welcome mat) — sidesteps the
  // whole problem; no cropping needed, and it's the established brand mark
  // besides. three.js updates the texture in place once it finishes
  // loading, so this can just be assigned directly, no onload needed.
  birdLogoTex.generateMipmaps = false;
  birdLogoTex.minFilter = THREE.LinearFilter;
  birdLogoTex.anisotropy = 8;
  const birdAspect = 117 / 92;
  const birdH = 0.55, birdW = birdH * birdAspect;
  const bird = new THREE.Mesh(new THREE.PlaneGeometry(birdW, birdH),
    new THREE.MeshBasicMaterial({ map: birdLogoTex, transparent: true, depthWrite: false }));
  bird.rotation.y = Math.PI;
  bird.position.set(birdCx, birdCy, trimZ - 0.03);
  scene.add(bird);

  // light spilling off the sign onto the plywood and the sofa below
  [-1.1, 1.1].forEach(dx => {
    const l = new THREE.PointLight(0xffd08a, 0.75, 6, 2);
    l.position.set(cx + dx, cy - 0.1, trimZ - 0.7);
    scene.add(l);
    signGlowLights.push(l);
  });
}

function buildFrontWall() {
  const z = HD - 0.08;
  const panelX = 0;
  // square panel, full wall height, no margin top/bottom (per Piyush) —
  // inset by a hair so it doesn't z-fight the floor/ceiling planes
  const panelSize = ROOM.height - 0.04;
  const halfP = panelSize / 2;
  const panelY = ROOM.height / 2;

  box(panelSize, panelSize, 0.06, mat.woodSlat, panelX, panelY, z);
  const borderMat = mat.goldEmissive;
  box(panelSize + 0.1, 0.03, 0.03, borderMat, panelX, panelY + halfP, z + 0.02);
  box(panelSize + 0.1, 0.03, 0.03, borderMat, panelX, panelY - halfP, z + 0.02);
  box(0.03, panelSize + 0.06, 0.03, borderMat, panelX - halfP, panelY, z + 0.02);
  box(0.03, panelSize + 0.06, 0.03, borderMat, panelX + halfP, panelY, z + 0.02);

  // The small flat bird + wordmark decals that used to sit here were replaced
  // by the big 3D glow sign board (below), per Piyush.
  buildGlowSign(panelX, (SOFA_BACK_TOP_Y + ROOM.height) / 2, z - 0.03);

  for (const dx of [-0.5, 0, 0.5]) {
    addTo(scene, new THREE.CylinderGeometry(0.05, 0.05, 0.03, 12), mat.chairDark, panelX + dx, ROOM.height - 0.03, z - 1.0);
  }

  // The wood interior door that used to sit on the entrance (-X) side of the
  // panel was REMOVED per Piyush. Its width lives on as FRONT_ARM_W — the
  // vacant sofa set below is sized off it.
}

function buildWindowWall() {
  // Skyline parallax (3 depth-separated planes) was tried as a Phase 4 item
  // 2026-09-27 and REVERTED the same day per Piyush — it made rendering
  // worse and didn't look good enough to justify the cost even after a
  // performance pass (alphaTest cutout + smaller planes). Back to the
  // original single flat backdrop plane, both skyline bands baked onto one
  // texture. See timeline.txt PHASE 4 for the full decision record.
  // Piyush (2026-12-31): "day" was painted as a sunset — purple zenith into
  // burnt orange, low orange sun — so the room read as evening at noon. Now a
  // clear blue sky. The stops are placed against the band the glazing
  // actually shows, not the whole plane: eye at 1.6 through an opening
  // topping out at 4.95 and 10.5 away, onto a backdrop 19.5 away, puts the
  // visible span at roughly v 0.44..0.86, so the real blue has to live there
  // rather than up at v 0.
  const skyDay = makeTexture(1024, 512, (ctx, w, h) => {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#0f4c9b');
    grad.addColorStop(0.40, '#2f7fd0');
    grad.addColorStop(0.68, '#79b8ec');
    grad.addColorStop(0.88, '#c8e2f6');
    grad.addColorStop(1, '#e8f2fa');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h);
    // High white sun, placed on the -X side so it agrees with where the `sun`
    // DirectionalLight actually is instead of contradicting it. Glow, then core.
    // v 0.53, not higher: the window's top edge maps to about v 0.48 when you
    // are mid-room, so a sun any higher is only ever visible with your nose
    // against the glass.
    const sx = w * 0.34, sy = h * 0.53;
    const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, 150);
    glow.addColorStop(0, 'rgba(255,255,252,0.95)');
    glow.addColorStop(0.18, 'rgba(255,253,240,0.55)');
    glow.addColorStop(0.5, 'rgba(214,236,255,0.18)');
    glow.addColorStop(1, 'rgba(214,236,255,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(sx, sy, 150, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.98)';
    ctx.beginPath(); ctx.arc(sx, sy, 26, 0, Math.PI * 2); ctx.fill();
    // Daylit distance reads as haze, not silhouette — the far band sits
    // lighter than the near one so the skyline keeps its depth.
    drawSkyline(ctx, w, h, '#89a4bf', 0.9);
    drawSkyline(ctx, w, h, '#55738f', 1);
  });
  const skyNight = makeTexture(1024, 512, (ctx, w, h) => {
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#05060f'); grad.addColorStop(1, '#131c2e');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = `rgba(255,255,255,${Math.random() * 0.5 + 0.2})`;
      ctx.fillRect(Math.random() * w, Math.random() * h * 0.4, 1.4, 1.4);
    }
    drawSkyline(ctx, w, h, '#0c1120', 0.9, true);
    drawSkyline(ctx, w, h, '#070a14', 1, true);
  });
  [skyDay, skyNight].forEach(t => { t.colorSpace = THREE.SRGBColorSpace; });

  const skyGeo = new THREE.PlaneGeometry(ROOM.width * 2.4, ROOM.height * 4.2);
  const skyDayMat = new THREE.MeshBasicMaterial({ map: skyDay });
  const skyNightMat = new THREE.MeshBasicMaterial({ map: skyNight });
  const skyMesh = new THREE.Mesh(skyGeo, skyDayMat);
  skyMesh.position.set(0, ROOM.height * 1.3, -HD - 9);
  scene.add(skyMesh);
  state.skyMesh = skyMesh; state.skyDayMat = skyDayMat; state.skyNightMat = skyNightMat;

  const glassPanelW = 1.6;
  const count = Math.floor(ROOM.width / glassPanelW);
  const startX = -((count - 1) * glassPanelW) / 2;
  const glassZ = -HD - 0.04;
  for (let i = 0; i < count; i++) {
    box(glassPanelW - 0.08, ROOM.height - 0.3, 0.04, mat.glass, startX + i * glassPanelW, ROOM.height / 2, glassZ);
  }
  for (let i = 0; i <= count; i++) {
    box(0.06, ROOM.height - 0.2, 0.08, mat.mullion, startX - glassPanelW / 2 + i * glassPanelW, ROOM.height / 2, glassZ);
  }
  // Head and sill rails have to reach the ceiling and floor slabs, not stop
  // short of them. They were 0.15 tall centred on 0.15 and ROOM.height-0.15,
  // i.e. spanning 0.075..0.225 and 4.875..5.025 — but the floor's top face is
  // at y 0.025 and the ceiling soffit at y 5.075, so each end left a 0.05m
  // slot open across the full width, looking straight through to the sky
  // plane. It was invisible for as long as the day sky was a dark sunset at
  // the zenith and a pale wash at the horizon; it became a hard blue line the
  // moment the sky turned sky blue (Piyush spotted it, 2026-12-31).
  // Only the OUTER edge moves. The inner faces stay at 0.225 and 4.875 where
  // they were, so the rails look identical from inside the room.
  const railH = 0.225;
  box(ROOM.width, railH, 0.1, mat.mullion, 0, railH / 2, glassZ);
  box(ROOM.width, railH, 0.1, mat.mullion, 0, ROOM.height - railH / 2, glassZ);
}

function drawSkyline(ctx, w, h, color, baseY, lit = false) {
  ctx.fillStyle = color;
  let x = 0;
  while (x < w) {
    const bw = 20 + Math.random() * 46;
    const bh = (40 + Math.random() * 150) * baseY;
    ctx.fillRect(x, h - bh, bw, bh);
    if (lit) {
      ctx.fillStyle = 'rgba(255,214,140,0.55)';
      for (let wy = h - bh + 6; wy < h - 6; wy += 9) {
        for (let wx = x + 3; wx < x + bw - 3; wx += 7) {
          if (Math.random() > 0.55) ctx.fillRect(wx, wy, 2.2, 3.2);
        }
      }
      ctx.fillStyle = color;
    }
    x += bw + 3 + Math.random() * 8;
  }
}

function buildCeilingExtras() {
  // centralized AC vent (linear diffuser grille), replaces the ceiling fan
  // per Piyush — flush housing + a slatted grille face
  box(1.8, 0.1, 0.55, mat.deskDark, 0, ROOM.height - 0.1, 0.5);
  const grilleTex = makeTexture(360, 110, (ctx, w, h) => {
    ctx.fillStyle = '#100e0b'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#3a352c'; ctx.lineWidth = 3;
    for (let x = 8; x < w; x += 14) {
      ctx.beginPath(); ctx.moveTo(x, 6); ctx.lineTo(x, h - 6); ctx.stroke();
    }
  });
  const grille = new THREE.Mesh(new THREE.PlaneGeometry(1.76, 0.53), new THREE.MeshStandardMaterial({ map: grilleTex, roughness: 0.6 }));
  grille.rotation.x = Math.PI / 2;
  grille.position.set(0, ROOM.height - 0.051, 0.5);
  scene.add(grille);

  // Small status LED on the vent housing — the only visual feedback the AC
  // appliance gets (there's no fan/airflow system to animate). Cool tone so
  // it doesn't read as another gold LED-strip fixture.
  mat.acStatus = new THREE.MeshStandardMaterial({ color: 0x8fd6c8, emissive: 0x4fe0c0, emissiveIntensity: 1.2 });
  state.acStatusLed = addTo(scene, new THREE.SphereGeometry(0.02, 10, 8), mat.acStatus, 0.75, ROOM.height - 0.145, 0.5);

  buildCeilingLamps();
}

// False-ceiling downlights in a regular grid across the hall, per Piyush and
// the reference photos. Every lamp gets a housing + a lit lens disc, but only
// a handful carry a real light — 24 point lights would cost far more than
// they'd add, so the rest are read as lit purely from the emissive lens.
function buildCeilingLamps() {
  const y = ROOM.height - 0.06;

  // One rectangular run of downlights, inset from all four walls. Returns the
  // positions so a few of them can be given real lights afterwards.
  function lampRing(inset, longZs, shortXs) {
    const rx = HW - inset, rz = HD - inset;
    const pos = [];
    longZs.forEach(z => { pos.push([-rx, z]); pos.push([rx, z]); });
    shortXs.forEach(x => { pos.push([x, -rz]); pos.push([x, rz]); });
    pos.forEach(([x, z]) => {
      addTo(scene, new THREE.CylinderGeometry(0.16, 0.18, 0.06, 16), mat.deskDark, x, y, z);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.13, 16), mat.lampLens);
      lens.rotation.x = Math.PI / 2;
      lens.position.set(x, y - 0.032, z);
      scene.add(lens);
    });
    return pos;
  }

  // Back.jpeg has downlights in BOTH ceiling bands, so there are two rings:
  // one outside the outer cove strip, one in the band between the two cove
  // strips. The central tray (which carries the AC diffuser) stays clear.
  const outer = lampRing(LAMP_RING_INSET,
    [-9.0, -6.43, -3.86, -1.29, 1.29, 3.86, 6.43, 9.0],
    [-3.9, -1.3, 1.3, 3.9]);
  const middle = lampRing(LAMP_MID_INSET,
    [-7.6, -5.43, -3.26, -1.09, 1.09, 3.26, 5.43, 7.6],
    [-2.6, -0.87, 0.87, 2.6]);

  // Only a handful carry a real light — 48 point lights would cost far more
  // than they'd add, so the rest read as lit from the emissive lens alone.
  // Trimmed further, 10 -> 4 (Piyush: site got laggy) — three's default
  // forward renderer evaluates every real light per fragment of every mesh
  // in the scene, so light COUNT is the dominant cost here, not triangles;
  // one per quadrant is enough spill to read as lit.
  [outer[2], outer[9], middle[5], middle[10]].forEach(([x, z]) => {
    const l = new THREE.PointLight(0xffe0b4, 0.34, 11, 2);
    l.position.set(x, y - 0.12, z);
    scene.add(l);
    ceilingLampLights.push(l);
  });
}

// ---------- state shared across builders / animation ----------

const state = { isDay: true, viewMode: 'free' };

buildShell();

// ---------- entrance wall (-X): door, logo panel, niche shelf, sign strip, mat, plant ----------

// Builds one full entry-gate assembly (4 glass panels: static|door|door|static,
// mullions, transom, backlit wooden header with the trademark logo, welcome
// mat) flush against a wall. faceSign is +1 for a wall at -X (like the
// entrance wall, opening toward +X into the room) or -1 for a wall at +X
// (like the reception wall, opening toward -X into the room) — every
// "into the room" offset and left/right rotation is mirrored off it.
// The space behind a gate: dark, and full of slow smoke.
//
// An earlier version put a starfield back here. It was rejected for reading
// as cartoonish — a sky full of points is a legible, cheerful thing, and
// what this wants is the opposite: something you can't quite resolve. So:
// no stars, no discrete shapes at all. Just overlapping soft wisps at very
// low alpha, which never quite form an edge — a mix of cool white and gold
// so the void belongs to the same room as the gate it sits behind.
//
// Do NOT add streaks here. Flattened, angled wisps were tried to give the
// smoke direction; they crossed into a visible lattice and read as
// artificial. Shapeless is the point.
//
// The texture carries the FINAL colour and the material is left white,
// because colour MULTIPLIES the map — tinting a grey map with a dark colour
// crushes everything to the same flat value.
//
// Everything is drawn wrapped across all four edges, because these maps are
// slowly drifted via map.offset; a non-tiling texture would walk a visible
// seam through the opening.
function makeGateHazeTexture(variant) {
  const S = 512;
  return makeTexture(S, S, (ctx, w, h) => {
    const rnd = (seed => () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)(4591 + variant * 1297);
    const wrapped = (x, y, draw) => {
      for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) draw(x + ox, y + oy);
    };

    // Cream, not black, and knocked back about 12% from the #EAE5D6 the
    // parent site fades to. Once tone mapping stopped lifting it, the true
    // value still read as a lit panel in a dim room — pale fog has to sit
    // UNDER the brightest surfaces around it, not level with them.
    const base = ctx.createLinearGradient(0, 0, 0, h);
    base.addColorStop(0, '#d2cec3');
    base.addColorStop(1, '#c8c4b6');
    ctx.fillStyle = base; ctx.fillRect(0, 0, w, h);

    // Smoke: stretched, rotated, heavily feathered blobs. Elongation and
    // random rotation are what make it read as drifting smoke rather than
    // as a field of circles.
    const puffs = variant === 2 ? 34 : 44;
    for (let i = 0; i < puffs; i++) {
      const cx = rnd() * w, cy = rnd() * h;
      const r = 70 + rnd() * (variant === 2 ? 110 : 180);
      const squash = 0.3 + rnd() * 0.45;
      const rot = rnd() * Math.PI;
      const a = 0.055 + rnd() * (variant === 0 ? 0.1 : 0.14);
      // Roughly a third of the wisps are gold rather than blown white, so the
      // opening picks up the room's own palette instead of reading as flat
      // paper. Kept to a minority: gold on every puff turns it amber.
      const gold = rnd() < 0.34;
      // Kept deliberately weak. Three haze layers stack here, so wisps that
      // read fine on one washed the whole opening to white across all three
      // — the highlights are barely above the base and the alpha stays low.
      const aa = gold ? a * 0.85 : a * 0.7;
      const core = gold ? '216,205,177' : '218,215,207';
      const mid = gold ? '209,196,161' : '213,209,200';
      const edge = gold ? '204,195,171' : '206,201,188';
      wrapped(cx, cy, (x, y) => {
        ctx.save();
        ctx.translate(x, y); ctx.rotate(rot); ctx.scale(1, squash);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
        g.addColorStop(0, `rgba(${core},${aa})`);
        g.addColorStop(0.5, `rgba(${mid},${aa * 0.45})`);
        g.addColorStop(1, `rgba(${edge},0)`);
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      });
    }

    // A few denser pockets, so the fog has thin and thick parts instead of
    // settling into one even wash. Warm shadow, never dark — anything that
    // reads as grey here puts the black slab back.
    for (let i = 0; i < 14; i++) {
      const cx = rnd() * w, cy = rnd() * h, r = 80 + rnd() * 150;
      wrapped(cx, cy, (x, y) => {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `rgba(188,181,159,${0.06 + rnd() * 0.07})`);
        g.addColorStop(1, 'rgba(188,181,159,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      });
    }

  });
}

// Cream falloff, fading on ALPHA rather than to black. These sheets are
// normal-blended, so what they do is lay cream over whatever is behind
// them — the definition of fog. The earlier additive version was the
// opposite: it ADDED light, and sitting in front of an already-cream
// aperture it summed straight to blown white.
function makeGateFogTexture() {
  const S = 256;
  return makeTexture(S, S, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0.00, 'rgba(206,202,188,0.92)');
    g.addColorStop(0.40, 'rgba(202,197,182,0.44)');
    g.addColorStop(0.72, 'rgba(199,193,176,0.14)');
    g.addColorStop(1.00, 'rgba(197,191,174,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
}

// Fog rolling through the gate, not light blazing out of it. Everything
// here is the same cream as the aperture (#EAE5D6) on normal blending, so
// over the opening it is invisible (cream on cream) and over the dark
// frame, floor and room it reads as haze creeping in. That asymmetry is
// what keeps the aperture from washing out while the room still fills.
function buildGateFog(wallX, into, gateZ, panelW, doorH, faceRot) {
  const tex = makeGateFogTexture();
  const openW = panelW * 2;
  const sheet = (w, h) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({
        map: tex, transparent: true, opacity: 0, depthWrite: false,
        side: THREE.DoubleSide,   // normal blending on purpose — see above
        // ACES tone mapping at exposure 1.1 lifts and desaturates anything
        // this bright; opted out so the cream lands on the authored value.
        toneMapped: false,
      }),
    );
    m.visible = false;
    scene.add(m);
    return m;
  };

  // Creeps just past the opening onto the frame. Invisible over the
  // aperture itself, which is the point.
  const spill = sheet(openW + 0.7, doorH + 0.5);
  spill.rotation.y = faceRot;
  spill.position.set(wallX + into * 0.1, doorH / 2, gateZ);

  // Banks of haze stepping into the room. Stacked they give the opening
  // depth without any of them reading as a beam.
  const banks = [];
  for (let i = 0; i < 7; i++) {
    const t = (i + 1) / 7;
    const m = sheet(openW * (1 + t * 0.9), doorH * (1 + t * 0.55));
    m.rotation.y = faceRot;
    m.position.set(wallX + into * (0.35 + t * 2.8), doorH * (0.5 - t * 0.06), gateZ);
    banks.push({ mesh: m, full: 0.14 * (1 - t) ** 1.2 + 0.025, t });
  }

  // Haze settling on the floor rather than a pool of light.
  const floor = sheet(openW * 2.2, 3.4);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(wallX + into * 1.5, 0.03, gateZ);

  // Individual puffs drifting off the sill. Looping on a phase rather than
  // a particle system — deterministic, and it never needs reseeding.
  const puffs = [];
  for (let i = 0; i < 16; i++) {
    const m = sheet(1.7 + (i % 4) * 0.55, 1.6 + (i % 3) * 0.5);
    m.rotation.y = faceRot;
    puffs.push({
      mesh: m,
      phase: i / 16,
      speed: 0.05 + (i % 5) * 0.011,
      z: gateZ + (((i * 37) % 100) / 100 - 0.5) * openW * 0.85,
      rise: 0.25 + ((i * 53) % 100) / 100 * 1.0,
    });
  }

  return {
    update(amt, t) {
      const on = amt > 0.01;
      spill.visible = on; floor.visible = on;
      if (on) {
        // Breathes, so the opening never looks like a still image.
        const drift = 0.9 + 0.1 * Math.sin(t * 0.55);
        spill.material.opacity = 0.16 * amt * drift;
        floor.material.opacity = 0.14 * amt * drift;
      }
      banks.forEach((b, i) => {
        b.mesh.visible = on;
        if (!on) return;
        b.mesh.material.opacity = b.full * amt * (0.85 + 0.15 * Math.sin(t * 0.4 + i));
      });
      puffs.forEach((p) => {
        p.mesh.visible = on;
        if (!on) return;
        const k = (t * p.speed + p.phase) % 1;        // 0 at the sill, 1 deep in
        p.mesh.position.set(
          wallX + into * (0.25 + k * 4.0),
          doorH * 0.4 + k * p.rise,
          p.z + Math.sin(t * 0.28 + p.phase * 9) * 0.55,
        );
        const fade = Math.sin(k * Math.PI);           // in and back out
        p.mesh.material.opacity = 0.13 * fade * amt;
      });
    },
  };
}

function buildEntryGate(wallX, faceSign, gateZ, opts = {}) {
  const scale = opts.scale || 1;
  const withHeader = opts.withHeader !== false;
  const openable = opts.openable === true;
  const matLines = opts.matLines || ['Welcome to', 'Emperia'];
  const panelW = 0.75 * scale;
  const gateHalf = panelW * 2; // 4 equal glass panels
  const doorH = 2.3 * scale;
  const into = faceSign * 1; // offset multiplier toward room interior

  // 4 glass panels: outer two static, inner two openable (get handles).
  // Geometry detail pass (Piyush, 2026-09-25): panels + mullions were sharp
  // BoxGeometry; rbox gives them a small bevel (roundedBoxGeo scales to fit
  // the exact w x h x d requested, so this never changes a dimension —
  // same safety property already used for the furniture, no clearance
  // impact since the gate has no verified clearance to begin with).
  // A bright, hazy portal behind the glass. Without this you see the wall's
  // own cream plaster through the gate once the leaves part (Piyush,
  // 2026-12-27) — the gate is decorative panelling ON a solid wall, there is
  // no hole cut through it. Rather than cut the wall, the aperture is backed
  // with layered haze planes sitting in the gap between the glass and the
  // wall face: opaque cream at the back, progressively thinner toward the
  // room, which reads as light to walk into instead of a painted panel.
  const voidPanes = [];
  const faceRot = faceSign > 0 ? Math.PI / 2 : -Math.PI / 2;
  // Material colour is left white so the haze map carries the colour on its
  // own; tinting here just muddies it. Only gates that actually open get a
  // portal, and it stays fully transparent until they do, so nothing shows
  // through the tinted glass from across the room while the gate is shut
  // (Piyush, 2026-12-27).
  const voidLayers = openable
    ? [[0.008, 1.0], [0.04, 0.42], [0.072, 0.24]]
    : [];
  voidLayers.forEach(([inset, opacity], li) => {
    const hazeTex = makeGateHazeTexture(li);
    // Drifted via map.offset below, so it has to repeat rather than clamp.
    hazeTex.wrapS = hazeTex.wrapT = THREE.RepeatWrapping;
    const m = new THREE.Mesh(
      // Only as wide as the two middle bays — the part that actually opens.
      // Spanning the full gate width put the void behind the fixed outer
      // panels too, so the whole gate read as one black slab and you could
      // not tell where it parts (Piyush, 2026-12-27).
      new THREE.PlaneGeometry(panelW * 2, doorH),
      // color left white on purpose — see makeGateHazeTexture.
      new THREE.MeshBasicMaterial({
        map: hazeTex, transparent: true,
        opacity: 0, depthWrite: false, side: THREE.DoubleSide,
        // Same reason as the fog sheets: ACES at exposure 1.1 was washing
        // the aperture to white. Opted out so it renders as #EAE5D6.
        toneMapped: false,
      }),
    );
    m.rotation.y = faceRot;
    m.position.set(wallX + into * inset, doorH / 2, gateZ);
    m.visible = false;
    scene.add(m);
    voidPanes.push({ mesh: m, full: opacity });
  });

  const fog = openable
    ? buildGateFog(wallX, into, gateZ, panelW, doorH, faceRot)
    : null;

  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0x1a1a1a, transparent: true, opacity: 0.4, roughness: 0.1 });
  // The two inner panels are the openable leaves; they're collected so a
  // caller can slide them (the reception-wall gate opens on approach).
  const doors = [];
  const panelX = wallX + into * 0.03;
  for (let i = 0; i < 4; i++) {
    const pz = gateZ + gateHalf - panelW * (i + 0.5);
    const panel = rbox(0.06, doorH, panelW - 0.04, glassMat, panelX, doorH / 2, pz, 0, 0.012);
    if (i === 1 || i === 2) {
      const handleZ = pz + (i === 1 ? -1 : 1) * (panelW / 2 - 0.1);
      const handle = addTo(scene, new THREE.CylinderGeometry(0.015, 0.015, 1.0, 10), mat.mullion, wallX + into * 0.065, 1.1, handleZ);
      // A sliding leaf retracts exactly one panel width, which lands it
      // precisely on top of the static panel beside it. Two coincident
      // transparent panels z-fight, and that fighting is what read as
      // "pixelation" while the gate moved. Real sliding doors run on their
      // own track in front, so each leaf also steps toward the room as it
      // opens (see `track`) and the surfaces never become coplanar.
      doors.push({
        panel, handle, baseZ: pz, handleBaseZ: handleZ,
        baseX: panelX, handleBaseX: wallX + into * 0.065,
        slide: (i === 1 ? 1 : -1) * panelW, track: into * 0.075,
      });
    }
  }
  // Mullions framing the panel edges. On an openable gate the CENTRE one
  // (i === 2) is skipped: the two leaves meet there, so a fixed bar in that
  // position is left stranded across the opening once they part — that was
  // the divider down the middle of the open doorway (Piyush, 2026-12-27).
  for (let i = 0; i <= 4; i++) {
    if (openable && i === 2) continue;
    const mz = gateZ + gateHalf - panelW * i;
    rbox(0.07, doorH + 0.1, 0.04, mat.mullion, wallX + into * 0.03, doorH / 2, mz, 0, 0.012);
  }
  rbox(0.06, 0.06, gateHalf * 2 + 0.1, mat.mullion, wallX + into * 0.03, doorH + 0.02, gateZ, 0, 0.015);

  // Mat wording is per-gate: you arrive through one and leave through the
  // other, so they can't share a greeting.
  const matTex = makeTexture(256, 256, (ctx, w, h) => {
    ctx.fillStyle = '#141210'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#8a7038'; ctx.lineWidth = 6; ctx.strokeRect(10, 10, w - 20, h - 20);
    ctx.fillStyle = '#d8b467'; ctx.textAlign = 'center';
    // Shrink-to-fit inline rather than via fillTextFit: that helper builds
    // its font as `${size}px ${family}` and so can't carry a bold weight.
    const matLine = (text, y) => {
      let size = 20;
      ctx.font = `bold ${size}px Georgia`;
      while (size > 9 && ctx.measureText(text).width > w - 52) {
        size -= 1;
        ctx.font = `bold ${size}px Georgia`;
      }
      ctx.fillText(text, w / 2, y);
    };
    matLine(matLines[0], h / 2 - 6);
    matLine(matLines[1], h / 2 + 22);
  });
  const welcomeMat = new THREE.Mesh(new THREE.PlaneGeometry(1.3 * scale, 1.1 * scale), new THREE.MeshStandardMaterial({ map: matTex, roughness: 0.9 }));
  welcomeMat.rotation.x = -Math.PI / 2;
  welcomeMat.rotateZ(faceSign * Math.PI / 2);
  welcomeMat.position.set(wallX + into * 0.7 * scale, 0.03, gateZ);
  scene.add(welcomeMat);

  if (!withHeader) return { gateHalf, doorH, doors, wallX, gateZ, voidPanes, fog };

  // wooden header board over the full gate width, backlit LED border, trademark logo
  const boardH = 0.85;
  const boardY = doorH + 0.1 + boardH / 2;
  const faceRotY = faceSign > 0 ? Math.PI / 2 : -Math.PI / 2;
  box(0.1, boardH, gateHalf * 2 + 0.3, mat.woodSlat, wallX, boardY, gateZ);
  box(0.03, 0.03, gateHalf * 2 + 0.36, mat.goldEmissive, wallX + into * 0.06, boardY + boardH / 2, gateZ);
  box(0.03, 0.03, gateHalf * 2 + 0.36, mat.goldEmissive, wallX + into * 0.06, boardY - boardH / 2, gateZ);
  box(0.03, boardH + 0.06, 0.03, mat.goldEmissive, wallX + into * 0.06, boardY, gateZ + gateHalf + 0.15);
  box(0.03, boardH + 0.06, 0.03, mat.goldEmissive, wallX + into * 0.06, boardY, gateZ - gateHalf - 0.15);

  const logoBacking = new THREE.Mesh(new THREE.PlaneGeometry(1.85, 0.56), new THREE.MeshStandardMaterial({ color: 0xf1e9d6, roughness: 0.6 }));
  logoBacking.rotation.y = faceRotY;
  logoBacking.position.set(wallX + into * 0.06, boardY + 0.08, gateZ);
  scene.add(logoBacking);
  const trademarkAspect = 481 / 145;
  const logoW = 1.7, logoH = logoW / trademarkAspect;
  const trademark = new THREE.Mesh(new THREE.PlaneGeometry(logoW, logoH), new THREE.MeshBasicMaterial({ map: trademarkLogoTex, transparent: true }));
  trademark.rotation.y = faceRotY;
  trademark.position.set(wallX + into * 0.08, boardY + 0.08, gateZ);
  scene.add(trademark);

  const subTex = makeTexture(640, 100, (ctx, w, h) => {
    ctx.fillStyle = '#cbb287'; ctx.font = 'bold 26px Manrope, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('AI  |  ROBOTICS  |  AUTOMATION', w / 2, h / 2 + 9);
  });
  const sub = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.23), new THREE.MeshBasicMaterial({ map: subTex, transparent: true }));
  sub.rotation.y = faceRotY;
  sub.position.set(wallX + into * 0.05, boardY - 0.28, gateZ);
  scene.add(sub);

  return { gateHalf, doorH, doors, wallX, gateZ, voidPanes, fog };
}

function buildEntranceWall() {
  const wallX = -HW + 0.08;
  const panelW = 0.75;
  const gateHalf = panelW * 2; // 4 equal glass panels: static | door | door | static
  const frontGap = 2.0; // clear space between the front wall and the entry gate, per Piyush
  const gateZ = HD - frontGap - gateHalf;

  // Was mat.wallDark (near-black) — the actual reason this wall read as a
  // different colour from the rest of the room (Piyush, 2026-09-25). It's a
  // patch on the same physical wall as the plain wallPlaster box in
  // buildShell, so it needs the same material, not just a similar one.
  const gapPanelDepth = HD - (gateZ + gateHalf);
  const gapPanelZ = (HD + gateZ + gateHalf) / 2;
  box(0.1, ROOM.height, gapPanelDepth, mat.wallPlaster, wallX, ROOM.height / 2, gapPanelZ);

  // header signboard above this gate REMOVED per Piyush — the gate now
  // matches the reception-side one, and all Emperia signage lives on the
  // glow sign board over the visitor's sofa
  buildEntryGate(wallX, 1, gateZ, { withHeader: false });

  const gateNearWindowEdge = gateZ - gateHalf;
  // niche shelf lives around the sofa nook near the window, not mid-wall
  const shelfZ = SOFA_Z + 1.0;
  buildNicheShelf(wallX + 0.04, shelfZ, 'decor');

  const stripTex = makeTexture(300, 500, (ctx, w, h) => {
    ctx.fillStyle = '#161310'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#7a6636'; ctx.lineWidth = 4; ctx.strokeRect(8, 8, w - 16, h - 16);
    ctx.fillStyle = '#e3c98f'; ctx.font = 'bold 30px Manrope, sans-serif'; ctx.textAlign = 'center';
    wrapText(ctx, 'Shaping Smarter Living', w / 2, 90, w - 60, 34);
  });
  const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.85), new THREE.MeshBasicMaterial({ map: stripTex }));
  strip.rotation.y = Math.PI / 2;
  strip.position.set(wallX + 0.05, 2.1, gateNearWindowEdge - 0.9);
  scene.add(strip);

  // Every plant in the room is calathea (Piyush, 2026-12-31, final). The
  // species started split gate/window, was swapped, then unified here.
  calatheaPlant(wallX + 0.5, gateNearWindowEdge - 0.4, 1.6);
  calatheaPlant(wallX + 0.5, gateZ + gateHalf + 0.4, 1.6);
  calatheaPlant(wallX + 0.45, -HD + 0.6, 1.3);
}

function wrapText(ctx, text, cx, y, maxWidth, lineHeight) {
  const words = text.split(' ');
  let line = '';
  const lines = [];
  words.forEach(word => {
    const test = line + word + ' ';
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line); line = word + ' ';
    } else line = test;
  });
  lines.push(line);
  lines.forEach((l, i) => ctx.fillText(l.trim(), cx, y + i * lineHeight));
}

function buildNicheShelf(x, centerZ, kind) {
  const shelfCount = 4;
  const spacing = 0.55;
  for (let i = 0; i < shelfCount; i++) {
    const z = centerZ - (shelfCount - 1) * spacing / 2 + i * spacing;
    const g = new THREE.Group();
    rAddTo(g, 0.32, 0.32, 0.02, mat.wallDark, 0, 0, -0.15, 0.01);
    rAddTo(g, 0.32, 0.02, 0.32, mat.wallDark, 0, 0.15, 0, 0.008);
    rAddTo(g, 0.32, 0.02, 0.32, mat.goldEmissive, 0, -0.15, 0, 0.008);
    if (kind === 'decor') {
      addTo(g, new THREE.IcosahedronGeometry(0.08, 1), mat.bronze, 0, 0, 0);
    } else {
      addTo(g, new THREE.CylinderGeometry(0.05, 0.04, 0.08, 12), mat.pot, -0.06, -0.06, 0);
      addTo(g, new THREE.IcosahedronGeometry(0.06, 1), mat.leaf, -0.06, 0.02, 0);
    }
    g.position.set(x, 1.3 + i * 0.42, z);
    scene.add(g);
  }
}

buildEntranceWall();

// ---------- robot evolution gallery (entrance wall): 7 glass display cases,
// bare-metal robot progressing to fully skinned human, per Piyush ----------

// Trunk silhouette for the gallery robots, hip base (t=0) to shoulder (t=1),
// as control radii joined by half-cosine arcs. Keys rather than a formula
// because this curve has four distinct features to hit: glute flare, waist,
// chest, and the trapezius ridge that then collapses to the neck's own radius
// so the two meet flush with no step.
function robotTrunkProfile(n = 26) {
  // t=1 is the NECK base, not the shoulder line — the shoulder lands at about
  // t=0.915. That matters: an earlier version ended the lathe at the shoulder
  // and collapsed to neck radius there, which left the trunk 0.043 wide
  // exactly where the arms attach at 0.16 and the arms visibly floated.
  const keys = [[0, 0.085], [0.12, 0.113], [0.32, 0.093], [0.64, 0.134], [0.86, 0.145], [0.93, 0.138], [0.97, 0.078], [1, 0.043]];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    let k = 0;
    while (k < keys.length - 2 && t > keys[k + 1][0]) k++;
    const [t0, r0] = keys[k], [t1, r1] = keys[k + 1];
    const u = t1 > t0 ? Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : 1;
    pts.push([t, r0 + (r1 - r0) * 0.5 * (1 - Math.cos(Math.PI * u))]);
  }
  return pts;
}

function buildHumanoidFigure(parent, progress) {
  // progress 0 = fully robotic (bare metal), 1 = fully human (silicon skin).
  // Each body region "skins over" at its own threshold, so mid-progress
  // figures read as part-metal cyborgs rather than a uniform blended tint.
  const torsoMat = progress >= 0.1 ? mat.skin : mat.armMetal;
  const headMat = progress >= 0.2 ? mat.skin : mat.armMetal;
  const upperArmMat = progress >= 0.4 ? mat.skin : mat.armMetal;
  const lowerArmMat = progress >= 0.65 ? mat.skin : mat.armMetal;
  const upperLegMat = progress >= 0.45 ? mat.skin : mat.armMetal;
  const lowerLegMat = progress >= 0.7 ? mat.skin : mat.armMetal;

  const footY = 0.02, lowerLegLen = 0.4, upperLegLen = 0.4, torsoLen = 0.51;
  const hipY = footY + lowerLegLen + upperLegLen;
  const shoulderY = hipY + torsoLen;
  const headR = 0.1;
  const headY = shoulderY + 0.06 + headR;
  const shoulderHalfW = 0.16;

  // Phase 14 / Sprint 2 (Piyush, 2026-12-31: "make the robots body
  // anatomically more correct and human-like"). These were uniform-radius
  // cylinders with sphere joints and two rounded boxes for the trunk — the
  // exact construction the seated people were pulled off in Phase 5, for the
  // exact reason recorded there: a limb that is as thick at the shoulder as
  // at the elbow reads as a stitched-together toy, because real limbs taper
  // and carry a muscle belly. They now share that same rig, taperProfile +
  // limbLathe, so one silhouette fix benefits both populations.
  // EVERY JOINT POSITION BELOW IS UNCHANGED. Only the surface between joints
  // moved, and peak radii stay at or near the old cylinder radii, so the
  // figures still stand well inside the 0.42 case radius.
  [-1, 1].forEach(side => {
    const x = side * 0.09;
    const ankleY = footY, kneeY = footY + lowerLegLen, legHipY = hipY;
    rAddTo(parent, 0.11, 0.04, 0.24, lowerLegMat, x, footY / 2, 0.06, 0.012);
    // Calf belly sits high on the shin, quad belly high on the thigh.
    limbLathe(parent, lowerLegMat, [x, ankleY, 0], [x, kneeY, 0],
      taperProfile(0.032, 0.055, 0.72, 0.045), 'leg');
    limbLathe(parent, upperLegMat, [x, kneeY, 0], [x, legHipY, 0],
      taperProfile(0.045, 0.068, 0.62, 0.062), 'leg');
    // Knee sphere kept UNDER both adjacent peak radii so it fills the joint
    // without ballooning past the limb silhouette — the same correction the
    // people's knees needed (Phase 5, 2026-10-10).
    addTo(parent, new THREE.SphereGeometry(0.044, 14, 10), lowerLegMat, x, kneeY, 0);
  });

  // Pelvis and torso as ONE continuous lathe rather than a hip box stacked
  // under a chest box. A single revolve means there is no seam to misalign
  // and no open lathe mouth between the two, and it lets the silhouette carry
  // a real glute flare, waist pinch, chest swell and trapezius rise.
  const trunkBaseY = hipY - 0.08, trunkTopY = shoulderY + 0.055;
  const trunk = limbLathe(parent, torsoMat, [0, trunkBaseY, 0], [0, trunkTopY, 0],
    robotTrunkProfile(), 'torso');
  trunk.scale.z = 0.58; // elliptical section: wider than deep, like a real trunk
  // The hips read as upperLeg material while the chest reads as torso, so the
  // two skin over at different progress thresholds. One lathe cannot carry
  // two materials, so a short sleeve covers the pelvis when they disagree.
  if (upperLegMat !== torsoMat) {
    const hips = limbLathe(parent, upperLegMat, [0, trunkBaseY - 0.004, 0], [0, hipY + 0.07, 0],
      taperProfile(0.088, 0.116, 0.35, 0.097), 'torso');
    hips.scale.z = 0.6;
  }

  [-1, 1].forEach(side => {
    const x = side * shoulderHalfW;
    const elbowY = shoulderY - 0.28, wristY = shoulderY - 0.54;
    // Deltoid: a flattened horizontal oval, not a full sphere. Full spheres
    // read as ball bulges stuck on the shoulder (Phase 5, 2026-10-10).
    const delt = addTo(parent, new THREE.SphereGeometry(0.05, 14, 10), upperArmMat, x, shoulderY, 0);
    delt.scale.set(1.12, 0.78, 1.0);
    limbLathe(parent, upperArmMat, [x, shoulderY, 0], [x, elbowY, 0],
      taperProfile(0.044, 0.049, 0.34, 0.032), 'arm');
    addTo(parent, new THREE.SphereGeometry(0.031, 12, 10), lowerArmMat, x, elbowY, 0);
    limbLathe(parent, lowerArmMat, [x, elbowY, 0], [x, wristY, 0],
      taperProfile(0.034, 0.039, 0.24, 0.023), 'arm');
    rAddTo(parent, 0.06, 0.09, 0.04, lowerArmMat, x, shoulderY - 0.56, 0, 0.014);
  });

  // neck + head. The head is the same sculpted geometry the people use (jaw,
  // brow, nose, cheekbones) rather than a bare sphere — cached and shared, so
  // all 7 reuse the one the seated figures already built. Scaled because the
  // robots are built at headR 0.1 against the people's BODY.headR.
  // Short enough that its top rim finishes inside the head — the sculpted
  // jaw undercuts where a plain sphere did not, so a taller neck showed a
  // hard ring under the chin.
  addTo(parent, new THREE.CylinderGeometry(0.043, 0.047, 0.065, 14), headMat, 0, shoulderY + 0.07, 0);
  const head = addTo(parent, makeHeadGeo(BODY.headR), headMat, 0, headY, 0);
  head.scale.setScalar(headR / BODY.headR);

  // robotic "eye" — reads as exposed sensor tech before the head is fully
  // covered; fades out once the figure is mostly human
  if (progress < 0.5) {
    // On the eye line and proud of the surface. At the old (0, headY,
    // headR-0.02) it sat 0.02 inside a sphere, which the sculpted head's brow
    // and nose now swallow completely.
    addTo(parent, new THREE.SphereGeometry(0.016, 10, 8), mat.goldEmissive, 0, headY + headR * 0.10, headR * 0.86);
  } else {
    // Once the head has skinned over, the single sensor is gone and the
    // sculpted head would otherwise read as a blank mannequin. Same dark
    // sphere the seated people use, scaled to this smaller head.
    [-1, 1].forEach(s => {
      addTo(parent, new THREE.SphereGeometry(0.0125, 14, 12), mat.eye,
        s * headR * 0.37, headY + headR * 0.10, headR * 0.80);
    });
  }
  // hair only on the most human-looking figure — the last, subtle tell that
  // distinguishes it from the merely-well-skinned ones before it
  if (progress >= 0.95) {
    // Matches the seated people's short-hair cap, scaled to this head. The
    // old 0.55*PI sweep reached well below the eye line, which on a round
    // sphere read as hair but on the sculpted head hangs past the temples
    // like a bowl cut.
    addTo(parent, new THREE.SphereGeometry(headR + 0.0075, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.44), mat.hair, 0, headY + 0.027, -0.029);
  }
}

function buildDisplayCabinet(wallX, z, progress) {
  const radius = 0.42;
  const plinthH = 0.12;
  const caseH = 2.0;

  // The wall cuts the circle as a CHORD, not a diameter: 270° of the
  // circle is glass (visible arc, centered on the +X "into the room"
  // direction) and bulges forward to hold the figure; the missing 90°
  // sits behind the wall face, embedded in it. That means the cylinder's
  // true center sits INTO the room (past the wall face) by
  // d = radius * cos(missingHalfAngle) — I had this backwards before
  // (center pulled behind the wall), which put almost the whole "visible"
  // arc behind the opaque wall and left only a sliver actually poking
  // into the room. Fixed: center now sits forward of the wall, so the
  // 270° arc is genuinely the part in front, and the two open glass
  // edges still land exactly on the wall face (x = wallX).
  const missingArc = Math.PI / 2; // 90° hidden behind the wall
  const visibleArc = Math.PI * 2 - missingArc; // 270° glass
  // CylinderGeometry parameterizes its ring as x = r*sin(theta), z = r*cos(theta)
  // (verified directly against its vertex buffer) — so theta=0 points along
  // +Z, not +X. The deepest point of the room-facing bulge is therefore at
  // theta = 90°, and the visible arc must be centered there, not at 0.
  const thetaCenter = Math.PI / 2;
  const thetaStart = thetaCenter - visibleArc / 2, thetaLength = visibleArc;
  const missingHalf = missingArc / 2;
  const centerOffset = radius * Math.cos(missingHalf); // how far INTO the room the true center sits
  const centerX = wallX + centerOffset;
  const seamZOffset = radius * Math.sin(missingHalf); // z-offset of the two glass/wall seams

  // Plinth and cap need a true circular SEGMENT (arc + straight chord),
  // not a pie-slice SECTOR (arc + two radii meeting at the center).
  // CylinderGeometry's partial-circle caps are sectors, and because our
  // center sits forward of the wall, a sector's two radial edges cut
  // across open room space as awkward triangular fins instead of hiding
  // flush against the wall — that's the "partial clockwise run" artifact.
  // A segment's flat edge is a single straight chord between the two arc
  // endpoints, and since both endpoints sit exactly on the wall face
  // (x = wallX), that chord lies entirely in the wall — never exposed.
  function segmentShape() {
    // built point-by-point with the SAME x=r*sin, y=r*cos formula as
    // CylinderGeometry's own ring (THREE.Shape.absarc uses the opposite,
    // standard-math cos/sin convention, which silently produced a shape
    // rotated 90° from the shell — that's why the cap looked "full circle"
    // while the glass beneath it didn't match)
    const shape = new THREE.Shape();
    const steps = 32;
    for (let i = 0; i <= steps; i++) {
      const t = thetaStart + (thetaLength * i) / steps;
      const x = radius * Math.sin(t), y = radius * Math.cos(t);
      if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    }
    return shape;
  }
  // Geometry detail pass (Piyush, 2026-09-25): small bevel on the plinth/cap
  // edges instead of a hard 90° edge. Unlike roundedBoxGeo, ExtrudeGeometry's
  // bevel isn't corrected back to an exact footprint, so this does shrink
  // the profile by ~bevelSize — negligible here (these aren't part of any
  // verified clearance, just static trim against the wall).
  function segmentSolid(depth, material) {
    const geo = new THREE.ExtrudeGeometry(segmentShape(), {
      depth, curveSegments: 32,
      bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 2,
    });
    return new THREE.Mesh(geo, material);
  }

  const plinth = segmentSolid(plinthH, mat.plinth);
  plinth.rotation.x = Math.PI / 2;
  plinth.position.set(centerX, plinthH, z);
  scene.add(plinth);
  [-1, 1].forEach(side => {
    box(0.02, plinthH + 0.02, 0.03, mat.goldEmissive, wallX + 0.01, plinthH / 2, z + side * seamZOffset);
  });

  const shell = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, caseH, 28, 1, true, thetaStart, thetaLength),
    mat.glass
  );
  shell.position.set(centerX, plinthH + caseH / 2, z);
  scene.add(shell);

  const capThickness = 0.05;
  const cap = segmentSolid(capThickness, mat.plinth);
  cap.rotation.x = Math.PI / 2;
  cap.position.set(centerX, plinthH + caseH + capThickness, z);
  scene.add(cap);

  // Curved LED at the TOP of the glass (Piyush, 2026-09-27 — the first
  // attempt at the base was completely invisible: at that height it sat
  // buried inside the OPAQUE plinth disc, which fills the same radius all
  // the way from the wall out to `radius`, not behind transparent glass at
  // all. Up here it's genuinely inside the glass shell, with nothing solid
  // between it and the room, and clear of the opaque cap sitting just
  // above it (cap starts at plinthH+caseH, this sits a bit below that).
  // Also now a REAL light per cabinet, not just emissive trim — Piyush:
  // "make the robots lighten up", i.e. actually illuminate the figure, not
  // just decorate the case. Short range so it stays inside the case rather
  // than spilling into the room; one per cabinet (7 total) stays well
  // inside this file's real-light-count budget. Both the tube and the
  // light are pushed through the same LED-strips appliance/day-night
  // wiring as every other accent (mat.ledStripGlow + robotGalleryLights),
  // not bespoke on/off logic.
  // Piyush (2026-09-27, follow-up): "adding many glowing points made the
  // site laggy again." A real PointLight per cabinet (7 total) was the
  // culprit — three's default forward renderer evaluates every real light
  // for every fragment scene-wide, so light COUNT is what's expensive, not
  // any individual light's range or intensity. Fixed by dropping the
  // per-cabinet light entirely; the emissive tube alone (below) still
  // reads as a lit strip in the dark. See buildRobotGallery for the
  // workaround this enabled: a couple of shared real lights spanning
  // several cabinets each, instead of one per cabinet.
  (function buildTopRimLed() {
    const stripRadius = radius - 0.015, y = plinthH + caseH - 0.06, steps = 32;
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const t = thetaStart + (thetaLength * i) / steps;
      pts.push(new THREE.Vector3(centerX + stripRadius * Math.sin(t), y, z + stripRadius * Math.cos(t)));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, steps, 0.012, 8, false), mat.ledStripGlow);
    scene.add(tube);
  })();

  // usable forward depth, wall face (x = wallX) to the deepest point of
  // the bulge (centerX + radius)
  const forwardDepth = centerOffset + radius;
  const figure = new THREE.Group();
  figure.rotation.y = Math.PI / 2; // face the room (+X), not sideways along the wall
  figure.position.set(wallX + forwardDepth * 0.55, plinthH, z);
  buildHumanoidFigure(figure, progress);
  scene.add(figure);
}

function buildRobotGallery() {
  const wallX = -HW + 0.1;
  const count = 7;
  const startZ = 2.8, spacing = 1.4;
  for (let i = 0; i < count; i++) {
    const z = startZ - i * spacing;
    const progress = i / (count - 1);
    buildDisplayCabinet(wallX, z, progress);
  }
  // Real lights here — first 7 (one per cabinet), then 2 shared ones —
  // both cost the site real lag (Piyush, 2026-09-27, twice). Landed on
  // "only emissive is fine": the glowing tube from buildTopRimLed is the
  // whole fixture now, no PointLight at all. robotGalleryLights stays
  // declared (and wired into the day/night + LED-strip toggle lists) but
  // is intentionally never populated.
}

buildRobotGallery();

// ---------- reception wall (+X): posters, plant shelf, desk, receptionist, door ----------

// Copy reworked against Emperia's Vision.txt (2026-12-27) so the banners say
// what the company actually claims — intelligent environments — rather than
// generic smart-home taglines.
const POSTERS = [
  { title: 'Robotics', sub: 'Physical embodiment and expressive interaction.', icon: 'arm' },
  { title: 'Ambient AI', sub: 'Rooms that observe, interpret and respond.', icon: 'brain' },
  { title: 'Environments', sub: 'A new layer of intelligence for the physical world.', icon: 'city' },
];

function drawIcon(ctx, kind, cx, cy, s) {
  ctx.strokeStyle = '#9fd0e8'; ctx.fillStyle = '#9fd0e8'; ctx.lineWidth = s * 0.06;
  if (kind === 'arm') {
    ctx.beginPath(); ctx.moveTo(cx - s * 0.5, cy + s * 0.5); ctx.lineTo(cx - s * 0.1, cy);
    ctx.lineTo(cx + s * 0.4, cy - s * 0.35); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx - s * 0.5, cy + s * 0.5, s * 0.08, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.arc(cx - s * 0.1, cy, s * 0.06, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + s * 0.4, cy - s * 0.35, s * 0.07, 0, 7); ctx.fill();
  } else if (kind === 'brain') {
    ctx.beginPath(); ctx.arc(cx, cy, s * 0.4, 0, Math.PI * 2); ctx.stroke();
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      ctx.beginPath(); ctx.arc(cx + Math.cos(a) * s * 0.4, cy + Math.sin(a) * s * 0.4, s * 0.04, 0, 7); ctx.fill();
    }
  } else {
    for (let i = 0; i < 4; i++) {
      const bw = s * 0.16, bh = s * (0.3 + i * 0.12);
      ctx.fillRect(cx - s * 0.45 + i * (bw + s * 0.06), cy + s * 0.4 - bh, bw, bh);
    }
  }
}

function buildReceptionWall() {
  const wallX = HW - 0.08;

  // second entry gate ("Right gate"), centered on this wall — no header
  // signage here, and 60% bigger to compensate, per Piyush
  const rightGateScale = 1.6;
  const rightGateHalf = 0.75 * rightGateScale * 2;
  state.exitGate = buildEntryGate(wallX, -1, 0, {
    withHeader: false, scale: rightGateScale, openable: true,
    matLines: ['Back to', 'Exploring More'],
  });

  const deskHalfZ = 1.1; // desk's Z footprint half-extent once rotated to face the room (matches its 2.2 local width)
  // desk sits just beside the Right gate now, decoupled from the posters
  // ("banner") below, which stay put at their original spot per Piyush
  const deskZ = rightGateHalf + deskHalfZ + 0.4;
  const posterZ0 = HD - 2.0 - 1.1 - 0.5; // fixed — original desk-anchored position, kept as-is
  POSTERS.forEach((p, i) => {
    const z = posterZ0 - i * 1.05;
    box(0.05, 0.02, 1.0, mat.goldEmissive, wallX - 0.03, 2.55, z);
    // Drawn at 2x (640x920 for a 0.75x1.05m panel) and context-scaled, so the
    // serif titles stay crisp close up — same supersampling fix the RetroHub
    // screen needed.
    const tex = makeTexture(640, 920, (ctx) => {
      ctx.scale(2, 2);
      const w = 320, h = 460;
      ctx.fillStyle = '#0c0f14'; ctx.fillRect(0, 0, w, h);
      drawIcon(ctx, p.icon, w / 2, h * 0.30, 112);
      ctx.textAlign = 'center';
      ctx.fillStyle = TYPE.gold;
      ctx.font = `700 29px ${TYPE.serif}`;
      ctx.fillText(p.title, w / 2, h * 0.60);
      goldRule(ctx, w / 2 - 30, h * 0.60 + 16, 60, 2);
      ctx.fillStyle = TYPE.textDim; ctx.font = `15px ${TYPE.sans}`;
      wrapText(ctx, p.sub, w / 2, h * 0.70, w - 56, 22);
    });
    const poster = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 1.05), new THREE.MeshBasicMaterial({ map: tex }));
    poster.rotation.y = -Math.PI / 2;
    poster.position.set(wallX - 0.03, 1.85, z);
    scene.add(poster);
  });

  // reception-side plant niche shelf removed per Piyush

  buildDesk(wallX - 1.9, deskZ);
}

// Two-tier reception desk. The old one was a single open slab at counter
// height with the receptionist jammed under it — her forearm came out
// through the front panel and the monitor sat across her face. Now there's a
// low working surface she actually sits at, and a separate raised counter
// facing the visitor that screens it, with her head and shoulders clear
// above the counter.
function buildDesk(x, z) {
  const g = new THREE.Group();
  // group local +Z faces the room (the group is rotated -90° below), so
  // "front" = +Z = visitor side, and she sits at negative Z behind it.
  const COUNTER_FRONT_Z = 0.50;

  // Front + returns + cap, rebuilt with a real curved front corner (Piyush,
  // 2026-09-26: "Build the reception desk's curve as in reference"). The
  // previous round explicitly flagged this as needing the panel deeper than
  // its 0.10m to round into (roundedBoxGeo's radius is capped at half the
  // smallest dimension) — solved here not by deepening the whole panel, but
  // by treating the corner as its own solid wedge (deskCornerShape): a flat
  // front section + a flat side section, exactly as before, joined by a
  // curved corner that's solid between the fillet arc and the UNCHANGED
  // interior boundary (innerX/innerZFront — the exact same numbers the old
  // panel/return used). Nothing about the receptionist-facing interior
  // moves, so the work-surface/monitor/keyboard/chair clearances verified
  // over many earlier rounds are untouched; the fillet can only cut into
  // the corner from the outside, never extend past the old outer footprint
  // (same guarantee roundedBoxGeo already relies on elsewhere in this file).
  const OUTER_X = 1.20, INNER_X = 1.10;
  const INNER_Z_FRONT = COUNTER_FRONT_Z - 0.10; // 0.40 — same as the old panel's inner face
  const OUTER_Z_BACK = -0.05;                    // same as the old returns' back edge
  const CORNER_R = 0.25;
  const flatFrontHalf = OUTER_X - CORNER_R;               // 0.95
  const flatSideFrontZ = COUNTER_FRONT_Z - CORNER_R;      // 0.25
  const flatSideDepth = flatSideFrontZ - OUTER_Z_BACK;    // 0.30
  const flatSideCenterZ = (flatSideFrontZ + OUTER_Z_BACK) / 2;

  const H = DESK_COUNTER_Y - 0.06;
  const bands = [
    { depth: 0.15 * H, yBase: 0, bandMat: mat.deskMarble },
    { depth: 0.40 * H, yBase: 0.15 * H, bandMat: mat.deskWood },
    { depth: 0.45 * H, yBase: 0.55 * H, bandMat: mat.deskMarble },
  ];
  bands.forEach(({ depth, yBase, bandMat }) => {
    const yCenter = yBase + depth / 2;
    rAddTo(g, flatFrontHalf * 2, depth, 0.10, bandMat, 0, yCenter, (COUNTER_FRONT_Z + INNER_Z_FRONT) / 2, 0.03);
    [-1, 1].forEach(s => rAddTo(g, 0.10, depth, flatSideDepth, bandMat,
      s * (OUTER_X + INNER_X) / 2, yCenter, flatSideCenterZ, 0.03));
    [-1, 1].forEach(s => {
      const wedge = extrudeFlat(deskCornerShape(s, OUTER_X, COUNTER_FRONT_Z, CORNER_R, INNER_X, INNER_Z_FRONT), depth, bandMat);
      wedge.position.y = yBase;
      g.add(wedge);
    });
  });

  // cap — same curved outline as the wall, but a single solid slab (no
  // return/interior split needed) since it's not load-bearing structure,
  // just the overhanging marble top
  {
    const CAP_BACK_Z = COUNTER_FRONT_Z - 0.42; // 0.08 — same back edge as the old cap slab
    const Zc = (worldZ) => -worldZ;
    const capShape = new THREE.Shape();
    capShape.moveTo(-OUTER_X, Zc(CAP_BACK_Z));
    capShape.lineTo(-OUTER_X, Zc(flatSideFrontZ));
    capShape.quadraticCurveTo(-OUTER_X, Zc(COUNTER_FRONT_Z), -flatFrontHalf, Zc(COUNTER_FRONT_Z));
    capShape.lineTo(flatFrontHalf, Zc(COUNTER_FRONT_Z));
    capShape.quadraticCurveTo(OUTER_X, Zc(COUNTER_FRONT_Z), OUTER_X, Zc(flatSideFrontZ));
    capShape.lineTo(OUTER_X, Zc(CAP_BACK_Z));
    capShape.closePath();
    const cap = extrudeFlat(capShape, 0.06, mat.deskMarble);
    cap.position.y = DESK_COUNTER_Y - 0.06;
    g.add(cap);
  }

  // Gold trim: skirting line + a line under the counter lip, now following
  // the curved outline — straight along the flat front/side sections
  // (unchanged sizing logic from the pre-curve version) plus a curved segment
  // that actually traces each corner's fillet (ledArcStrip), not a straight
  // chord across it.
  ledStrip(g, flatFrontHalf * 2, 0.03, 0.03, 0, 0.07, COUNTER_FRONT_Z + 0.005, deskGlowLights, { intensity: 0.32, range: 1.7 });
  ledStrip(g, flatFrontHalf * 2, 0.025, 0.025, 0, DESK_COUNTER_Y - 0.085, COUNTER_FRONT_Z + 0.005, deskGlowLights, { intensity: 0.32, range: 1.7 });
  [-1, 1].forEach(s => {
    ledStrip(g, 0.03, 0.03, flatSideDepth, s * OUTER_X, 0.07, flatSideCenterZ, deskGlowLights, { light: false });
    ledStrip(g, 0.025, 0.025, flatSideDepth, s * OUTER_X, DESK_COUNTER_Y - 0.085, flatSideCenterZ, deskGlowLights, { light: false });
    // corner arc — same p0/control/p2 as deskCornerShape's own fillet curve,
    // so the strip is coincident with the surface instead of a straight
    // chord floating off of it.
    const p0 = { x: s * flatFrontHalf, z: COUNTER_FRONT_Z };
    const control = { x: s * OUTER_X, z: COUNTER_FRONT_Z };
    const p2 = { x: s * OUTER_X, z: flatSideFrontZ };
    ledArcStrip(g, p0, control, p2, 0.07, 0.015, deskGlowLights, { light: false });
    ledArcStrip(g, p0, control, p2, DESK_COUNTER_Y - 0.085, 0.0125, deskGlowLights, { light: false });
  });

  // working surface behind the counter, at normal desk height
  rAddTo(g, 2.1, 0.06, 0.75, mat.deskMarble, 0, DESK_WORK_Y - 0.03, -0.18, 0.014);
  [-1, 1].forEach(s => addTo(g, new THREE.BoxGeometry(0.07, DESK_WORK_Y - 0.06, 0.66), mat.chairDark,
    s * 0.98, (DESK_WORK_Y - 0.06) / 2, -0.18));

  // Visitor-facing branding. Was off-centre at x=0.78 on the old all-wood
  // front; the reference centres its monogram on the dark band, so this
  // moves to x=0 and sits at the dark band's own vertical centre (derived
  // from the same H/bH/dH split as frontBandStack, not hardcoded, so it
  // can't drift off-band if those fractions ever change) — enlarged a
  // little too, since the reference's monogram reads as a deliberate focal
  // point, not a small corner badge.
  {
    const H = DESK_COUNTER_Y - 0.06, bandCenterY = 0.15 * H + 0.20 * H;
    const emblem = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.235), new THREE.MeshBasicMaterial({ map: birdLogoTex, transparent: true }));
    emblem.position.set(0, bandCenterY, COUNTER_FRONT_Z + 0.01);
    g.add(emblem);
  }

  // Standing desk plaque (Piyush, 2026-09-25): was a flat decal glued to the
  // counter's vertical front face, which read as a single stuck-on plate.
  // Angled.jpeg shows it as a real freestanding nameplate resting ON the
  // counter's marble cap, tilted back toward the visitor like an actual desk
  // sign. Rebuilt as a small base + a tilted plate hinged at the base's back
  // edge (the pivot sub-group's local y=0 IS that edge, so rotating it tips
  // the plate without also sliding it off the base).
  // Georgia (TYPE.serif) per Piyush — the site's face, and already what every
  // other heading in the room is set in. Canvas doubled so it stays crisp.
  const nameTex = makeTexture(600, 180, (ctx, w, h) => {
    ctx.fillStyle = '#efe8d8'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#1c1712';
    ctx.font = `bold 72px ${TYPE.serif}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('Reception', w / 2, h / 2);
  });
  const plaqueW = 0.42, plaqueH = 0.125, plaqueTh = 0.014;
  const plaque = new THREE.Group();
  addTo(plaque, new THREE.BoxGeometry(plaqueW + 0.08, 0.018, 0.10), mat.goldEmissive, 0, 0.009, 0);
  const plate = new THREE.Group();
  plate.position.set(0, 0.018, -0.012); // pivot sits on the base, toward its back edge
  plate.rotation.x = -0.42;             // tips the face up/back toward the visitor
  addTo(plate, new THREE.BoxGeometry(plaqueW + 0.03, plaqueH + 0.03, plaqueTh + 0.006), mat.goldEmissive, 0, plaqueH / 2, 0);
  addTo(plate, new THREE.BoxGeometry(plaqueW, plaqueH, plaqueTh), new THREE.MeshBasicMaterial({ map: nameTex }), 0, plaqueH / 2, plaqueTh / 2 + 0.004);
  plaque.add(plate);
  // on the counter's marble cap (top = DESK_COUNTER_Y, z 0.08..0.50), set
  // toward the visitor-facing front edge and off-centre — per the reference
  plaque.position.set(-0.75, DESK_COUNTER_Y, COUNTER_FRONT_Z - 0.10);
  g.add(plaque);

  // monitor on the working surface, turned to face her and set off to one
  // side so it doesn't sit across her face from the room
  const monY = DESK_WORK_Y + 0.20;
  rAddTo(g, 0.5, 0.32, 0.03, mat.monitorBody, 0.62, monY, -0.12, 0.01);
  addTo(g, new THREE.BoxGeometry(0.46, 0.28, 0.01), mat.monitorScreen, 0.62, monY, -0.135);
  addTo(g, new THREE.CylinderGeometry(0.025, 0.07, 0.12, 10), mat.monitorBody, 0.62, DESK_WORK_Y + 0.06, -0.12);
  // keyboard, under where her hands land
  addTo(g, new THREE.BoxGeometry(0.42, 0.02, 0.15), mat.chairDark, 0, DESK_WORK_Y + 0.01, -0.22);

  const chair = new THREE.Group();
  addTo(chair, new THREE.CylinderGeometry(0.23, 0.23, 0.05, 14), mat.chairDark, 0, DESK_SEAT_Y - 0.025, 0);
  addTo(chair, new THREE.CylinderGeometry(0.04, 0.04, DESK_SEAT_Y - 0.09, 8), mat.chairDark, 0, (DESK_SEAT_Y - 0.05) / 2, 0);
  addTo(chair, new THREE.CylinderGeometry(0.28, 0.28, 0.04, 14), mat.chairDark, 0, 0.02, 0);
  rAddTo(chair, 0.60, 0.62, 0.06, mat.chairDark, 0, DESK_SEAT_Y + 0.33, -0.27, 0.03, -0.14);
  chair.position.set(0, 0, -0.78);
  g.add(chair);

  // Floor LED loop hugging the desk's actual footprint (Piyush, 2026-09-25:
  // the first pass floated too far out to read as "around the desk" — tightened
  // to a small margin past the returns' outer face (±1.20) and the chair's
  // back (~-1.08) to the counter front (0.50), and brightened.
  floorLedLoop(g, 0, -0.29, 2.5, 1.68, deskGlowLights, { intensity: 0.4, range: 1.8, lightY: 0.05 });

  g.rotation.y = -Math.PI / 2;
  g.position.set(x, 0, z);
  scene.add(g);

  // The receptionist uses the same verified seated rig as everyone else.
  // buildSeatedPerson adds straight to the scene, so her world placement is
  // the desk's local (0, -0.78) run through the group's -90° rotation:
  // local -Z maps to world +X, i.e. she ends up between desk and wall.
  // a lady in a white dress, per Piyush: white bodice and skirt (the skirt
  // is the 'shorts' thigh treatment, so her lower legs stay bare), long hair
  state.receptionist = buildSeatedPerson(x + 0.78, z, DESK_SEAT_Y, -Math.PI / 2, {
    shirtType: 'tshirt', shirtMat: mat.dressWhite, pantsType: 'shorts', pantsMat: mat.dressWhite,
    hair: 'long', armPose: 'desk', namasteGreet: true, skirt: true,
  });
  state.receptionist.group.userData.interactable = 'receptionist';
}

buildReceptionWall();

// ---------- UniHub origin-story manual (Phase 10, Piyush's todo 2026-12-26) ----------
// A book on the coffee table, replacing the old flat placeholder box. Click
// zooms the camera in on a separate page-plane with the story text — same
// scripted-view + canvas-texture pattern as the receptionist card / plinth
// touchscreen, just without a physical hand-off (nothing to carry to the
// camera; the book itself never leaves the table).
// Piyush (2026-12-27) on the first version — a single translucent dark panel
// floating over the sofa: "I was not expecting this weird harry potter shit."
// Rebuilt as an actual printed brochure: two opaque paper pages on their own
// hinges that swing open when the book is clicked. Cream stock with dark text
// rather than the room's dark-on-gold UI palette, so it reads as paper and
// fully occludes the people sitting behind it.
//
// Copy is split across both pages deliberately — the old version put
// everything in the top half of one panel and left the bottom 50% empty.
// Meetup date is 5 September 2026, confirmed by Piyush 2026-12-27 (his todo
// file's "5th Sept, 1016" was a typo).
// This is showroom copy a visitor reads while standing in the room, so it
// has to read as pride, not as a correction.
//
// It went wrong once in each direction. First it claimed UniHub was "the hub
// at the centre of the Emperia Automation Ecosystem", which overstates it —
// Emperia's Vision.txt lists UniHub/RetroHub as ONE entry point alongside
// HoloLoc, Omni and the robotics work, and warns against bundling them. The
// fix for that was then written as "Emperia's first step, NOT its centre",
// which is accurate and completely wrong for a brochure: it opens by
// telling the reader what the product isn't.
// Correct framing: UniHub is the beginning and the foundation. Say that
// plainly and positively, and let the other products stand on it rather
// than be contrasted against it.
const BROCHURE_LEFT = {
  kicker: 'Feb 2026 - Sept 2026',
  title: 'The Journey of UniHub',
  body: [
    'UniHub is where Emperia began: The first product we shipped, and the one that proved the rest was possible.',
    'It gave every device in a home one shared language, so lights, plugs and appliances all answer to a single system.',
    'Everything since, from RetroHub and HoloLoc to Omni and the robots around you, is built on the foundation UniHub laid.',
  ],
};
const BROCHURE_RIGHT = {
  heading: 'The First Scrum',
  body: [
    'It was built by the same team seated around this room.',
    'On the 5th of September 2026, they held their first complete team meetup and scrum. That was the day the project, and the way this team works together, properly began.',
    'A room of specialists walked in that morning. One team, with one shared product, walked out.',
  ],
  closing: 'Piyush still holds a model of it today, on the sofa behind you.',
  footer: 'Emperia Smart Solutions',
};

const BROCHURE_RIGHT_KICKER = 'Where it began';

// Piyush (2026-12-27): the table prop was a closed dark-cover book, which
// looked like a different object to the cream brochure it turned into —
// "make it the same open book style what gets picked up." There is no
// separate prop any more: the brochure itself LIVES on the table, lying open
// but small, and clicking lifts that same object to reading height. One
// object throughout, so nothing can swap under the visitor's eye.

const BROCHURE_PAGE_W = 720, BROCHURE_PAGE_H = 900; // canvas px per page
const BROCHURE_W = 0.72, BROCHURE_H = 0.90;         // metres per page

const PAPER = '#f2e9d6', INK = '#2b211a', INK_SOFT = '#5c4c3c', RULE = '#b8863f';

// Shared page furniture: paper fill, a gold rule inset from the edge, and the
// spine-side shading that makes the two planes read as one folded sheet.
function brochurePageBase(ctx, w, h, spineSide) {
  ctx.fillStyle = PAPER; ctx.fillRect(0, 0, w, h);
  const shade = ctx.createLinearGradient(spineSide === 'left' ? 0 : w, 0, spineSide === 'left' ? 70 : w - 70, 0);
  shade.addColorStop(0, 'rgba(90,70,45,0.22)');
  shade.addColorStop(1, 'rgba(90,70,45,0)');
  ctx.fillStyle = shade; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(184,134,63,0.45)'; ctx.lineWidth = 3;
  ctx.strokeRect(34, 34, w - 68, h - 68);
}

function drawBrochureLeft(ctx, w, h) {
  brochurePageBase(ctx, w, h, 'right');
  const x = 76, maxW = w - 152;
  ctx.textAlign = 'left';
  drawKicker(ctx, BROCHURE_LEFT.kicker, x, 128, 19, RULE);
  ctx.fillStyle = INK;
  ctx.font = `700 52px ${TYPE.serif}`;
  let y = wrapTextLeft(ctx, BROCHURE_LEFT.title, x, 196, maxW, 60);
  goldRule(ctx, x, y + 36, 150);
  y += 100;
  ctx.fillStyle = INK_SOFT;
  ctx.font = `27px ${TYPE.sans}`;
  BROCHURE_LEFT.body.forEach((para, i) => {
    if (i > 0) y += 24;
    y = wrapTextLeft(ctx, para, x, y, maxW, 40) + 40;
  });
}

function drawBrochureRight(ctx, w, h) {
  brochurePageBase(ctx, w, h, 'left');
  const x = 76, maxW = w - 152;
  ctx.textAlign = 'left';
  drawKicker(ctx, BROCHURE_RIGHT_KICKER, x, 104, 19, RULE);
  ctx.fillStyle = INK;
  ctx.font = `700 40px ${TYPE.serif}`;
  let y = 160;
  ctx.fillText(BROCHURE_RIGHT.heading, x, y);
  goldRule(ctx, x, y + 28, 150);
  y += 96;
  ctx.fillStyle = INK_SOFT;
  ctx.font = `27px ${TYPE.sans}`;
  BROCHURE_RIGHT.body.forEach((para, i) => {
    if (i > 0) y += 24;
    y = wrapTextLeft(ctx, para, x, y, maxW, 40) + 40;
  });
  y += 26;
  ctx.fillStyle = INK;
  ctx.font = `italic 29px ${TYPE.serif}`;
  wrapTextLeft(ctx, BROCHURE_RIGHT.closing, x, y, maxW, 42);
  // Footer pinned to the page's own bottom margin, so the lower third carries
  // weight instead of trailing off empty.
  ctx.strokeStyle = 'rgba(184,134,63,0.5)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(x, h - 118); ctx.lineTo(w - x, h - 118); ctx.stroke();
  drawKicker(ctx, BROCHURE_RIGHT.footer, x, h - 84, 17, RULE);
}

// Each page hangs off its own hinge at the spine (the plane is offset half a
// page-width from the pivot), so rotating the pivot swings the page open
// around the fold rather than spinning it about its own centre.
function buildBrochure(x, y, z) {
  const group = new THREE.Group();
  group.position.set(x, y, z);
  const pages = [
    { side: -1, draw: drawBrochureLeft },
    { side: 1, draw: drawBrochureRight },
  ].map(({ side, draw }) => {
    const tex = makeTexture(BROCHURE_PAGE_W, BROCHURE_PAGE_H, (c, cw, ch) => draw(c, cw, ch));
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(BROCHURE_W, BROCHURE_H),
      new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }),
    );
    mesh.position.x = side * BROCHURE_W / 2;
    const pivot = new THREE.Group();
    pivot.add(mesh);
    group.add(pivot);
    return { pivot, side };
  });
  // Tagged on the group, so a click anywhere on either page walks up to it.
  // Always in the scene now — this IS the object sitting on the coffee table.
  group.userData.interactable = 'manual';
  scene.add(group);
  return { group, pages };
}

// Piyush (2026-12-27): "we click the brochure and the white book appears out
// of nowhere and opens" — it used to pop in, already at full size and in its
// final position, which read as a UI panel rather than the book being picked
// up. It now plays as two staged beats, the way the receptionist's card
// animates out of her hand: the closed brochure LIFTS off the table (rising
// to reading height while it rotates upright and scales up from the book
// prop's own footprint), and only once it's settled do the pages open.
// Reversed on exit — close, then lower back down and hand the table prop back.
const BROCHURE_RISE_DUR = 0.8;
// Resting shape (Piyush, 2026-12-27) — got this wrong twice, in opposite
// directions, so the actual geometry is worth stating plainly. A real open
// book on a table is a shallow VALLEY: the gutter at the spine is the
// LOWEST point and sits on the table, and the two page blocks rise away
// from it toward their outer edges. Attempt one had the valley but at 0.55
// rad (31deg) it read as a pamphlet standing on its crease; attempt two
// "corrected" it into a tent peaking at the spine, which is upside down.
// Correct version: valley, shallow, gutter resting on the tabletop.
// Rotating each pivot by -side raises the outer edges; there is no lift to
// apply, because the gutter IS the contact point.
// That slope doubles as the opening animation's start state — picking the
// brochure up flattens it into a full spread as it rises.
const BROCHURE_REST_SCALE = 0.33;  // ~0.48m across — an art book on a coffee table
const BROCHURE_REST_PITCH = -Math.PI / 2; // lying flat on the tabletop
const BROCHURE_REST_BULGE = 0.13;  // radians each page rises from the gutter (~7.5deg)

// phase: 'idle' | 'rising' | 'opening' | 'open' | 'closing' | 'lowering'
let brochurePhase = 'idle', brochureT = 0;
const brochureRestPos = new THREE.Vector3();

const smoothstep = (p) => p * p * (3 - 2 * p);

// Lift and open are the same motion: as the brochure rises, rotates upright
// and scales up, the spine bulge flattens out into a full spread.
function applyBrochureRise(ease) {
  const { group, pages } = state.brochure;
  group.position.lerpVectors(brochureRestPos, MANUAL_PAGE_POS, ease);
  group.rotation.x = BROCHURE_REST_PITCH * (1 - ease);
  group.scale.setScalar(BROCHURE_REST_SCALE + (1 - BROCHURE_REST_SCALE) * ease);
  const bulge = (1 - ease) * BROCHURE_REST_BULGE;
  pages.forEach(p => { p.pivot.rotation.y = -p.side * bulge; });
}

// Puts the brochure back to how it sits on the coffee table.
function restBrochure() {
  applyBrochureRise(0);
}

function updateBrochure(dt) {
  if (!state.brochure || brochurePhase === 'idle' || brochurePhase === 'open') return;
  brochureT = Math.min(1, brochureT + dt / BROCHURE_RISE_DUR);
  const e = smoothstep(brochureT);
  if (brochurePhase === 'rising') {
    applyBrochureRise(e);
    if (brochureT >= 1) brochurePhase = 'open';
  } else if (brochurePhase === 'lowering') {
    applyBrochureRise(1 - e);
    if (brochureT >= 1) { brochurePhase = 'idle'; restBrochure(); }
  }
}

function enterManual() {
  brochurePhase = 'rising'; brochureT = 0;
  restBrochure();
  enterScriptedView('manual', MANUAL_CAM_POS, MANUAL_PAGE_POS, 0.9, () => {
    document.getElementById('wall-back-btn').classList.add('visible');
  });
}

function exitManual() {
  exitScriptedView('manual', () => {
    brochurePhase = 'lowering'; brochureT = 0;
    document.getElementById('wall-back-btn').classList.remove('visible');
  });
}

// ---------- sofa + coffee table + rug ----------

function buildSofaArea() {
  const centerX = SOFA_CENTER_X, sofaZ = SOFA_Z;
  // U-shaped sectional: long sofa behind the coffee table, two shorter pieces
  // flanking the table on either side (per Piyush — they were previously
  // both placed behind the long sofa instead of beside the table).
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(6.2, 3.2), mat.rug);
  rug.rotation.x = -Math.PI / 2;
  // FLOOR_TOP, not 0.01 — the floor slab's surface is at 0.025, so a rug at
  // 0.01 sits buried inside it and never renders
  rug.position.set(centerX, FLOOR_TOP + 0.005, SOFA_BACK_Z + 1.15);
  scene.add(rug);

  const seatH = 0.42, seatTh = 0.35;
  const backH = 0.55, backY = seatH + 0.1 + backH / 2;

  // ONE CONTINUOUS SECTIONAL (Piyush, Sprint 3: "it appears broken on the
  // side sofas... make them continuous long instead of breaking them").
  // It used to be three abutting seat blocks plus three separate backrests.
  // Butted boxes already showed their joins; once they became superellipsoids
  // — which draw in toward their ends — each join opened into an actual
  // notch. A sectional is a single piece of upholstery, so the seat, its
  // base and the backrest are each now ONE extrusion across the whole U.
  // There is no internal seam left that could show.
  // Footprint, world XZ. The U opens toward +Z, around the coffee table.
  const xL = centerX - MAIN_W / 2 - SEAT_DEPTH, xl = centerX - MAIN_W / 2;
  const xr = centerX + MAIN_W / 2, xR = centerX + MAIN_W / 2 + SEAT_DEPTH;
  const z0 = SOFA_BACK_Z, zM = SOFA_BACK_Z + SEAT_DEPTH, zA = SOFA_BACK_Z + ARM_LEN;

  // Inset by the bevel, and Z negated, per softSlabGeo's contract. The notch
  // between the arms is a hole in the material, so its edges inset the
  // opposite way to the outer ones.
  const seatU = (b) => [
    [xL + b, -(z0 + b)], [xR - b, -(z0 + b)], [xR - b, -(zA - b)],
    [xr + b, -(zA - b)], [xr + b, -(zM + b)], [xl - b, -(zM + b)],
    [xl - b, -(zA - b)], [xL + b, -(zA - b)],
  ];
  const SEAT_BEV = 0.11;
  softSlab(seatU(SEAT_BEV), seatTh, SEAT_BEV, 0.16, mat.sofa, seatH / 2 + 0.1);
  softSlab(seatU(0.025), 0.06, 0.015, 0.05, mat.chairDark, 0.05);

  // Backrests stay THREE SEPARATE PANELS — one long, two short on the arms —
  // even though the seat below them is continuous. Piyush, after seeing the
  // wrapped version: "now the sofa's backrest appear end to end continous. I
  // want it to instead have same structure of front sofa, that is 1 long
  // sofa and 2 short sofas beside it on both sides." So the SEAT is one
  // piece, which is what fixed the notches, and the backs read as three
  // pieces, which is what gives the set its structure. Same pillow() the
  // visitor set uses, at the same squareness, so both sofas match.
  pillow(MAIN_W, backH, BACK_TH, mat.sofa, centerX, backY, SOFA_BACK_Z + BACK_TH / 2, 0, 0.3);
  [-1, 1].forEach(s => {
    pillow(BACK_TH, backH, ARM_LEN, mat.sofa,
      centerX + s * (MAIN_W / 2 + SEAT_DEPTH - BACK_TH / 2), backY, SOFA_BACK_Z + ARM_LEN / 2, 0, 0.3);
  });

  // Back cushions — only in the stretches of seat nobody occupies, since a
  // cushion deep enough to look right will otherwise clip the sitter's back.
  const cushY = SEAT_TOP_Y + 0.11;
  pillow(0.34, 0.22, 0.16, mat.cushion, centerX - 1.38, cushY, SOFA_BACK_Z + BACK_TH + 0.08, 0, 0.5);
  pillow(0.34, 0.22, 0.16, mat.cushion, centerX + 1.55, cushY, SOFA_BACK_Z + BACK_TH + 0.08, 0, 0.5);
  pillow(0.16, 0.22, 0.34, mat.cushion, centerX + 2.29, cushY, SOFA_BACK_Z + 0.80, 0, 0.5);
  pillow(0.16, 0.22, 0.34, mat.cushion, centerX - 2.29, cushY, SOFA_BACK_Z + 2.00, 0, 0.5);

  // Coffee table — same 0.25m gap to the long sofa and to both arm sofas.
  const tableY = 0.42;
  // the clear span between the two arm sofas' inner faces is exactly MAIN_W
  const tableW = MAIN_W - TABLE_GAP * 2;
  const tableD = 1.1;
  const tableZ = TABLE_NEAR_Z + tableD / 2;
  rbox(tableW, 0.06, tableD, mat.woodTable, centerX, tableY, tableZ, 0, 0.018);
  // legs inset well clear of where the arm-sofa sitters' shins come down
  [[-1.05, -0.38], [1.05, -0.38], [-1.05, 0.38], [1.05, 0.38]].forEach(([dx, dz]) => {
    rbox(0.05, tableY - 0.05, 0.05, mat.woodTable, centerX + dx, (tableY - 0.05) / 2, tableZ + dz, 0, 0.012);
  });
  // Where the UniHub brochure rests on the table — the brochure itself is
  // built after this function returns, since it needs this position.
  state.manualRestPos = new THREE.Vector3(centerX - 0.55, tableY + 0.04, tableZ + 0.18);
  // the two mini pots that flanked this sofa set were removed per Piyush

  // full-size plants at the window-wall corners behind the sofa — kept
  calatheaPlant(HW - 0.6, -HD + 0.6, 1.2);
  calatheaPlant(-0.5, -HD + 0.5, 1.1);
}

buildSofaArea();

// Brochure opens above the table, at the same x/z the book itself sits at.
// Camera sits level with its centre on the open-floor side (away from the
// sofa) and close enough that the spread fills most of the frame — the first
// version sat back at 1.5m and read as a small panel lost against the people
// behind it.
const MANUAL_PAGE_POS = new THREE.Vector3(state.manualRestPos.x, 1.18, state.manualRestPos.z);
const MANUAL_CAM_POS = new THREE.Vector3(MANUAL_PAGE_POS.x, MANUAL_PAGE_POS.y, MANUAL_PAGE_POS.z + 1.18);
state.brochure = buildBrochure(MANUAL_PAGE_POS.x, MANUAL_PAGE_POS.y, MANUAL_PAGE_POS.z);
// No vertical offset: the gutter is the book's lowest point and rests
// directly on the tabletop, with the pages rising away from it.
brochureRestPos.copy(state.manualRestPos);
restBrochure(); // sits open on the coffee table until clicked

// ---------- visitor's sofa (vacant, against the front wall) ----------
// Called the "visitor's sofa" by Piyush. Added after the front-wall door was
// removed; each side sofa is exactly as wide as that door was, and the whole
// set was later widened 50%. Nobody sits here, so it carries no
// occupancy constraints — but it reuses the same SEAT_DEPTH/BACK_TH as the
// main sectional so the two read as matching furniture.

function buildVisitorSofaSet() {
  const cx = 0;
  const backZ = HD - 0.3;        // back plane, just off the front wall
  const mainW = 4.8;             // widened 50% per Piyush (was 3.2)
  const armW = FRONT_ARM_W;      // = the removed door's width
  const seatH = 0.42, seatTh = 0.35;
  const backH = 0.55, backY = seatH + 0.1 + backH / 2;
  // everything runs in -Z from the back plane, i.e. the set faces the room
  const longFrontZ = backZ - SEAT_DEPTH;
  const tableFarZ = longFrontZ - TABLE_GAP;
  const tableZ = tableFarZ - armW / 2;

  const rug = new THREE.Mesh(new THREE.PlaneGeometry(6.0, 2.3), mat.rug);
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(cx, FLOOR_TOP + 0.005, backZ - 1.05);
  scene.add(rug);

  function sofaSeat(sx, sz, w, d) {
    // upholstered cushion: heavily rounded so it reads soft, not as a block
    pillow(w, seatTh, d, mat.sofa, sx, seatH / 2 + 0.1, sz, 0, 0.33);
    rbox(w * 0.98, 0.06, d * 0.98, mat.chairDark, sx, 0.05, sz, 0, 0.02);
  }

  // long sofa, back to the wall
  sofaSeat(cx, backZ - SEAT_DEPTH / 2, mainW, SEAT_DEPTH);
  pillow(mainW, backH, BACK_TH, mat.sofa, cx, backY, backZ - BACK_TH / 2, 0, 0.3);

  // Side sofas. At only 1.1 wide they're too short to butt against the long
  // sofa AND still leave room for a table, so they flank the table instead —
  // their outer edges line up with the long sofa's ends.
  const armSeatX = mainW / 2 - SEAT_DEPTH / 2;
  [-1, 1].forEach(s => {
    sofaSeat(cx + s * armSeatX, tableZ, SEAT_DEPTH, armW);
    pillow(BACK_TH, backH, armW, mat.sofa, cx + s * (mainW / 2 - BACK_TH / 2), backY, tableZ, 0, 0.3);
    pillow(0.16, 0.22, 0.34, mat.cushion, cx + s * (armSeatX + 0.19), SEAT_TOP_Y + 0.11, tableZ, 0, 0.5);
  });

  const cushY = SEAT_TOP_Y + 0.11;
  [-1.75, -1.05, -0.35, 0.35, 1.05, 1.75].forEach(dx =>
    pillow(0.34, 0.22, 0.16, mat.cushion, cx + dx, cushY, backZ - BACK_TH - 0.08, 0, 0.5));

  // Centre table — still derived so the gap to the long sofa and to both
  // side sofas stays equal (Piyush's equal-gap rule from the main set); it
  // therefore grows with the wider set rather than by a fixed percentage.
  const tableY = 0.42;
  const tableW = (armSeatX - SEAT_DEPTH / 2) * 2 - TABLE_GAP * 2;
  const legDX = tableW / 2 - 0.25;
  rbox(tableW, 0.06, armW, mat.woodTable, cx, tableY, tableZ, 0, 0.018);
  [[-legDX, -0.38], [legDX, -0.38], [-legDX, 0.38], [legDX, 0.38]].forEach(([dx, dz]) => {
    rbox(0.05, tableY - 0.05, 0.05, mat.woodTable, cx + dx, (tableY - 0.05) / 2, tableZ + dz, 0, 0.012);
  });
  box(0.22, 0.03, 0.15, mat.wallDark, cx - 0.12, tableY + 0.045, tableZ - 0.12);
  // the pot plants that flanked this set were removed per Piyush
}

buildVisitorSofaSet();

// ---------- autonomous UGV robot ----------
// Lives in the front-left corner (its charging dock) and patrols the open
// floor, per Piyush. The waypoint loop is checked against the room's actual
// furniture in the verification sweep, not eyeballed.

const ugv = {
  group: null, wheels: [], lidar: null, leg: 0, t: 0, speed: 0.62, active: BOOT_MODE === 'day', dancing: false, danceT: 0,
  // one-time "notice the camera" reaction state
  seeking: false, seekPhase: null, seekT: 0, seekBase: null, seekTarget: null, seekReturnTarget: null, seekReturnIdx: 0,
  seekStuckT: 0, seekLastDist: null,
};

// Corner the dock sits in: front wall (+Z) meets the RECEPTION wall (+X),
// per Piyush — not the entrance-gate side.
const DOCK_X = 6.00, DOCK_Z = 10.00;

// The visitor's sofa blocks the whole front-centre of the room (z >= 8.05
// between x -2.4 and 2.4), so the loop crosses back in FRONT of it rather
// than along the front wall.
const UGV_ROUTE = [
  [6.00, 9.80],    // on the dock
  [4.30, 9.80],
  [3.30, 7.20],
  [3.20, -3.00],
  [-4.60, -3.00],
  [-4.60, 7.20],
  [3.10, 7.30],
];

// Docking polish (Piyush, 2026-09-27). DOCK_HEADING=0 is the heading the
// group is already built at (rotation.y is never touched before the first
// patrol move), i.e. backed against the front wall facing into the room —
// that's the canonical "parked" pose it should always square up to,
// regardless of which leg of the route it retreated from. Inside
// DOCK_APPROACH_RADIUS of the dock point it switches from "drive toward the
// dock" to "ease into the exact parked pose".
const DOCK_HEADING = 0;
const DOCK_APPROACH_RADIUS = 0.55;

function buildUGVDock() {
  rbox(0.78, 0.05, 0.56, mat.chairDark, DOCK_X, FLOOR_TOP + 0.025, DOCK_Z, 0, 0.015);
  box(0.62, 0.012, 0.10, mat.goldEmissive, DOCK_X, FLOOR_TOP + 0.052, DOCK_Z - 0.16);
  // low back plate, right against the front wall so the docked robot clears it
  rbox(0.78, 0.36, 0.05, mat.wallDark, DOCK_X, 0.2, HD - 0.115, 0, 0.015);
  box(0.5, 0.03, 0.03, mat.goldEmissive, DOCK_X, 0.33, HD - 0.15);
}

function buildUGV() {
  const g = new THREE.Group();

  // chassis + upper deck. Geometry detail pass (Piyush, 2026-09-25): rAddTo
  // instead of BoxGeometry — roundedBoxGeo scales to fit the exact
  // w x h x d requested, so the chassis's nominal 0.50 x 0.72 footprint
  // (what the route-clearance sweep vs 315 obstacles was checked against)
  // is unchanged; rounding only removes material from the corners.
  rAddTo(g, 0.50, 0.16, 0.72, mat.chairDark, 0, 0.17, 0, 0.03);
  rAddTo(g, 0.44, 0.06, 0.60, mat.armMetal, 0, 0.27, 0, 0.02);
  // gold beltline + front bumper light bar
  addTo(g, new THREE.BoxGeometry(0.515, 0.022, 0.62), mat.goldEmissive, 0, 0.235, 0);
  addTo(g, new THREE.BoxGeometry(0.34, 0.045, 0.025), mat.goldEmissive, 0, 0.19, -0.37);

  // wheels — axles along X, so they roll about X
  [-1, 1].forEach(sx => [-1, 1].forEach(sz => {
    const w = addTo(g, new THREE.CylinderGeometry(0.095, 0.095, 0.06, 14), mat.wallDark,
      sx * 0.265, 0.095, sz * 0.23, 0, 0, Math.PI / 2);
    ugv.wheels.push(w);
  }));

  // sensor mast + rotating lidar head
  addTo(g, new THREE.CylinderGeometry(0.028, 0.032, 0.20, 14), mat.armMetal, 0, 0.40, 0.06);
  const lidar = new THREE.Group();
  lidar.position.set(0, 0.55, 0.06);
  addTo(lidar, new THREE.CylinderGeometry(0.085, 0.09, 0.07, 14), mat.chairDark, 0, 0, 0);
  addTo(lidar, new THREE.CylinderGeometry(0.075, 0.075, 0.022, 14), mat.goldEmissive, 0, 0.045, 0);
  addTo(lidar, new THREE.SphereGeometry(0.08, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat.armMetal, 0, 0.056, 0);
  // the scanning emitter, so the rotation is readable
  addTo(lidar, new THREE.BoxGeometry(0.02, 0.03, 0.09), mat.goldEmissive, 0, 0.045, 0.06);
  g.add(lidar);
  ugv.lidar = lidar;

  // Emperia bird badge lying flat on the deck
  const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.147),
    new THREE.MeshBasicMaterial({ map: birdLogoTex, transparent: true }));
  badge.rotation.x = -Math.PI / 2;
  badge.rotation.z = Math.PI;
  badge.position.set(0, 0.302, -0.12);
  g.add(badge);

  g.position.set(UGV_ROUTE[0][0], 0, UGV_ROUTE[0][1]);
  g.userData.interactable = 'ugv';
  scene.add(g);
  ugv.group = g;
}

// One-time "notice the camera" reaction (Piyush, 2026-09-27): click ->
// vibrate in place -> lidar turns to face wherever the camera is right now
// -> drives there -> once arrived, eases back to the NEAREST point on its
// own route (not a snap-teleport onto it) and resumes normal patrol from
// there. The target is captured once at click time and never re-read, so a
// camera move mid-reaction doesn't redirect it.
const UGV_NOTICE_VIBRATE_DUR = 0.5, UGV_NOTICE_LOOK_DUR = 0.9;
function playUGVNotice() {
  if (!ugv.group || ugv.seeking || ugv.dancing || !ugv.active) return;
  ugv.seeking = true;
  ugv.seekPhase = 'vibrate';
  ugv.seekT = 0;
  ugv.seekBase = { x: ugv.group.position.x, z: ugv.group.position.z };
  ugv.seekTarget = { x: camera.position.x, z: camera.position.z };
}

function updateUGVSeeking(dt) {
  ugv.group.position.y = 0;
  ugv.seekT += dt;

  if (ugv.seekPhase === 'vibrate') {
    ugv.group.position.x = ugv.seekBase.x + Math.sin(ugv.seekT * 60) * 0.004;
    ugv.group.rotation.z = Math.sin(ugv.seekT * 50) * 0.016;
    if (ugv.seekT >= UGV_NOTICE_VIBRATE_DUR) {
      ugv.group.position.x = ugv.seekBase.x;
      ugv.group.rotation.z = 0;
      ugv.seekPhase = 'look'; ugv.seekT = 0;
    }
    return;
  }

  if (ugv.seekPhase === 'look') {
    const dx = ugv.seekTarget.x - ugv.group.position.x, dz = ugv.seekTarget.z - ugv.group.position.z;
    // lidar rotation is local to the chassis, so subtract the chassis's own heading
    const targetLocal = Math.atan2(dx, dz) - ugv.group.rotation.y;
    let d = targetLocal - ugv.lidar.rotation.y;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    ugv.lidar.rotation.y += d * Math.min(1, dt * 4);
    if (ugv.seekT >= UGV_NOTICE_LOOK_DUR) { ugv.seekPhase = 'drive'; ugv.seekT = 0; ugv.seekStuckT = 0; ugv.seekLastDist = null; }
    return;
  }

  // 'drive' (toward the captured camera position) and 'return' (from there
  // back to the nearest route waypoint) share the same steer-and-move logic.
  const target = ugv.seekPhase === 'drive' ? ugv.seekTarget : ugv.seekReturnTarget;
  const dx = target.x - ugv.group.position.x, dz = target.z - ugv.group.position.z;
  const dist = Math.hypot(dx, dz);
  // The room spans ~13.5x21m, so a legitimate cross-room seek can take way
  // longer than any fixed timeout — a flat elapsed-time cap either cuts
  // real journeys short or, sized generously enough not to, does nothing
  // useful. Track actual PROGRESS instead: if dist-to-target hasn't
  // meaningfully shrunk in a few seconds, it's genuinely stuck (e.g. the
  // 0.08 arrival radius sitting inside an obstacle's inflated no-go margin,
  // when the captured target is right against a furniture edge) rather than
  // just still travelling.
  if (ugv.seekLastDist === null || dist < ugv.seekLastDist - 0.02) {
    ugv.seekLastDist = dist;
    ugv.seekStuckT = 0;
  } else {
    ugv.seekStuckT += dt;
  }
  if (dist < 0.08 || ugv.seekStuckT > 6) {
    if (ugv.seekPhase === 'drive') {
      let bestIdx = 0, bestDist = Infinity;
      UGV_ROUTE.forEach((p, i) => {
        const dd = Math.hypot(p[0] - ugv.group.position.x, p[1] - ugv.group.position.z);
        if (dd < bestDist) { bestDist = dd; bestIdx = i; }
      });
      ugv.seekReturnIdx = bestIdx;
      ugv.seekReturnTarget = { x: UGV_ROUTE[bestIdx][0], z: UGV_ROUTE[bestIdx][1] };
      ugv.seekPhase = 'return';
      ugv.seekStuckT = 0; ugv.seekLastDist = null;
    } else {
      ugv.leg = ugv.seekReturnIdx; ugv.t = 0;
      ugv.seeking = false;
    }
    return;
  }
  // The straight beeline toward an arbitrary camera position (unlike the
  // pre-authored UGV_ROUTE patrol legs) can cross straight through the
  // room's furniture rects — Piyush (2026-09-27): "sometimes moves through
  // solid items... deviate and autonavigate new path towards the user."
  // Blend the direct heading with a repulsion vector away from every
  // furniture rect (ugvAvoidanceVector) so it curves around obstacles
  // instead of beelining through them, then hard-clamp its position outside
  // every rect as a backstop in case the blended heading still grazes one.
  const avoid = ugvAvoidanceVector(ugv.group.position.x, ugv.group.position.z);
  let dirX = dx / dist + avoid.x * 1.2, dirZ = dz / dist + avoid.z * 1.2;
  const dirLen = Math.hypot(dirX, dirZ) || 1;
  dirX /= dirLen; dirZ /= dirLen;
  const step = Math.min(ugv.speed * dt, dist);
  ugv.group.position.x += dirX * step;
  ugv.group.position.z += dirZ * step;
  ugvClampOutsideObstacles(ugv.group.position);
  const headingTarget = Math.atan2(dirX, dirZ);
  let hd = headingTarget - ugv.group.rotation.y;
  while (hd > Math.PI) hd -= Math.PI * 2;
  while (hd < -Math.PI) hd += Math.PI * 2;
  ugv.group.rotation.y += hd * Math.min(1, dt * 4);
  const roll = (ugv.speed * dt) / 0.095;
  ugv.wheels.forEach(w => { w.rotation.x += roll; });
}

function updateUGV(dt) {
  if (!ugv.group) return;

  if (ugv.seeking) { updateUGVSeeking(dt); return; }

  // Party mode: spin-and-bob in place instead of patrolling. Resumes the
  // patrol loop from wherever it physically is once dancing stops.
  if (ugv.dancing) {
    ugv.danceT += dt;
    ugv.group.rotation.y += dt * 5;
    ugv.group.position.y = Math.abs(Math.sin(ugv.danceT * 6)) * 0.06;
    ugv.wheels.forEach(w => { w.rotation.x += dt * 10; });
    ugv.lidar.rotation.y += dt * 6;
    return;
  }
  ugv.group.position.y = 0;

  // Piyush (2026-09-26): "the UGV should start retreating and stop at its
  // dock when turned off — currently turning it off does nothing." It did
  // eventually park, but only after finishing the REST of its current
  // patrol loop — on the long route that's the better part of a minute,
  // reading as "nothing happened". Now it drives STRAIGHT back to the dock
  // the instant it's switched off, regardless of where on the route it
  // currently is, so the retreat is immediately visible.
  if (!ugv.active) {
    const dock = UGV_ROUTE[0];
    const dx = dock[0] - ugv.group.position.x, dz = dock[1] - ugv.group.position.z;
    const dist = Math.hypot(dx, dz);

    // Heading error against the canonical parked pose — always the shortest
    // angular path, no matter how many full turns rotation.y has wound up
    // through over a long patrol history.
    let headingErr = DOCK_HEADING - ugv.group.rotation.y;
    while (headingErr > Math.PI) headingErr -= Math.PI * 2;
    while (headingErr < -Math.PI) headingErr += Math.PI * 2;

    if (dist < 0.01 && Math.abs(headingErr) < 0.01) {
      // Arrived AND squared up — snap exactly and reset route state so
      // reactivating resumes a clean patrol loop with no jump.
      ugv.group.position.set(dock[0], 0, dock[1]);
      ugv.group.rotation.y = DOCK_HEADING;
      ugv.leg = 0; ugv.t = 0;
      return;
    }

    if (dist > DOCK_APPROACH_RADIUS) {
      // Straight-line retreat, facing the direction of travel — unchanged
      // from the original "drive straight back" fix.
      const step = Math.min(ugv.speed * dt, dist);
      ugv.group.position.x += (dx / dist) * step;
      ugv.group.position.z += (dz / dist) * step;
      const target = Math.atan2(dx, dz);
      let d = target - ugv.group.rotation.y;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      ugv.group.rotation.y += d * Math.min(1, dt * 4);
    } else {
      // Final docking approach (Piyush, 2026-09-27 — "give it a proper final
      // orientation + docking animation, not just arriving and stopping").
      // The old code drove in on whatever heading the remaining vector gave
      // — noisy as dist shrinks toward zero — and froze the instant it got
      // within 0.05m, wherever that heading happened to be. Now it slows
      // down and eases heading toward DOCK_HEADING directly (not
      // direction-of-travel), so the last stretch visibly straightens out
      // into its exact resting orientation instead of just stopping.
      const step = Math.min(ugv.speed * 0.5 * dt, dist);
      if (dist > 1e-4) {
        ugv.group.position.x += (dx / dist) * step;
        ugv.group.position.z += (dz / dist) * step;
      }
      ugv.group.rotation.y += headingErr * Math.min(1, dt * 3);
    }

    const roll = (ugv.speed * dt) / 0.095;
    ugv.wheels.forEach(w => { w.rotation.x += roll; });
    ugv.lidar.rotation.y += dt * 3.2;
    return;
  }

  const n = UGV_ROUTE.length;
  const a = UGV_ROUTE[ugv.leg], b = UGV_ROUTE[(ugv.leg + 1) % n];
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const len = Math.hypot(dx, dz);
  ugv.t += (ugv.speed * dt) / len;
  while (ugv.t >= 1) { ugv.t -= 1; ugv.leg = (ugv.leg + 1) % n; return; }
  ugv.group.position.set(a[0] + dx * ugv.t, 0, a[1] + dz * ugv.t);

  // face the direction of travel, easing through corners so it doesn't snap
  const target = Math.atan2(dx, dz);
  let d = target - ugv.group.rotation.y;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  ugv.group.rotation.y += d * Math.min(1, dt * 4);

  const roll = (ugv.speed * dt) / 0.095;
  ugv.wheels.forEach(w => { w.rotation.x += roll; });
  ugv.lidar.rotation.y += dt * 3.2;
}

buildUGVDock();
buildUGV();

// ---------- people sitting on the sofa ----------
// Exact per-person details (names, outfits, poses, props) per Piyush —
// see timeline.txt for the verbatim brief this was built from.

// Phase 5 (Piyush, 2026-09-28: "these appear like GTA vice city characters,
// increase the polygons"). Root cause wasn't segment count, it was shape:
// every limb was a UNIFORM-radius cylinder (same thickness at the shoulder
// as at the elbow), which is what reads as a stitched-together toy rather
// than a body — real limbs taper and have a muscle belly (bicep, quad,
// calf). taperProfile() describes that silhouette as three control radii
// (start, a peak at tPeak, end) joined by smooth half-cosine curves rather
// than straight taper lines, and limbLathe() revolves it into one
// continuous LatheGeometry — no separate cylinder-then-sphere seam partway
// down the limb.
function taperProfile(rStart, rPeak, tPeak, rEnd, n = 8) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    let r;
    if (t <= tPeak) {
      const u = tPeak > 0 ? t / tPeak : 1;
      r = rStart + (rPeak - rStart) * 0.5 * (1 - Math.cos(Math.PI * u));
    } else {
      const u = tPeak < 1 ? (t - tPeak) / (1 - tPeak) : 1;
      r = rPeak + (rEnd - rPeak) * 0.5 * (1 - Math.cos(Math.PI * u));
    }
    pts.push([t, r]);
  }
  return pts;
}

function limbLathe(parent, material, from, to, profile, part) {
  const dx = to[0] - from[0], dy = to[1] - from[1], dz = to[2] - from[2];
  const len = Math.hypot(dx, dy, dz);
  const pts = profile.map(([t, r]) => new THREE.Vector2(Math.max(0.004, r), t * len));
  const geo = new THREE.LatheGeometry(pts, 14);
  geo.translate(0, -len / 2, 0); // centre like CylinderGeometry, so positioning below matches limb()'s old convention
  // DO NOT call computeVertexNormals() here. LatheGeometry already generates
  // its normals analytically AND explicitly averages them across the seam
  // where the revolve closes; computeVertexNormals cannot, because the seam
  // is two coincident-but-separate vertices, so each one only sees the faces
  // on its own side. Recomputing therefore replaced correct smooth normals
  // with a hard crease running the full length of every limb and torso on
  // all 8 people and all 7 gallery robots (Sprint 4). A translate does not
  // invalidate normals, so there was nothing to recompute in the first place.
  const mesh = addTo(parent, geo, material,
    (from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2);
  const dir = new THREE.Vector3(dx, dy, dz).normalize();
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  // tag so a self-intersection check can tell an arm from a leg (arms and
  // legs are never connected, so any overlap between them is a bug)
  if (part) mesh.userData.part = part;
  return mesh;
}

// Torso silhouette as one smooth waist->chest taper (half-cosine, t=0 at the
// hip/waist base, t=1 at the shoulder line), with an optional belly bulge
// folded into the curve itself for heavier builds rather than a separate box.
function torsoProfile(rWaist, rChest, belly) {
  const pts = [];
  const n = 20;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    let r = rWaist + (rChest - rWaist) * 0.5 * (1 - Math.cos(Math.PI * t));
    if (belly) {
      const bt = 0.26, bw = 0.32;
      const d = Math.abs(t - bt) / bw;
      if (d < 1) r += rWaist * 0.20 * 0.5 * (1 + Math.cos(Math.PI * d));
    }
    // Trapezius: real traps rise ABOVE the chest line and peak right beside
    // the neck, they don't just plateau at chest width (Piyush: "no traps
    // muscle present ... should rise steeply"). A bump centred just below
    // the neck, taller than the chest itself.
    const ridgeD = (t - 0.88) / 0.075;
    r += rChest * 0.16 * Math.exp(-ridgeD * ridgeD);
    // Then collapse — steeply, like the real muscle-to-neck transition —
    // down to the neck's own base radius in the last stretch, so the two
    // meet exactly flush with no radius jump.
    if (t > 0.94) {
      const s = (t - 0.94) / 0.06;
      r -= (r - NECK_BASE_R) * s * s * s;
    }
    pts.push([t, r]);
  }
  return pts;
}

// One continuous lathe-revolved torso instead of stacked boxes. LatheGeometry
// only revolves circularly, so the elliptical (wider-than-deep) torso
// footprint comes from a non-uniform Z scale applied to the whole revolve —
// an approximation (the waist:chest depth:width ratio is held constant top
// to bottom) but a smooth continuous body reads far more human than an exact
// per-band ellipse glued together from boxes.
function buildTorsoLathe(parent, material, torsoLen, rWaist, rChest, zScale, belly) {
  const profile = torsoProfile(rWaist, rChest, belly);
  const pts = profile.map(([t, r]) => new THREE.Vector2(Math.max(0.01, r), t * torsoLen));
  const geo = new THREE.LatheGeometry(pts, 16);
  // The elliptical section is applied as a MESH scale, not baked into the
  // geometry. Baking it needs the normals recomputed, and recomputing wrecks
  // LatheGeometry's own seam-averaged normals — which is what put a hard
  // crease down the centre of every torso (see limbLathe for the full note).
  // Three derives a normal matrix from the model matrix each frame, so a
  // mesh-level non-uniform scale shades correctly with no recompute at all.
  // Bounding boxes honour mesh scale too, so clearance checks are unaffected.
  const mesh = addTo(parent, geo, material, 0, 0, -0.03);
  mesh.scale.z = zScale;
  mesh.userData.part = 'torso';
  // LatheGeometry never caps its ends — the open top (narrower than the
  // neck cylinder rising through it) is a real hole into the hollow shell,
  // invisible side-on (hidden behind the neck) but a dark gap from any
  // elevated/top-down view (Piyush). A flat disc at the top radius, same Z
  // squash as the torso itself, closes it into a solid shoulder plateau.
  const topR = pts[pts.length - 1].x;
  const cap = new THREE.Mesh(new THREE.CircleGeometry(topR, 16), material);
  cap.rotation.x = -Math.PI / 2;
  cap.scale.y = zScale;
  cap.position.set(0, torsoLen, -0.03);
  parent.add(cap);
  return mesh;
}

// Phase 5 (Piyush, 2026-09-28: "Faces are completely spherical, make them
// like real faces"). Sculpts a UV sphere into a head via vertex displacement
// — jaw taper to a chin, a brow ridge, a real nose bridge/tip, cheekbone
// definition — then an egg-shaped overall scale. Every displacement is
// masked by the vertex's own normalized position (nx/ny/nz, since sphere
// verts start exactly at radius R), so it stays smooth with no seams.
// BODY.headR is the same for every figure, so this is built once and shared
// by all 8 heads rather than sculpted per person.
var _headGeoCache = null; // var, not let: the receptionist builds (buildDesk) before this line's own let would leave its temporal dead zone
function makeHeadGeo(R) {
  if (_headGeoCache) return _headGeoCache;
  const geo = new THREE.SphereGeometry(R, 40, 30);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const nx = v.x / R, ny = v.y / R, nz = v.z / R;
    // jawFront's threshold is deliberately low (nz=-0.35, not just the front
    // hemisphere) — a jawline reads from a side profile too, and restricting
    // this to the front only left the head looking round again from the side.
    const jawDrop = THREE.MathUtils.clamp(-ny / 0.75, 0, 1);
    const jawFront = THREE.MathUtils.clamp((nz + 0.35) / 1.1, 0, 1);
    const jaw = jawDrop * jawFront;
    v.x -= v.x * 0.38 * jaw;
    v.y -= R * 0.10 * jaw * jawFront;
    const brow = Math.exp(-((ny - 0.24) ** 2) / 0.004) * Math.exp(-((nz - 0.82) ** 2) / 0.05);
    v.z += R * 0.045 * brow;
    const nose = Math.exp(-(nx ** 2) / 0.008) * Math.exp(-((ny + 0.05) ** 2) / 0.03) * (nz > 0.35 ? 1 : 0);
    v.z += R * 0.20 * nose;
    const cheek = Math.exp(-((ny - 0.02) ** 2) / 0.025) * Math.exp(-((Math.abs(nx) - 0.55) ** 2) / 0.05) * (nz > 0.15 ? 1 : 0);
    v.x += Math.sign(v.x) * R * 0.035 * cheek;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  geo.scale(1, 1.08, 0.95); // egg proportions: a touch taller, a touch shallower front-to-back
  _headGeoCache = geo;
  return geo;
}

function buildSeatedPerson(x, z, seatTopY, facingRy, opts) {
  const g = new THREE.Group();
  // Piyush (2026-09-26): "everyone is fair except ayush and jain" —
  // opts.skinMat lets specific people override the shared default (fair
  // mat.skin) with mat.skinTan, instead of forking a whole new rig.
  const skinMat = opts.skinMat || mat.skin;
  const upperArmMat = opts.shirtType === 'vest' ? skinMat : opts.shirtMat;
  const lowerArmMat = skinMat;
  const thighMat = opts.pantsMat;
  const shinMat = opts.pantsType === 'shorts' ? skinMat : opts.pantsMat;

  // Phase 5 (Piyush, 2026-09-28): individual body-type variation, so the 8
  // figures stop reading as one clone-rig repeated. Scales cross-section
  // only — torso width/depth, limb RADIUS, stance offset — never limb
  // LENGTH or joint position, so every clipping check already verified
  // against BODY's lengths still holds; only the flesh around those lengths
  // changes.
  const BUILD = {
    thin:     { chestW: 0.90, waistW: 0.88, depth: 0.92, limbR: 0.90, handS: 0.94, shoulderX: 0.93, deltoid: 0.90, stanceX: 1.00 },
    muscular: { chestW: 1.05, waistW: 0.92, depth: 1.05, limbR: 1.15, handS: 1.05, shoulderX: 1.03, deltoid: 1.05, stanceX: 1.04 },
    fat:      { chestW: 1.16, waistW: 1.38, depth: 1.32, limbR: 1.22, handS: 1.08, shoulderX: 1.05, deltoid: 1.10, stanceX: 1.20, belly: true },
  };
  const bld = BUILD[opts.build] || { chestW: 1, waistW: 1, depth: 1, limbR: 1, handS: 1, shoulderX: 1, deltoid: 1, stanceX: 1 };

  // Legs. Local y=0 IS the seat's top surface, so the thigh is lifted by its
  // own radius to rest ON the cushion rather than half inside it. The femur
  // is a fixed human length — if the knee doesn't clear the seat's front
  // edge, the seat is too deep, which is a furniture bug, not a rig bug.
  const kneeZ = BODY.hipZ + BODY.femur;
  const ankleZ = kneeZ + 0.02;
  const thighR = BODY.thighR * bld.limbR;
  const shinR = BODY.shinR * bld.limbR;
  const thighY = thighR;
  const thighTopY = thighY + thighR;
  if (opts.legs === 'crossed') {
    // Cross-legged ON the seat: knees splayed wide and the shins folded back
    // inward so the whole folded leg fits within the seat's depth, with one
    // ankle riding slightly over the other. Nothing reaches the floor.
    // Knees splay much less than a true lotus would: folded at full femur
    // length the knees stick out ~0.62 each side and read as unnaturally
    // wide, so the folded leg is drawn foreshortened (which is also how a
    // real cross-legged leg reads from the front).
    [-1, 1].forEach(side => {
      const hip = [side * 0.11, thighY, BODY.hipZ];
      const knee = [side * 0.44, thighY, 0.12];
      const lift = side > 0 ? 0 : 0.07; // left shin rests on top of the right
      const ankle = [side * 0.11, thighY + lift, side > 0 ? 0.22 : 0.26];
      limbLathe(g, thighMat, hip, knee, taperProfile(thighR * 1.05, thighR * 1.30, 0.42, thighR * 0.80), 'leg');
      // Smaller than either taper's peak radius (thigh/shin) so it fills the
      // joint gap without ballooning past the limb's own silhouette — a full
      // sphere this size read as an oversized knee cap (Piyush).
      addTo(g, new THREE.SphereGeometry(0.05 * bld.limbR, 18, 14), thighMat, ...knee).userData.part = 'leg';
      limbLathe(g, shinMat, knee, ankle, taperProfile(shinR * 0.95, shinR * 1.28, 0.32, shinR * 0.55), 'leg');
      rAddTo(g, 0.10, 0.06, 0.12, shinMat, ankle[0], ankle[1], ankle[2] + 0.03, 0.029).userData.part = 'leg';
    });
  } else {
    // stanceX widens the hip/knee/ankle X-offset for heavier builds, so
    // thicker thighs still clear each other at the centre line instead of
    // just growing into overlap.
    [-1, 1].forEach(side => {
      const hip = [side * 0.11 * bld.stanceX, thighY, BODY.hipZ];
      const knee = [side * 0.115 * bld.stanceX, thighY, kneeZ];
      // FLOOR_TOP, not 0 — the floor is a slab centred on y=0, so soles placed
      // at y=0 sink half its thickness below the visible surface
      const ankle = [side * 0.115 * bld.stanceX, -seatTopY + FLOOR_TOP + 0.07, ankleZ];
      limbLathe(g, thighMat, hip, knee, taperProfile(thighR * 1.05, thighR * 1.30, 0.42, thighR * 0.80), 'leg');
      // Smaller than either taper's peak radius (thigh/shin) so it fills the
      // joint gap without ballooning past the limb's own silhouette — a full
      // sphere this size read as an oversized knee cap (Piyush).
      addTo(g, new THREE.SphereGeometry(0.05 * bld.limbR, 18, 14), thighMat, ...knee).userData.part = 'leg';
      limbLathe(g, shinMat, knee, ankle, taperProfile(shinR * 0.95, shinR * 1.28, 0.32, shinR * 0.55), 'leg');
      rAddTo(g, 0.10 * bld.limbR, 0.06 * bld.limbR, 0.24, shinMat, ankle[0], -seatTopY + FLOOR_TOP + 0.03, ankleZ + 0.07, 0.029).userData.part = 'leg';
    });
  }
  // Piyush (2026-09-27): the receptionist's skirt "just looks like a sharp
  // cuboid" — true of the plain BoxGeometry every 'shorts'-type sitter
  // shares here, fine for actual casual shorts but wrong for a skirt.
  // opts.skirt swaps in a flared, rounded cylinder (waist narrower than
  // hem, 20 radial segments) squashed front-to-back to stay torso-shaped
  // rather than a perfect circle — many more faces than the box, and it
  // actually tapers like fabric instead of a hard-edged block. Doesn't
  // touch the shared box other 'shorts' wearers still use.
  if (opts.skirt) {
    const skirtMesh = addTo(g, new THREE.CylinderGeometry(0.15, 0.20, 0.20, 20, 2), thighMat, 0, 0.09, BODY.hipZ - 0.03);
    skirtMesh.scale.z = 0.72;
  } else {
    // Same rounded-cylinder treatment as the skirt above, not a flat box —
    // a sharp cuboid doesn't read as a seated hip/glute (Piyush).
    const hipMesh = addTo(g, new THREE.CylinderGeometry(0.15, 0.18, 0.18, 20, 2), thighMat, 0, 0.09, BODY.hipZ - 0.03);
    hipMesh.scale.z = 0.72;
  }

  // Upper body hangs off a hip pivot, so `slouch` leans the torso, arms and
  // head together — that's what lets someone actually reach the table, and
  // it's why hand positions have to be run back through the same rotation.
  const slouch = opts.slouch || 0;
  const upper = new THREE.Group();
  upper.position.set(0, BODY.hipPivotY, BODY.hipZ);
  upper.userData.baseY = upper.position.y; // Phase 3 idle-breathing reads off this
  upper.rotation.x = slouch;
  g.add(upper);

  const SH_Y = BODY.shoulderY - BODY.hipPivotY;
  const torsoLen = SH_Y + 0.02;
  // Phase 5 (Piyush, 2026-09-28: "GTA vice city characters"): the torso used
  // to be two stacked rounded boxes (chest + waist), which reads as two cans
  // glued together no matter how rounded each one's corners are — the seam
  // between them is a real edge, not a smooth transition. Replaced with ONE
  // continuous lathe-revolved torso: a smooth waist->chest taper curve
  // (half-cosine, same shape language as the limbs above), scaled
  // non-uniformly in Z to flatten the circular revolve into a torso-like
  // ellipse (wider side-to-side than front-to-back). bld.chestW/waistW/depth
  // still drive the same silhouette control points as before, so a
  // heavier/thinner build still changes girth, not height — a fat build's
  // belly is now a bulge IN the taper curve itself (torsoProfile's `belly`
  // arg) rather than a bolted-on extra box.
  const rWaist = 0.15 * bld.waistW, rChest = 0.18 * bld.chestW;
  const depthHalfAvg = bld.depth * 0.1075, widthHalfAvg = (rWaist + rChest) / 2;
  buildTorsoLathe(upper, opts.shirtMat, torsoLen, rWaist, rChest, depthHalfAvg / widthHalfAvg, bld.belly);
  // deltoids, so the arms grow out of the shoulder instead of butting into it.
  // Sized/tucked to roughly meet the torso's own chest radius rather than
  // balloon past it — oversized, outward spheres read as shoulder pads,
  // not anatomy (Piyush). A full sphere still read as too round/bulgy even
  // at this size — squashed into a horizontal oval (wider than tall, and a
  // bit flatter front-to-back) instead, which is how a deltoid cap actually
  // reads rather than a ball stuck on the shoulder.
  [-1, 1].forEach(sd => {
    // Sprint 4, third tuning of this same cap: pulled IN and DOWN rather than
    // shrunk again. Sitting proud at the top of the shoulder is what made it
    // read as a puffed sleeve head — a real deltoid sits low and merges into
    // the upper arm, so most of its mass belongs below the shoulder line and
    // inside the torso, not perched above both.
    const delt = addTo(upper, new THREE.SphereGeometry(0.058 * bld.deltoid, 18, 14),
      opts.shirtType === 'vest' ? skinMat : opts.shirtMat, sd * 0.133 * bld.shoulderX, SH_Y - 0.030, -0.025);
    delt.scale.set(1.2, 0.56, 0.84);
  });

  // arms — each side independently posed: 'raised' (showcasing something,
  // used for Piyush's left arm) overrides the person's default armPose.
  // Upper arm ~0.30 (shoulder->elbow). The lower segment runs elbow->HAND,
  // which on a real body is ~0.38 (forearm 0.26 + hand 0.12) — it was 0.27,
  // which is what made every forearm read as stubby.
  // Builds one arm's forearm+hand+fingers+thumb into parentGroup and returns
  // every mesh it created — factored out so the greeting wave (below) can
  // build a second, alternate-pose arm without duplicating this.
  function buildArmParts(parentGroup, shoulder, elbow, hand, side) {
    const meshes = [];
    const R = 0.046 * bld.limbR, r = 0.039 * bld.limbR;
    meshes.push(limbLathe(parentGroup, upperArmMat, shoulder, elbow, taperProfile(R * 0.92, R * 1.26, 0.40, R * 0.80), 'arm'));
    meshes.push(addTo(parentGroup, new THREE.SphereGeometry(0.042 * bld.limbR, 18, 14), lowerArmMat, ...elbow));
    meshes.push(limbLathe(parentGroup, lowerArmMat, elbow, hand, taperProfile(r * 1.00, r * 1.18, 0.30, r * 0.62), 'arm'));
    // Palm corner radius 0.014 -> 0.020 (the 0.047 height caps it at 0.0235),
    // so it reads as the heel of a hand rather than a small brick.
    const handMesh = rAddTo(parentGroup, 0.05 * bld.handS, 0.047 * bld.handS, 0.066 * bld.handS, lowerArmMat, hand[0], hand[1] - 0.019, hand[2], 0.020);
    handMesh.userData.part = 'arm';
    meshes.push(handMesh);
    // Sprint 4: fingers and thumb are CAPSULES, not rounded boxes. A box with
    // a 3.5mm radius on a 9mm-wide finger still leaves flat faces and
    // straight edges down its length, which is exactly what made hands read
    // as cuboid up close — the same failure the sofa cushions had. A capsule
    // is a cylinder with hemispherical ends, which is what a finger is.
    // Every capsule occupies the SAME box the rAddTo did (same centre, same
    // overall length, radius = half the old width), so no clearance moves;
    // the z-scale restores the old oval cross-section, since a finger is
    // deeper front-to-back than it is wide.
    const fR = 0.0045 * bld.handS;
    for (let i = 0; i < 4; i++) {
      const fx = hand[0] + (i - 1.5) * 0.0102 * bld.handS;
      const fingerMesh = addTo(parentGroup, new THREE.CapsuleGeometry(fR, 0.038 * bld.handS - 2 * fR, 4, 10),
        lowerArmMat, fx, hand[1] + 0.0234, hand[2] + 0.010);
      fingerMesh.scale.z = 1.78;
      fingerMesh.userData.part = 'arm';
      meshes.push(fingerMesh);
    }
    const tR = 0.006 * bld.handS;
    const thumbMesh = addTo(parentGroup, new THREE.CapsuleGeometry(tR, 0.022 * bld.handS - 2 * tR, 4, 10),
      lowerArmMat, hand[0] + side * 0.018, hand[1] - 0.008, hand[2] + 0.006, 0, 0, side * 0.5);
    thumbMesh.scale.z = 1.17;
    thumbMesh.userData.part = 'arm';
    meshes.push(thumbMesh);
    return meshes;
  }

  // Namaste-specific hand — buildArmParts' hand+fingers are always built at
  // a fixed local orientation (fingers along +Z) regardless of where the
  // forearm points, since nothing here re-orients a hand to its wrist angle.
  // That's an unnoticeable simplification for poses where the hand ends up
  // roughly forward-facing anyway, but for hands held vertically at the
  // chest it read as "palms shoved toward the visitor" (Piyush, 2026-09-27
  // screenshot) instead of palms pressed together. This builds a flat block
  // sized so its own thin axis (X) is the palm normal and its long axis (Y)
  // points up — no rotation needed, the two sides' blocks just meet at the
  // centre line with their flat faces touching.
  function buildNamasteHand(parentGroup, shoulder, elbow, wrist, side) {
    const meshes = [];
    const R = 0.046 * bld.limbR, r = 0.039 * bld.limbR;
    meshes.push(limbLathe(parentGroup, upperArmMat, shoulder, elbow, taperProfile(R * 0.92, R * 1.26, 0.40, R * 0.80), 'arm'));
    meshes.push(addTo(parentGroup, new THREE.SphereGeometry(0.042 * bld.limbR, 18, 14), lowerArmMat, ...elbow));
    meshes.push(limbLathe(parentGroup, lowerArmMat, elbow, wrist, taperProfile(r * 1.00, r * 1.18, 0.30, r * 0.62), 'arm'));
    const handH = 0.15 * bld.handS, handW = 0.065 * bld.handS, handT = 0.024 * bld.handS;
    // rz sign: a positive Z-rotation swings a point above the origin toward
    // -X, negative swings it toward +X. Want each hand's TOP to lean toward
    // the centreline (x=0) — so the left hand (side -1, sitting at x<0)
    // needs rz<0, and the right hand (side +1) needs rz>0: that's `side *
    // amount`, not `-side * amount` (which had both leaning outward instead,
    // reading as a shallow open "V" rather than pressed-together palms).
    const handMesh = addTo(parentGroup, new THREE.BoxGeometry(handT, handH, handW), lowerArmMat,
      wrist[0], wrist[1] + handH * 0.32, wrist[2], 0, 0, side * 0.16);
    handMesh.userData.part = 'arm';
    meshes.push(handMesh);
    return meshes;
  }

  const handUpper = {};
  // A resting hand has to land ON the thigh, and the slouch rotation swings
  // it down/forward — so its height is solved for the actual slouch rather
  // than hard-coded, otherwise leaning sitters' hands sink into their legs.
  const restZ = 0.36;
  const restY = (thighTopY + 0.05 - BODY.hipPivotY + restZ * Math.sin(slouch)) / Math.cos(slouch);
  let greetRig = null;
  const restArmMeshes = {};
  [-1, 1].forEach(side => {
    const shoulder = [side * BODY.shoulderX * bld.shoulderX, SH_Y, -0.02];
    const pose = (opts.raisedArm === side) ? 'raised' : (opts.armPose || 'rest');
    let elbow, hand;
    if (pose === 'raised') {
      elbow = [side * 0.27, SH_Y + 0.27, 0.04];
      hand = [side * 0.20, SH_Y + 0.66, -0.06];
    } else if (pose === 'hold') {
      elbow = [side * 0.20, SH_Y - 0.28, 0.06];
      hand = [side * 0.08, SH_Y - 0.30, 0.40];
    } else if (pose === 'type') {
      // hands down on a lap laptop's keyboard, in front of its screen
      elbow = [side * 0.20, SH_Y - 0.26, 0.10];
      hand = [side * 0.10, SH_Y - 0.385, 0.38];
    } else if (pose === 'desk') {
      // forearms out onto a desk surface roughly 0.29 above the seat
      elbow = [side * 0.21, SH_Y - 0.26, 0.14];
      hand = [side * 0.11, SH_Y - 0.29, 0.50];
    } else if (pose === 'cheer') {
      // both arms up and open, celebrating
      elbow = [side * 0.36, SH_Y + 0.24, 0.02];
      hand = [side * 0.46, SH_Y + 0.60, 0.0];
    } else if (pose === 'reach') {
      // Extended forward to put a hand over the table — combined with a deep
      // forward slouch this is the full natural reach and no further. Routed
      // OUTSIDE the thighs (|x| well past the 0.18 thigh edge): a reaching
      // arm that tracks the body centre line goes straight through its own
      // knee, which is what happened before.
      elbow = [side * 0.27, SH_Y - 0.18, 0.21];
      hand = [side * 0.26, SH_Y - 0.005, 0.541];
    } else {
      elbow = [side * 0.20, restY + 0.09, 0.01];
      hand = [side * 0.17, restY, restZ];
    }
    handUpper[side] = hand;
    restArmMeshes[side] = buildArmParts(upper, shoulder, elbow, hand, side);
  });

  // Receptionist's proximity greeting — a second, alternate-pose BOTH-arms
  // group (hands brought together at the chest, a Namaste gesture) built
  // into its own hidden group, toggled against the two rest-pose arms above
  // instead of animating the same meshes (opts.namasteGreet gates this to
  // just her). Also a "stand filler" block — a plain box bridging the seat-
  // level hip to wherever the raised torso currently sits, so approaching
  // her doesn't expose a gap where her torso should visibly continue down
  // (Piyush, 2026-09-27 screenshot: "where is the rest of her body" — the
  // reception counter doesn't occlude that gap from every angle/height, so
  // it needs to actually not be empty, not just rely on being hidden).
  if (opts.namasteGreet) {
    const namasteGroup = new THREE.Group();
    namasteGroup.visible = false;
    upper.add(namasteGroup);
    [-1, 1].forEach(side => {
      const shoulder = [side * BODY.shoulderX * bld.shoulderX, SH_Y, -0.02];
      // Elbows tucked in near the ribs, forearms angling UP and inward to
      // meet at the chest — wrist sits ABOVE the elbow, matching how a real
      // Namaste bow is held (praying hands raised at the chest, elbows
      // lower). The previous wrist-below-elbow version had forearms running
      // downward-inward instead, which read as crossed arms rather than
      // hands brought together.
      const elbow = [side * 0.20, SH_Y - 0.24, 0.12];
      const wrist = [side * 0.012, SH_Y - 0.04, 0.26];
      buildNamasteHand(namasteGroup, shoulder, elbow, wrist, side);
    });
    const filler = addTo(g, new THREE.BoxGeometry(0.30, 1, 0.22), opts.shirtMat, 0, BODY.hipPivotY, BODY.hipZ);
    filler.visible = false;
    filler.scale.y = 0.0001;
    greetRig = { restMeshes: [...restArmMeshes[-1], ...restArmMeshes[1]], raisedGroup: namasteGroup, filler };
  }

  // neck + head — own subgroup so the head can turn independently of the
  // body (body facing the table, neck turned toward whoever they're with)
  const headY = BODY.headY - BODY.hipPivotY;
  const headGroup = new THREE.Group();
  upper.add(headGroup);
  headGroup.rotation.y = opts.headTurn || 0;
  // Neck as a tapered lathe, like the limbs, instead of a plain flat-walled
  // cylinder — a straight cylinder read as "a cube block the face just sits
  // on top of," not a continuous curve (Piyush). Starts at exactly
  // NECK_BASE_R (the torso profile's top radius too, so the two meet with
  // no step), narrows slightly at mid-neck, then narrows FURTHER toward the
  // top — measured against the live head mesh, its sculpted jaw/chin is
  // already narrow (front cross-section ~0.03 radius right where the neck
  // used to end), so a neck that flared wider there stuck out past the jaw
  // and exposed its own open (uncapped) top as a dark hole — what actually
  // read as "a gap between neck and head" (Piyush), not a vertical gap.
  // Also shortened — the previous span still read as too long.
  const neckBottomY = torsoLen - 0.006;
  const neckTopY = SH_Y + 0.075;
  const neckTopR = NECK_BASE_R * 0.62;
  limbLathe(headGroup, skinMat,
    [0, neckBottomY, -0.02], [0, neckTopY, -0.02],
    taperProfile(NECK_BASE_R, NECK_BASE_R * 0.88, 0.35, neckTopR), 'neck');
  // Cap the neck's own top the same way the torso's top was capped — a
  // tapered LatheGeometry is still open-ended, so without this the narrower
  // top is ALSO a hole into the neck's hollow interior.
  {
    const cap = new THREE.Mesh(new THREE.CircleGeometry(neckTopR, 14), skinMat);
    cap.rotation.x = -Math.PI / 2;
    cap.position.set(0, neckTopY, -0.02);
    headGroup.add(cap);
  }
  addTo(headGroup, makeHeadGeo(BODY.headR), skinMat, 0, headY, -0.02);
  // Facial features — eyes, brow, nose, lips — sit as small props layered
  // over the sculpted head surface, nudged slightly further forward (vs the
  // old plain-sphere offsets) so they read as sitting ON the new brow/nose
  // bulge rather than half-buried in it.
  const eyes = [];
  {
    const fz = -0.02 + BODY.headR * 0.90;
    [-1, 1].forEach(sd => {
      eyes.push(addTo(headGroup, new THREE.SphereGeometry(0.0145, 14, 12), mat.eye,
        sd * 0.042, headY + 0.012, fz + 0.003));
      // Brow dropped from headY+0.045 to +0.030. The short-hair cap's front
      // edge computes to headY+0.049 (centre headY+0.028, radius headR+0.008,
      // cos(0.44*PI)), so at +0.045 the brow boxes were sitting 4mm under the
      // fringe and punching through it — they read as two square notches cut
      // out of the hairline, not as eyebrows. +0.030 also puts them a
      // realistic ~18mm above the eye for a head this size.
      rAddTo(headGroup, 0.038, 0.0062, 0.012, mat.brow,
        sd * 0.042, headY + 0.030, fz - 0.001, 0.003, 0, 0, sd * -0.14);
    });
    // Nose segments raised 10x8 -> 16x12: it is dead centre of the face and
    // the facets showed.
    addTo(headGroup, new THREE.SphereGeometry(0.019, 16, 12), skinMat, 0, headY - 0.012, fz + 0.016);
    // Mouth as two soft lips rather than one rounded box, which read as a
    // rectangular sticker laid on the face. Squashed spheres give the upper
    // and lower lip their own curvature and a natural seam between them.
    const upper = addTo(headGroup, new THREE.SphereGeometry(0.012, 16, 12), mat.lips, 0, headY - 0.033, fz + 0.010);
    upper.scale.set(1.45, 0.38, 0.52);
    const lower = addTo(headGroup, new THREE.SphereGeometry(0.012, 16, 12), mat.lips, 0, headY - 0.042, fz + 0.009);
    lower.scale.set(1.3, 0.45, 0.5);
  }
  if (opts.hair === 'messy') {
    const messyHair = addTo(headGroup, new THREE.IcosahedronGeometry(BODY.headR + 0.014, 2), mat.hair, 0, headY + 0.03, -0.045);
    messyHair.scale.z = 0.92; // matches the sculpted head's own front-back compression (see makeHeadGeo)
  } else if (opts.hair === 'long') {
    // Piyush (2026-09-25, screenshot): the receptionist's face was buried
    // under her hair. Root cause: a UV-sphere's thetaLength sweeps down
    // EQUALLY in every direction (front and back alike), it can't be
    // deeper at the back only — so "deeper cap" at 0.62*PI (111.6* from
    // the top pole) swept just as far down the FRONT, and the maths says
    // exactly why: cap centre is at headY+0.015 with radius headR+0.012
    // (0.117), so the front-lower edge lands at
    // headY+0.015 + 0.117*cos(0.62*PI) = headY-0.024 — well below the nose
    // (headY-0.012), let alone the eyes (headY+0.012). A plain hemisphere
    // (thetaLength = 0.5*PI, cos=0) puts that edge at headY+0.015 instead,
    // safely above the eyes — the "deeper" look for long hair now comes
    // entirely from the fall-down-the-back box below, not from over-
    // extending the cap into the face.
    const longCap = addTo(headGroup, new THREE.SphereGeometry(BODY.headR + 0.014, 20, 16, 0, Math.PI * 2, 0, Math.PI * 0.5), mat.hair, 0, headY + 0.015, -0.025);
    longCap.scale.z = 0.92;
    addTo(headGroup, new THREE.BoxGeometry(0.19, 0.24, 0.10), mat.hair, 0, headY - 0.14, -0.10);
  } else {
    // Phase 5 (Piyush, 2026-09-28): the head is now sculpted, not a plain
    // sphere — a hair cap sized/angled for the old sphere buried the
    // eyebrows and ears under it. Shallower thetaLength (was 0.55*PI, closer
    // to a full hemisphere) keeps the front edge above the brow ridge, and
    // the z-scale matches the head's own front-back compression so the cap
    // doesn't overhang the now-shallower face.
    const shortHair = addTo(headGroup, new THREE.SphereGeometry(BODY.headR + 0.008, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.44), mat.hair, 0, headY + 0.028, -0.03);
    shortHair.scale.z = 0.92;
  }
  if (opts.glasses) {
    // real spectacles — thin ring frames + transparent lenses, not a
    // solid opaque bar (which read as sunglasses)
    const lensMat = new THREE.MeshPhysicalMaterial({ color: 0xcfe3ea, transparent: true, opacity: 0.25, roughness: 0.05 });
    const faceZ = -0.02 + BODY.headR * 0.97;
    [-1, 1].forEach(side => {
      addTo(headGroup, new THREE.TorusGeometry(0.027, 0.004, 8, 20), mat.chairDark, side * 0.047, headY, faceZ);
      addTo(headGroup, new THREE.CircleGeometry(0.025, 14), lensMat, side * 0.047, headY, faceZ + 0.002);
    });
    addTo(headGroup, new THREE.BoxGeometry(0.02, 0.005, 0.005), mat.chairDark, 0, headY, faceZ);
  }

  // world-space hand positions for held props: undo the slouch rotation to
  // get body-local coords, then the body's own facing rotation
  const cs = Math.cos(slouch), ss = Math.sin(slouch);
  const upperToLocal = (p) => [
    p[0],
    BODY.hipPivotY + p[1] * cs - p[2] * ss,
    BODY.hipZ + p[1] * ss + p[2] * cs,
  ];
  const cos = Math.cos(facingRy), sin = Math.sin(facingRy);
  const toWorld = (local) => [
    x + local[0] * cos + local[2] * sin,
    seatTopY + local[1],
    z + -local[0] * sin + local[2] * cos,
  ];
  const handWorld = (side) => toWorld(upperToLocal(handUpper[side]));

  g.position.set(x, seatTopY, z);
  g.rotation.y = facingRy;
  scene.add(g);
  return { group: g, leftHand: handWorld(-1), rightHand: handWorld(1), lapY: seatTopY + thighTopY, headGroup, eyes, upper, greetRig };
}

function propLaptop(x, y, z, ry, openAngle) {
  const g = new THREE.Group();
  addTo(g, new THREE.BoxGeometry(0.34, 0.015, 0.24), mat.monitorBody, 0, 0, 0);
  const screen = addTo(g, new THREE.BoxGeometry(0.34, 0.22, 0.012), mat.monitorBody, 0, 0.11 * Math.sin(openAngle), -0.12 * Math.cos(openAngle) + 0.12, -(Math.PI / 2 - openAngle), 0, 0);
  g.position.set(x, y, z);
  g.rotation.y = ry;
  scene.add(g);
}

function propMultimeter(x, y, z, ry, tilt) {
  const g = new THREE.Group();
  addTo(g, new THREE.BoxGeometry(0.1, 0.04, 0.16), mat.multimeterBody, 0, 0, 0);
  addTo(g, new THREE.BoxGeometry(0.06, 0.01, 0.07), mat.chairDark, 0, 0.025, -0.02);
  addTo(g, new THREE.CylinderGeometry(0.004, 0.004, 0.12, 6), mat.chairDark, 0.02, 0, 0.13, Math.PI / 2.2);
  g.position.set(x, y, z);
  g.rotation.set(tilt || 0, ry, 0);
  scene.add(g);
}

function propPCB(x, y, z, ry, tilt) {
  const tex = makeTexture(160, 120, (ctx, w, h) => {
    ctx.fillStyle = '#0e2a1c'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#3fae7c'; ctx.lineWidth = 2;
    for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.moveTo(Math.random() * w, Math.random() * h); ctx.lineTo(Math.random() * w, Math.random() * h); ctx.stroke(); }
  });
  const board = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.01, 0.1), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 }));
  board.position.set(x, y, z);
  board.rotation.set(tilt || 0, ry, 0);
  scene.add(board);
}

function propUniHub(x, y, z, ry, tilt) {
  const g = new THREE.Group();
  addTo(g, new THREE.BoxGeometry(0.09, 0.11, 0.05), mat.deskMarble, 0, 0, 0);
  addTo(g, new THREE.BoxGeometry(0.07, 0.03, 0.052), mat.goldEmissive, 0, 0.03, 0);
  const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.037), new THREE.MeshBasicMaterial({ map: birdLogoTex, transparent: true }));
  badge.position.set(0, -0.015, 0.026);
  g.add(badge);
  g.position.set(x, y, z);
  g.rotation.set(tilt || 0, ry, 0);
  scene.add(g);
}

function propPen(x, y, z, ry) {
  const pen = addTo(scene, new THREE.CylinderGeometry(0.006, 0.006, 0.14, 6), mat.chairDark, x, y, z, 0, 0, Math.PI / 2.3);
  pen.rotation.y = ry;
}

function propPaper(x, y, z, ry) {
  const p = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.28), mat.paper);
  p.rotation.x = -Math.PI / 2;
  p.rotation.z = ry;
  p.position.set(x, y, z);
  scene.add(p);
}

// Roles are real, supplied by Piyush, Phase 6 (2026-10-10).
// Bio copy, same session: Jain/Vaibhav/Govind are VERBATIM from Piyush, not
// written by Claude. Piyush/Ayush/Vansh/Yusuf are Claude-drafted at his
// request ("generate similarly for other members") — Piyush's own bio is
// grounded in facts already on record (Emperia founder, UniHub/RetroHub,
// applied-AI/software background), the other three are grounded only in
// their confirmed role titles with no invented specifics (no named tools,
// metrics, or achievements not supplied). Flag: these 4 are DRAFTS pending
// Piyush's review/edit — not confirmed the way the other 3 are.
// bio is an array of paragraphs — the projection layout (2026-09-27,
// ported from Piyush's approved bio-card wireframe) supports up to two.
// Condensed to ~3 lines a paragraph on 2027-01-01 at Piyush's instruction
// ("edit the text where it appears too long but keep the gist the same"),
// once the portrait grew to the panel's full height and narrowed the measure.
// fullName is what the panel prints (supplied by Piyush, 2027-01-01); the key
// stays the short first name everything else keys off. Ayush has no surname.
const SOFA_PERSON_INFO = {
  Piyush: {
    fullName: 'Piyush Khanna',
    role: 'Director & Founder, Emperia',
    bio: [
      'Piyush founded Emperia to bring intelligent software and physical hardware together into one connected home-automation and robotics ecosystem.',
      'As Director he sets product and technical direction, from UniHub to the upcoming RetroHub, working end-to-end across the stack while holding the longer-term roadmap.',
    ],
  },
  Govind: {
    fullName: 'Govind Panwar',
    role: 'Management Lead',
    bio: [
      'Govind is the operational backbone of Emperia, running corporate compliance, statutory filings, CA documentation, and the administrative logistics that keep the startup moving.',
      'His structured task allocation and resource tracking free the engineering and creative teams to build, keeping the business side in step with Emperia’s technical growth.',
    ],
  },
  Jain: {
    fullName: 'Harsh Jain',
    role: 'Software Lead',
    bio: [
      'Jain steers Emperia’s computer vision and AI work, turning iris tracking, gaze calibration, and dynamic gesture recognition into seamless real-time interaction.',
      'He also leads rapid prototyping and mechanical design, shaping the 3D-printed casings for UniHub, RetroHub, and Third Eye, bridging software logic and physical form.',
    ],
  },
  Vaibhav: {
    fullName: 'Vaibhav Arya',
    role: 'Electronics Lead',
    bio: [
      'Vaibhav drives hardware miniaturization and embedded systems at Emperia, turning schematics into production-ready, commercial-grade PCBs that fit tight form factors.',
      'Pairing robust embedded firmware with considered product design, he keeps every device reliable, efficient, and able to scale from prototype to final product.',
    ],
  },
  Ayush: {
    fullName: 'Ayush',
    role: 'Management Assist',
    bio: [
      'Ayush supports Emperia’s management function, coordinating day to day across teams so technical and operational priorities stay aligned.',
      'Working with the management lead, he tracks tasks and follows up on pending items, the groundwork that keeps a growing startup moving without friction.',
    ],
  },
  Vansh: {
    fullName: 'Vansh Singh Solanki',
    role: 'Content & Videography Lead',
    bio: [
      'Vansh leads content and videography at Emperia, capturing the team’s work, from product builds to behind-the-scenes moments, as visual stories for the brand.',
      'From shooting to editing he owns the visual content pipeline end to end, so every video reflects the craft the team puts into its products.',
    ],
  },
  Yusuf: {
    fullName: 'Yusuf Ahamad',
    role: 'Content & Social Media Lead',
    bio: [
      'Yusuf leads Emperia’s content and social media, shaping how the company shows up online and keeping the brand’s voice consistent across platforms.',
      'Working where storytelling meets strategy, he turns the team’s technical work into content that’s approachable and shareable as Emperia builds an audience.',
    ],
  },
};

function tagSofaPerson(person, name) {
  person.group.userData.interactable = 'sofaPerson';
  person.group.userData.personName = name;
  state.sofaPeople = state.sofaPeople || [];
  state.sofaPeople.push({ name, group: person.group });
  return person;
}

function buildSofaPeople() {
  const cx = SOFA_CENTER_X;
  const seatY = SEAT_TOP_Y;
  const FACE_BACK = 0;                  // main (long) sofa faces +Z
  const FACE_LEFT_SOFA = Math.PI / 2;   // left arm sofa faces +X
  const FACE_RIGHT_SOFA = -Math.PI / 2; // right arm sofa faces -X
  const FACE_CORNER = Math.PI / 4;      // bisector of the two, i.e. at the corner

  // Sit-back positions, derived rather than guessed: the pelvis reaches
  // 0.14 behind the body centre, so a person sitting against a backrest has
  // their centre 0.14 in front of that backrest's inner face.
  const BACK_FACE = SOFA_BACK_Z + BACK_TH;
  const mainZ = BACK_FACE + 0.16;                    // long sofa row
  const armBackX = ARM_INNER_X + SEAT_DEPTH - BACK_TH; // arm backrest inner face, ±from centre
  const armSeatX = armBackX - 0.16;                  // arm-sofa sitters' centre line
  // Arm-sofa sitters must clear the long sofa's front face sideways, since
  // their legs swing across it (leg half-width 0.185).
  const ARM_MIN_Z = SEAT_FRONT_Z + 0.22;

  // Piyush — centre of the long sofa, grey gym vest, navy 3/4th pants,
  // left arm raised, showcasing a UniHub to the room
  const piyush = buildSeatedPerson(cx, mainZ, seatY, FACE_BACK, {
    shirtType: 'vest', shirtMat: mat.greyVest, pantsType: 'threefourth', pantsMat: mat.navyPants,
    hair: 'short', armPose: 'rest', raisedArm: -1,
    build: 'muscular', skinMat: mat.skinWheatish,
  });
  propUniHub(...piyush.leftHand, FACE_BACK, -Math.PI / 2.2);
  tagSofaPerson(piyush, 'Piyush');

  // Govind — right of Piyush, wears (clear) glasses, rust tee + khaki
  // shorts, sitting cross-legged up on the seat, turned toward Piyush with both
  // hands up cheering whatever Piyush is showing off — per Piyush.
  // Turned only slightly at the body (a bigger turn swings a shoulder corner
  // back into the backrest) and sat a touch forward to make room for it; the
  // rest of "looking at Piyush" is carried by the head turn.
  // Govind's proportions are already correct (tuned when he was set up
  // cross-legged) — no build/complexion override, per Piyush 2026-09-28:
  // "His proportion right now is proper though."
  tagSofaPerson(buildSeatedPerson(cx + 1.00, mainZ + 0.04, seatY, FACE_BACK - 0.2, {
    shirtType: 'tshirt', shirtMat: mat.rustTee, pantsType: 'shorts', pantsMat: mat.khakiShorts,
    hair: 'short', glasses: true, armPose: 'cheer', legs: 'crossed', headTurn: -0.8,
  }), 'Govind');

  // Jain — left of Piyush (moved further out per Piyush), messy long hair,
  // white tee, black shorts, laptop open on his lap
  const jainX = cx - 0.85;
  const jain = buildSeatedPerson(jainX, mainZ, seatY, FACE_BACK, {
    shirtType: 'tshirt', shirtMat: mat.whiteTee, pantsType: 'shorts', pantsMat: mat.blackWear,
    hair: 'messy', armPose: 'type', skinMat: mat.skinDark,
  });
  // far enough forward on the thigh that his hands land on the keyboard and
  // the raised screen stays in front of them
  propLaptop(jainX, jain.lapY, mainZ + 0.47, 0, 1.1);
  tagSofaPerson(jain, 'Jain');

  // Vaibhav — ON the corner where the long sofa meets the left arm sofa,
  // turned 45° to both of them (the bisector of the corner) so his body
  // faces the centre table, with his neck turned round toward Ayush. Per
  // Piyush. Sitting on the diagonal, his legs exit exactly through the
  // corner's open vertex, so they clear both seat boxes.
  // Nudged 0.12 FORWARD ALONG HIS OWN 45-degree facing (so +x and +z by
  // 0.085 each) — Sprint 4, after Piyush reported his legs going through the
  // sofa. Measured, not guessed: his shins were landing 10mm clear of the
  // main seat's front face at z=-7.34, and the seat's concave corner fillet
  // bulges up to ~47mm back into that notch, so a 10mm margin was really an
  // overlap. Everyone else sits against a straight seat edge; only the
  // corner sitter has material in front of him in BOTH directions, which is
  // why he is the only one this caught out. Moving him along the bisector
  // keeps him on the corner and keeps the pose Piyush specified.
  const vaibhavX = cx - (ARM_INNER_X + 0.23) + 0.085;
  const vaibhavZ = SOFA_BACK_Z + 0.53 + 0.085;
  const vaibhav = buildSeatedPerson(vaibhavX, vaibhavZ, seatY, FACE_CORNER, {
    shirtType: 'tshirt', shirtMat: mat.blackWear, pantsType: 'pajama', pantsMat: mat.pajama,
    hair: 'short', armPose: 'hold', headTurn: -0.75,
    build: 'thin', skinMat: mat.skinWheatish,
  });
  propMultimeter(...vaibhav.rightHand, FACE_CORNER, -Math.PI / 2.4);
  tagSofaPerson(vaibhav, 'Vaibhav');

  // Ayush — outer end of the left arm sofa (away from the corner/Vaibhav)
  // so Vaibhav has room, per Piyush. PCB in hand, laptop resting closed on
  // the cushion beside him, olive tee + charcoal shorts
  const ayushZ = Math.max(ARM_MIN_Z, SOFA_BACK_Z + 1.40);
  const ayush = buildSeatedPerson(cx - armSeatX, ayushZ, seatY, FACE_LEFT_SOFA, {
    shirtType: 'tshirt', shirtMat: mat.oliveTee, pantsType: 'shorts', pantsMat: mat.charcoalShorts,
    hair: 'short', armPose: 'hold', skinMat: mat.skinDark,
    build: 'fat',
  });
  propPCB(...ayush.rightHand, FACE_LEFT_SOFA, -Math.PI / 2.5);
  propLaptop(cx - armSeatX + 0.12, seatY + 0.01, ayushZ + 0.48, FACE_LEFT_SOFA, 0.15);
  tagSofaPerson(ayush, 'Ayush');

  // Vansh — right arm sofa, slouched well forward over the coffee table with
  // the pen in his hand just above the paper, per Piyush. He stays seated
  // BACK on the cushion: perching him forward is what previously drove his
  // knees out over the table and put his shin through the tabletop. The reach
  // comes entirely from the deep forward lean instead.
  const vanshRy = FACE_RIGHT_SOFA;
  // his splayed reaching hands land at vanshZ ± 0.26, and both have to stay
  // on the tabletop, which pins him to roughly this band of the arm sofa
  const vanshZ = Math.max(ARM_MIN_Z, SOFA_BACK_Z + 1.35);
  const vansh = buildSeatedPerson(cx + armSeatX, vanshZ, seatY, vanshRy, {
    shirtType: 'tshirt', shirtMat: mat.blueTee, pantsType: 'shorts', pantsMat: mat.stoneShorts,
    hair: 'short', armPose: 'reach', slouch: 0.85,
    build: 'thin',
  });
  // paper goes directly under the pen, rather than the pen being aimed at a
  // paper placed by eye
  propPaper(vansh.leftHand[0] - 0.02, 0.451, vansh.leftHand[2] + 0.08, 0.12);
  propPen(...vansh.leftHand, vanshRy);
  tagSofaPerson(vansh, 'Vansh');

  // Yusuf — right arm sofa, further along, black tee + blue slim jeans,
  // leaning in and looking across at the paper Vansh is writing on
  tagSofaPerson(buildSeatedPerson(cx + armSeatX, vanshZ + 0.58, seatY, FACE_RIGHT_SOFA, {
    shirtType: 'tshirt', shirtMat: mat.blackWear, pantsType: 'long', pantsMat: mat.blueJeans,
    hair: 'short', armPose: 'rest', slouch: 0.25, headTurn: -0.7,
    build: 'thin',
  }), 'Yusuf');
}

buildSofaPeople();

// ---------- double-sided center plinth ----------

function buildPlinth() {
  const px = 0, pz = 0.3;
  // Widened so the robotic arm's base sits fully on the deck (Piyush, 2026-09-27).
  const plinthW = 2.8, plinthD = 2.2, plinthH = 0.42;

  // Piyush (2026-09-26, round 2): STILL invisible from the back after the
  // frustumCulled/DoubleSide belt-and-suspenders fix. Root cause found:
  // there's no per-furniture collision anywhere in this file, only the
  // room's outer-wall clamp — so arrow-key walking lets the camera drive
  // straight INTO the plinth's solid volume. Standing inside a closed
  // FrontSide-culled box, every face's normal points away from you, so
  // nothing renders and you see straight through to whatever's beyond —
  // exactly "invisible, as if it isn't there". DoubleSide was the wrong
  // fix for this (it fixes flipped normals, not being inside a shell).
  // Real fix: keepOutsideRect() in updateNavigation now blocks the camera
  // from ever entering the plinth's rect in ROOM_COLLIDE_RECTS, so this
  // situation can't happen.
  const plinthBody = rbox(plinthW, plinthH, plinthD, mat.plinth, px, plinthH / 2, pz, 0, 0.025);
  plinthBody.frustumCulled = false;
  mat.plinth.side = THREE.DoubleSide;

  // The wider floor-inlay loop that used to sit out here (plinthW+1.6 x
  // plinthD+2.6) is REMOVED per Piyush, 2026-09-25 ("remove the bulbs from
  // around the plinth, only keep the LED strip") — its 4 point lights were
  // exactly the free-floating glow spots scattered across the open floor in
  // his screenshot, disconnected from any visible strip at that distance.
  // The one strip that actually hugs the plinth (buildPlinthUplights, below)
  // is now the only LED fixture here.

  // Entrance-facing half (+Z): the welcome screen stands as a backdrop, with
  // the arm / PCB / hourglass in front of it. Both display SURFACES stay —
  // only what was printed on them was removed, per Piyush.
  state.plinthWelcome = buildSignageBoard(px - 0.1, plinthH, pz + 0.15);
  // The arm is doubled, so the PCB and hourglass shift right to clear its
  // swing; at 2x it spans roughly -0.32..+0.70 in x around its base.
  state.roboticArm = buildRoboticArm(px - 0.85, plinthH, pz + 0.62, 2);
  buildPCBDisplay(px + 0.35, plinthH, pz + 0.55);
  buildHourglass(px + 0.95, plinthH, pz + 0.62);

  // sofa/window-facing half (-Z): the always-on device control panel
  // (Piyush, 2026-09-27 — moved here from the entrance-facing screen).
  state.controlPanel = buildControlPanelScreen(px + 0.1, plinthH, pz - 0.6);

  buildPlinthUplights(px, pz, plinthW, plinthD);

  // The two screens are their own click targets now (tagged in
  // buildSignageBoard/buildControlPanelScreen) — the bare deck itself isn't
  // clickable, since it's ambiguous which screen a click on open plinth
  // surface would mean.
}

// Floor-level lighting at the plinth's base. History: started as 3 round
// "light bulb" pucks (cylinder housing + gold lens); round 2 swapped the
// visible fixture for a strip but kept 3 bright (intensity 2.6) SpotLights
// alongside it for exhibit uplighting, plus 4 strip-midpoint PointLights —
// still read as bulbs. Round 3 spread those into more, dimmer lights — the
// SpotLights (26x brighter than the strip lights) were still the dominant
// visible "bulb" the whole time and got left alone by mistake. Piyush
// (2026-09-25, screenshot): "REMOVE THOSE... I want ONLY the LED strip as
// source of light around the plinth and nothing else!" — taken literally:
// the SpotLights are gone. This does remove the dramatic underlit look on
// the robotic arm/PCB/hourglass exhibits that they were originally for
// (Phase 1, signed off) — flagging that trade-off; say if a softer version
// of that effect is still wanted, now that it won't fight the strip.
// PERFORMANCE follow-up (Piyush, 2026-09-25: movement + UGV laggy):
// density:6 here meant 24 real PointLights just for this one strip — three's
// default forward renderer loops every light for every fragment of every
// mesh in the scene, so that's 24x the per-pixel light cost paid on every
// surface in the room, every frame, not just near the plinth. Cut to
// density:2 (8 lights) and the per-light intensity raised to compensate, so
// the strip still reads as a continuous glow rather than 4 sparse dots, at
// a third of the light count.
// Cut again, density:2 -> 1 (4 lights) — site got laggy again as the room
// grew (Piyush); intensity raised further so the glow still reads as
// continuous rather than 4 dots, same trade as the 2026-09-25 cut above.
function buildPlinthUplights(px, pz, plinthW, plinthD) {
  floorLedLoop(scene, px, pz, plinthW + 0.14, plinthD + 0.14, plinthUpLights, {
    y: 0.015, thick: 0.025, lightY: 0.08, intensity: 0.16, range: 0.95, density: 1, decay: 1,
  });
}

// One articulated claw finger: 3 tapering segments, each hinged off the end
// of the previous one via a small pivot-joint sphere, curling progressively
// more per joint — reads as a hook closing inward, matching a real
// industrial gripper (Piyush's reference photo) rather than a flat paddle.
// baseZ places the finger either side of the wrist centreline.
function buildClawFinger(parent, baseZ) {
  const segLens = [0.055, 0.045, 0.032];
  const segWidths = [0.026, 0.020, 0.015];
  const curls = [0.15, 0.5, 0.55]; // base tilt, then increasing inward curl
  // Piyush (2026-09-27): "clippers... need to be facing each other, bent
  // towards each other. Currently both of them are in same bent direction."
  // Root cause: this function builds both fingers identically (only baseZ
  // differs), so at REST they curl in the same absolute rotational sense
  // instead of mirroring toward the wrist's own centreline.
  // First attempt flipped the sign for whichever finger sits on the -Z
  // side, which produced a mirror shape alright — just the WRONG one: both
  // fingers ended up curling AWAY from centre (confirmed by measuring each
  // tip's position in the wrist's own local frame: finger1 went from
  // baseZ=0.032 to tipZ=0.0533, finger2 from -0.032 to -0.0533 — both
  // moving further from zero, i.e. splaying apart, not closing). Because
  // node.rotation.z=-PI/2 makes cos(z)=0, the growth axis this rotation.x
  // curls around is actually INDEPENDENT of which finger it is — so
  // getting them to converge means the finger on the +Z side needs the
  // NEGATIVE curl and the one on -Z needs the POSITIVE curl (verified the
  // same way: both tips then move from +-0.032 to +-0.0107, i.e. toward
  // zero). That's the opposite pairing from the first attempt, hence
  // baseZ<0 now maps to +1 where it used to map to -1.
  const mirror = baseZ < 0 ? 1 : -1;
  let node = new THREE.Group();
  node.position.set(0.06, 0, baseZ);
  node.rotation.z = -Math.PI / 2; // points outward along local +X
  node.rotation.x = mirror * curls[0];
  parent.add(node);
  const pivots = [node];
  for (let i = 0; i < segLens.length; i++) {
    if (i > 0) {
      const pivot = new THREE.Group();
      pivot.position.set(0, segLens[i - 1], 0);
      pivot.rotation.x = mirror * curls[i];
      node.add(pivot);
      node = pivot;
      pivots.push(pivot);
    }
    // Whole claw — segments and knuckle joints alike — is one solid plastic
    // part now (Piyush, 2026-09-27), not a metal claw with a rubber pad.
    rAddTo(node, segWidths[i], segLens[i], segWidths[i], mat.clawPlastic, 0, segLens[i] / 2, 0, segWidths[i] * 0.35);
    addTo(node, new THREE.SphereGeometry(segWidths[i] * 0.55, 10, 8), mat.clawPlastic, 0, segLens[i], 0);
  }
  // haptic contact sensor at the fingertip — same emissive gold motif as
  // the exposed "eye" sensors on the robot gallery figures
  addTo(node, new THREE.SphereGeometry(0.006, 8, 6), mat.goldEmissive, 0, segLens[segLens.length - 1] + 0.002, 0);
  // curls[] captured so Phase 3's click-to-pulsate animation can animate
  // each pivot back to its OWN resting angle, not a shared guess — mirrored
  // the same way as the rotations themselves above.
  pivots.forEach((p, i) => p.userData.restX = mirror * curls[i]);
  return pivots;
}

function buildRoboticArm(x, baseY, z, scale = 1) {
  const g = new THREE.Group();
  // Materials pass (Piyush, 2026-09-26 "make it realistic"): joints/base
  // switched from armMetal to the new matte-black armJoint, so the arm
  // reads as brushed-metal LINKS pinned together by dark actuator
  // housings — the real-world convention (KUKA/UR-style), instead of one
  // uniform brushed-metal finish everywhere.
  addTo(g, new THREE.CylinderGeometry(0.14, 0.16, 0.1, 16), mat.armJoint, 0, 0.05, 0);
  const shoulder = new THREE.Group();
  addTo(shoulder, new THREE.SphereGeometry(0.08, 16, 12), mat.armJoint, 0, 0, 0);
  const lowerArm = addTo(shoulder, new THREE.CylinderGeometry(0.05, 0.06, 0.42, 14), mat.armMetal, 0, 0.21, 0);
  const elbow = new THREE.Group();
  elbow.position.set(0, 0.42, 0);
  addTo(elbow, new THREE.SphereGeometry(0.065, 16, 12), mat.armJoint, 0, 0, 0);
  const upperArm = addTo(elbow, new THREE.CylinderGeometry(0.04, 0.05, 0.36, 14), mat.armMetal, 0.16, 0.16, 0, 0, 0, -Math.PI / 3.2);
  const wrist = new THREE.Group();
  wrist.position.set(0.3, 0.32, 0);
  addTo(wrist, new THREE.SphereGeometry(0.05, 16, 12), mat.armJoint, 0, 0, 0);

  // Haptic 2-finger CLAW gripper (Piyush, 2026-09-26, reference photo of a
  // real industrial arm) — replacing the first attempt's two straight
  // parallel jaws, which read as flat paddles rather than a gripper. Each
  // finger here is 3 tapering segments linked by visible pivot-joint
  // spheres, curling inward like a hook — matching the reference's
  // articulated claw instead of a flat pincer.
  rAddTo(wrist, 0.05, 0.05, 0.09, mat.armJoint, 0.045, 0, 0, 0.012);
  const fingerPivots = [...buildClawFinger(wrist, 0.032), ...buildClawFinger(wrist, -0.032)];

  elbow.add(wrist);
  shoulder.add(elbow);
  shoulder.position.set(0, 0.1, 0);
  shoulder.rotation.y = 0.5;
  g.add(shoulder);
  g.position.set(x, baseY, z);
  g.scale.setScalar(scale);
  elbow.userData.restX = elbow.rotation.x;
  g.userData.interactable = 'roboticArm';
  scene.add(g);
  return { group: g, elbow, fingerPivots };
}

function buildPCBDisplay(x, baseY, z) {
  const g = new THREE.Group();
  const tex = makeTexture(300, 220, (ctx, w, h) => {
    ctx.fillStyle = '#0e2a1c'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#3fae7c'; ctx.lineWidth = 2;
    for (let i = 0; i < 10; i++) {
      ctx.beginPath(); ctx.moveTo(Math.random() * w, Math.random() * h);
      ctx.lineTo(Math.random() * w, Math.random() * h); ctx.stroke();
    }
    // "AI" text marking REMOVED per Piyush, 2026-09-27 (previously left
    // deliberately as a component marking, flagged to ask — he said take it
    // off too). Board keeps its green circuit-trace pattern, just unlabeled.
  });
  addTo(g, new THREE.BoxGeometry(0.42, 0.02, 0.3), mat.chairDark, 0, 0.1, 0, Math.PI / 7);
  const board = addTo(g, new THREE.PlaneGeometry(0.4, 0.28), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 }), 0, 0.14, -0.03, -Math.PI / 2 + Math.PI / 7);
  addTo(g, new THREE.BoxGeometry(0.04, 0.14, 0.04), mat.chairDark, 0, 0.07, 0.12);
  g.position.set(x, baseY, z);
  scene.add(g);
}

// The entrance-facing screen stays blank until someone approaches it (see
// updatePlinthWelcome) — physically installed per Piyush's Phase 2 sign-off,
// content added later.
function drawBlankPlinthScreen(ctx, w, h) {
  ctx.fillStyle = '#0b0b0c'; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#6b5a30'; ctx.lineWidth = 4; ctx.strokeRect(12, 12, w - 24, h - 24);
}

const WELCOME_W = 900, WELCOME_H = 420, WELCOME_SS = 2;

function buildSignageBoard(x, baseY, z) {
  // Drawn at 2x and context-scaled (same fix the RetroHub screen needed) now
  // that clicking this board parks the camera right in front of it.
  const tex = makeTexture(WELCOME_W * WELCOME_SS, WELCOME_H * WELCOME_SS, (ctx) => {
    ctx.scale(WELCOME_SS, WELCOME_SS);
    drawBlankPlinthScreen(ctx, WELCOME_W, WELCOME_H);
  });
  // Piyush (2026-12-27): from the sofa side this board was showing its own
  // content mirrored through the back of the panel. It had been set
  // DoubleSide back in Phase 3, when it was the plinth's only screen and
  // being invisible from behind was the bug. That's no longer true — the
  // control panel now occupies the sofa-facing side — so DoubleSide just
  // leaks a mirrored image out the back. FrontSide, plus an opaque black
  // backing panel so the rear reads as a switched-off screen, not a hole.
  const board = new THREE.Mesh(
    new THREE.PlaneGeometry(1.8, 0.84),
    new THREE.MeshBasicMaterial({ map: tex, side: THREE.FrontSide }),
  );
  const backing = new THREE.Mesh(
    new THREE.PlaneGeometry(1.8, 0.84),
    new THREE.MeshBasicMaterial({ color: 0x07070a, side: THREE.FrontSide }),
  );
  backing.rotation.y = Math.PI;
  backing.position.set(x, baseY + 0.65, z - 0.012);
  scene.add(backing);
  board.position.set(x, baseY + 0.65, z);
  // Piyush (2026-09-27): welcomes an approaching visitor, then on click
  // shows an HTML info popup (see updatePlinthWelcome / the plinthInfo
  // overlay below) — no longer the device control menu, which moved to the
  // back screen (buildControlPanelScreen).
  board.userData.interactable = 'plinthInfo';
  scene.add(board);
  box(1.8, 0.05, 0.06, mat.chairDark, x, baseY + 0.22, z + 0.02);
  return { mesh: board, tex };
}

// Matches the back screen's own real-world aspect (1.3 / 0.75 = 1.733) so
// the panel doesn't stretch — declared here (not down by PLINTH_TOGGLES,
// where it's used again) because buildPlinth() calls this well before that
// point in the file.
const CONTROL_PANEL_W = 780, CONTROL_PANEL_H = 450;
// Piyush (2026-12-27): "the fonts on this TV screen appear blurred". The
// canvas was 1:1 with the layout space above, i.e. 780px of real texture
// stretched across a 1.3m screen that enterPlinthMenu then parks the camera
// 1.9m from — a straight upscale, same root cause as the receptionist card's
// blur. Drawn at 3x and scaled down in the context, so CONTROL_PANEL_W/H
// stay the layout/UV hit-testing space and none of the tap maths changes.
const CONTROL_PANEL_SS = 3;

function buildControlPanelScreen(x, baseY, z) {
  const screenW = 1.3, screenH = 0.75;
  const screenY = baseY + 0.62;
  // z runs toward the entrance (+Z); the screen's visible face points -Z
  // (toward the sofa), so every layer here must sit OUTSIDE (more negative
  // z than) the bezel's front face, never buried inside its depth.
  const bezelDepth = 0.04;
  box(screenW + 0.06, screenH + 0.06, bezelDepth, mat.chairDark, x, screenY, z);
  const bezelFrontZ = z - bezelDepth / 2;

  // Drawn blank here and repainted with the real appliance state right
  // after `appliances` is declared below (redrawControlPanel()) — drawing
  // it for real this early would read `appliances` before its own `const`
  // has initialized (buildPlinth() runs well before that declaration).
  const tex = makeTexture(CONTROL_PANEL_W * CONTROL_PANEL_SS, CONTROL_PANEL_H * CONTROL_PANEL_SS, (ctx) => {
    ctx.scale(CONTROL_PANEL_SS, CONTROL_PANEL_SS);
    drawBlankPlinthScreen(ctx, CONTROL_PANEL_W, CONTROL_PANEL_H);
  });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(screenW, screenH), new THREE.MeshBasicMaterial({ map: tex }));
  screen.rotation.y = Math.PI;
  screen.position.set(x, screenY, bezelFrontZ - 0.005);
  // Piyush (2026-09-27): "this control panel should be always visible, not
  // just after clicking on it" — the room-controls UI is painted here
  // unconditionally (see redrawControlPanel), clicking just zooms the
  // camera in for precise taps (enterPlinthMenu), it no longer reveals
  // otherwise-hidden content.
  screen.userData.interactable = 'controlPanel';
  scene.add(screen);

  box(0.55, 0.06, 0.3, mat.chairDark, x, baseY + 0.03, z);
  const poleBottom = baseY + 0.06, poleTop = screenY - screenH / 2;
  addTo(scene, new THREE.CylinderGeometry(0.03, 0.03, poleTop - poleBottom, 10), mat.chairDark, x, (poleBottom + poleTop) / 2, z);
  return { mesh: screen, tex };
}

// Piyush (2026-09-27): "doesn't look like an hourglass right now." Root
// cause — the two bulbs were solid bronze cones oriented BACKWARDS: each
// cone's WIDE base sat at the neck and its point faced outward, which
// builds a spindle/rugby-ball shape (widest in the MIDDLE) instead of an
// hourglass (narrowest at the neck, widest at both outer ends). Rebuilt
// with the bulbs' orientations swapped, glass instead of bronze so it reads
// as glassware, and actual sand inside. Also now clickable: flips over and
// the sand visibly drains from whichever bulb ends up on top into the one
// now on the bottom.
//
// Built around LOCAL Y=0 at the hourglass's own CENTRE (frame spans
// -half..+half), unlike every other builder in this file which works from
// its base — this one needs to flip in place around the point it actually
// rests on the plinth, not arc out from its base like a falling domino.
function buildHourglass(x, baseY, z) {
  const g = new THREE.Group();
  const frameH = 0.5, half = frameH / 2;
  for (const dx of [-0.09, 0.09]) for (const dz of [-0.09, 0.09]) {
    addTo(g, new THREE.CylinderGeometry(0.01, 0.01, frameH, 6), mat.bronze, dx, 0, dz);
  }
  addTo(g, new THREE.TorusGeometry(0.11, 0.008, 6, 16), mat.bronze, 0, half, 0, Math.PI / 2);
  addTo(g, new THREE.TorusGeometry(0.11, 0.008, 6, 16), mat.bronze, 0, -half, 0, Math.PI / 2);
  addTo(g, new THREE.TorusGeometry(0.11, 0.008, 6, 16), mat.bronze, 0, 0, 0, Math.PI / 2);

  const bulbH = 0.18, bulbR = 0.07;
  // bottom bulb: wide base resting on the floor ring, narrow apex up at the neck
  addTo(g, new THREE.ConeGeometry(bulbR, bulbH, 16), mat.glass, 0, -bulbH / 2, 0);
  // top bulb: wide base up at the ceiling ring, narrow apex down at the neck
  addTo(g, new THREE.ConeGeometry(bulbR, bulbH, 16), mat.glass, 0, bulbH / 2, 0, Math.PI, 0, 0);

  // Sand — a smaller cone nested inside each bulb, in the SAME orientation
  // as that bulb, so it sits flush against the glass floor. Its HEIGHT
  // (scale.y), not just visibility, is what animates, with position
  // compensated so the wide base stays pinned to the floor/ceiling ring as
  // it grows or drains — see setHourglassSand. Starts fully settled in the
  // bottom bulb, none in the top.
  const sandH0 = bulbH * 0.82, sandR = bulbR * 0.82;
  const bottomAnchor = -bulbH, topAnchor = bulbH;
  const sandBottom = addTo(g, new THREE.ConeGeometry(sandR, sandH0, 16), mat.sand, 0, bottomAnchor + sandH0 / 2, 0);
  const sandTop = addTo(g, new THREE.ConeGeometry(sandR, sandH0, 16), mat.sand, 0, topAnchor - sandH0 / 2, 0, Math.PI, 0, 0);
  sandTop.scale.y = 0.001;

  g.position.set(x, baseY + half, z);
  g.userData.interactable = 'hourglass';
  scene.add(g);
  state.hourglass = {
    group: g, sandBottom, sandTop, sandH0, bottomAnchor, topAnchor,
    upsideDown: false, flipping: false,
  };
}

// bottomLevel: fraction of sand currently in the (locally-named) bottom
// cone, 0..1 — the top cone always gets the complement, so the total
// amount of sand in the room's fixed two-cone budget never changes.
function setHourglassSand(hg, bottomLevel) {
  const s = Math.max(0.001, Math.min(1, bottomLevel));
  const sTop = Math.max(0.001, Math.min(1, 1 - bottomLevel));
  hg.sandBottom.scale.y = s;
  hg.sandBottom.position.y = hg.bottomAnchor + (hg.sandH0 / 2) * s;
  hg.sandTop.scale.y = sTop;
  hg.sandTop.position.y = hg.topAnchor - (hg.sandH0 / 2) * sTop;
}

// Click: flips the whole hourglass over (a quick mechanical tip, pivoting
// around its own centre per the note above), then drains the sand from
// whichever bulb the flip left on top into the one now on the bottom —
// slower than the flip itself, like an actual hourglass, not an instant
// swap. Toggles, so a second click flips it back and reverses the seep.
function playHourglassFlip() {
  const hg = state.hourglass;
  if (!hg || hg.flipping) return;
  hg.flipping = true;
  const wasUpsideDown = hg.upsideDown;
  hg.upsideDown = !wasUpsideDown;

  const fromRot = hg.group.rotation.x;
  const toRot = fromRot + Math.PI;
  tweenValue(1.0, (p) => {
    const e = p * p * (3 - 2 * p); // smoothstep
    hg.group.rotation.x = fromRot + (toRot - fromRot) * e;
  }, () => { hg.flipping = false; });

  const fromBottomLevel = wasUpsideDown ? 0 : 1;
  const toBottomLevel = wasUpsideDown ? 1 : 0;
  tweenValue(4.0, (p) => {
    setHourglassSand(hg, fromBottomLevel + (toBottomLevel - fromBottomLevel) * p);
  });
}

// Small compact speaker unit for the plinth menu's "Speaker" appliance — no
// real audio pipeline exists (or is wanted) for this, so it's a visual-only
// on/off cue: the status dot lights up when "on".
function buildSpeaker(x, y, z) {
  const g = new THREE.Group();
  const grilleTex = makeTexture(160, 220, (ctx, w, h) => {
    ctx.fillStyle = '#141210'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#0a0908';
    for (let gy = 14; gy < h - 10; gy += 9) {
      for (let gx = 8; gx < w - 8; gx += 9) {
        ctx.beginPath(); ctx.arc(gx, gy, 2.2, 0, Math.PI * 2); ctx.fill();
      }
    }
  });
  addTo(g, new THREE.BoxGeometry(0.16, 0.22, 0.08), new THREE.MeshStandardMaterial({ map: grilleTex, roughness: 0.7 }), 0, 0, 0);
  const statusMat = new THREE.MeshStandardMaterial({ color: 0x333333, emissive: 0x222222, emissiveIntensity: 0.3 });
  const status = addTo(g, new THREE.CircleGeometry(0.012, 12), statusMat, 0, -0.08, -0.041, 0, Math.PI, 0);
  g.position.set(x, y, z);
  scene.add(g);
  return { group: g, statusMesh: status, statusMat };
}

// Party-mode disco ball — hidden/tucked near the ceiling otherwise, descends
// on click into "party" mode. Icosahedron with detail:1 + flatShading reads
// as faceted/mirrored without needing a real environment-reflection rig.
const DISCO_RETRACTED_Y = ROOM.height - 0.2, DISCO_PARTY_Y = 2.7;
function buildDiscoBall() {
  const g = new THREE.Group();
  const ballMat = new THREE.MeshStandardMaterial({ color: 0xd8d8e2, metalness: 1, roughness: 0.15, flatShading: true });
  const ball = addTo(g, new THREE.IcosahedronGeometry(0.22, 1), ballMat, 0, 0, 0);
  addTo(g, new THREE.CylinderGeometry(0.006, 0.006, 0.5, 6), mat.chairDark, 0, 0.47, 0);
  g.position.set(0, DISCO_RETRACTED_Y, 0.5);
  g.visible = false;
  scene.add(g);
  return { group: g, ball };
}

// Party-mode laser beams — thin additive-blend cylinders fanned out from a
// ceiling-centre pivot per beam (one end pinned to the pivot's own origin,
// then the pivot itself is rotated), NOT real lights, per the light-budget
// rule elsewhere in this file: a handful of coloured emissive beams reads as
// convincingly "party" without paying per-fragment light cost room-wide.
function buildLasers() {
  const g = new THREE.Group();
  const colors = [0xff3355, 0x33ff88, 0x3388ff, 0xffaa33];
  const beams = colors.map((color, i) => {
    const pivot = new THREE.Group();
    const height = 7;
    const beamMat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.5,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.012, height, 6), beamMat);
    beam.position.y = -height / 2;
    pivot.add(beam);
    pivot.rotation.order = 'YXZ';
    pivot.rotation.y = (i / colors.length) * Math.PI * 2;
    pivot.rotation.x = Math.PI / 2.6;
    g.add(pivot);
    return pivot;
  });
  g.position.set(0, ROOM.height - 0.25, 0.5);
  g.visible = false;
  scene.add(g);
  return { group: g, beams };
}

buildPlinth();
// Mounted on the plinth's sofa-facing (-Z) vertical face, clear of both the
// floor-level LED strip (low, y~0.015-0.04) and the LED screen's post (x=0.1).
state.speaker = buildSpeaker(-0.9, 0.25, -0.55);
state.discoBall = buildDiscoBall();
state.lasers = buildLasers();

// ---------- lighting ----------

// Day sky half is pale and faintly cool now rather than warm cream — it is
// standing in for the blue sky outside (Piyush, 2026-12-31, "no orange hue
// expected"). The ground half stays the warm brown bounce off the cream
// marble, so the room keeps its warmth from below instead of going cold.
const hemi = new THREE.HemisphereLight(0xeaf0f8, 0x483824, 0.8);
scene.add(hemi);

// This is the room's workhorse for Piyush's "add ample ambient light" at
// night (2026-12-31). It had been a fixed 0.35 that never moved between day
// and night; setDayNight drives both its colour and intensity now. Ambient is
// the right instrument for that ask specifically: it is one vec3 uniform
// added per fragment, not a per-light loop iteration, so unlike a PointLight
// it lifts every face in the room — receptionist and team included — at
// literally zero frame cost. The room has three recorded framerate
// regressions caused by real-light COUNT and none caused by ambient.
const fill = new THREE.AmbientLight(0x554430, 0.35);
scene.add(fill);

const sun = new THREE.DirectionalLight(0xfff4e4, 1.45);
// Raised in Sprint 3. It used to sit at (-6, 3.5, -HD-4) aiming at (0,1,0),
// which is only about 9 degrees above horizontal — a low evening sun, fine
// while it cast nothing and the sky was a sunset, but wrong against the
// midday sky from Sprint 1 and badly wrong once it throws shadows (a 2m
// object would rake a 12m shadow across the floor). Now about 31 degrees,
// still on the -X side so it agrees with where the painted sun is in the
// backdrop, giving shadows a bit under twice object height.
sun.position.set(-9, 11, -HD - 5.5);
sun.target.position.set(0, 0, 0);
scene.add(sun); scene.add(sun.target);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
// Ortho frustum fitted to the room rather than left at the default 5-unit
// box, which would have covered a corner of it and clipped everything else.
Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 16, bottom: -16, near: 0.5, far: 48 });
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.022; // kills acne on the lathe-revolved bodies

// Piyush (2026-09-25): "I can still see the wall by the robots still has
// darker shade" — this was never a material bug (wallPlaster is the exact
// same material object on every wall). The `sun` above points in a
// direction with dot(N,L) negative for the entrance wall's normal (+X) and
// positive for the reception wall's (-X) — i.e. it lights the reception
// wall directly and skips the entrance/robot-gallery wall entirely, which
// then falls back to ambient/hemisphere only and reads visibly darker even
// with byte-identical materials. This is a second directional light aimed
// the other way specifically to balance that, not a colour/material fix.
const sunFillEntrance = new THREE.DirectionalLight(0xfdf3e6, 0.8);
sunFillEntrance.position.set(HW + 3, 3, -2);
sunFillEntrance.target.position.set(-HW, 1.5, -2);
scene.add(sunFillEntrance); scene.add(sunFillEntrance.target);

const interiorWarm = new THREE.PointLight(0xffcf9a, 0.9, 9, 2);
interiorWarm.position.set(-2, 2.8, 1);
scene.add(interiorWarm);
const interiorWarm2 = new THREE.PointLight(0xffcf9a, 0.9, 9, 2);
interiorWarm2.position.set(3, 2.8, -1);
scene.add(interiorWarm2);
const deskLight = new THREE.PointLight(0xfff0d0, 0.6, 5, 2);
deskLight.position.set(HW - 2, 2.2, HD - 1.5);
scene.add(deskLight);

// Piyush (2026-09-26): "even at night when everything is visible due to
// the cove light, team members aren't — why?" Two compounding reasons:
// (1) the cove strips are emissive MATERIAL, not a THREE.Light — they make
// the ceiling near them glow but cast zero actual light onto anything
// else, sofa people included. (2) the sofa nook sits deep by the window
// wall (SOFA_Z = -8.5) while the only two general-purpose room lights,
// interiorWarm/interiorWarm2 above, sit near the room's centre (z 1/-1)
// with only a 9-unit range — 8-10 units from the sofa nook, i.e. at or
// past their falloff edge, so they were contributing next to nothing
// there even before the day/night dimming. A dedicated light directly
// over the seating cluster fixes both at once.
// Intensity raised 1.0 -> 1.8 per Piyush (2026-09-27: "increase the
// intensity of light over the team members") — a single light, so this is
// free (real-light COST is about count, not intensity; see the robot
// gallery's light-count regressions elsewhere in this file for why that
// distinction matters).
const interiorWarmSofa = new THREE.PointLight(0xffcf9a, 1.8, 8, 2);
interiorWarmSofa.position.set(SOFA_CENTER_X, 2.7, SOFA_Z + 1.2);
scene.add(interiorWarmSofa);

state.hemi = hemi; state.sun = sun;
state.interiorLights = [interiorWarm, interiorWarm2, interiorWarmSofa, deskLight,
  ...signGlowLights, ...ceilingLampLights, ...plinthUpLights, ...deskGlowLights, ...robotGalleryLights];

function setDayNight(isDay) {
  state.isDay = isDay;
  state.skyMesh.material = isDay ? state.skyDayMat : state.skyNightMat;
  hemi.intensity = isDay ? 0.8 : 0.25;
  hemi.color.set(isDay ? 0xeaf0f8 : 0xa9aec0);
  // Night ambient carries the "actual hotel/office lobby at night" read
  // (Piyush, 2026-12-31). Warmer and much lighter than the day tone, because
  // a lobby after dark is lit by its own fixtures, not by moonlight — the
  // hemisphere above stays faintly cool so the two don't collapse into a
  // flat dim version of daytime.
  fill.color.set(isDay ? 0x554430 : 0xc9a97e);
  // Trimmed from 0.45 because the night key below now carries part of the
  // load that was pure ambient before. Overall level stays where Piyush
  // approved it; what changes is that it now has direction.
  fill.intensity = isDay ? 0.35 : 0.34;
  sunFillEntrance.intensity = isDay ? 0.8 : 0.03;

  // The ONE shadow caster serves both modes by moving, rather than a second
  // light paying for a second depth pass. Day: low and from the window side,
  // agreeing with the painted sun. Night: a warm key from the ceiling, which
  // is what actually lights a lobby after dark.
  // This exists because night previously had NO cast shadows whatsoever —
  // the sun dropped to 0.05, so its map darkened nothing and only the
  // contact decals grounded anything. Piyush opened the room at 02:34, got
  // the night build, and correctly saw almost no change from Sprint 3.
  if (isDay) {
    sun.position.set(-9, 11, -HD - 5.5);
    sun.target.position.set(0, 0, 0);
    sun.color.set(0xfff4e4);
    sun.intensity = 1.45;
  } else {
    sun.position.set(2.5, 13, 2.0);
    sun.target.position.set(0.5, 0, -3);
    sun.color.set(0xffd7a4);
    sun.intensity = 0.78;
  }
  sun.target.updateMatrixWorld();
  state.interiorLights.forEach(l => { l.intensity = isDay ? l.userData.day ?? l.intensity : (l.userData.night ?? l.intensity * 1.6); });
  // The HUD day/night toggle was removed (Piyush, 2026-12-27); day/night is
  // driven by the RetroHub mode presets now, so setDayNight itself stays.
}
state.interiorLights.forEach(l => { l.userData.day = l.intensity; l.userData.night = l.intensity * 1.7; });
// The sofa light gets its night level set outright rather than taking the
// blanket x1.7 (Piyush, 2026-12-27: at night "the rest of the team should
// also be lightened up by ambient light"). x1.7 only reached 3.06, which left
// the team murky and their lower halves lost once the sun and hemi drop away.
// Raised here rather than by adding a second lamp — the room has a documented
// history of real-light COUNT regressions, and intensity on an existing light
// is free. Day is deliberately left at its approved 1.8. The UniHub in
// Piyush's raised hand stays the brightest thing in the nook either way: it
// is emissive material, not lit geometry, so turning this up does not chase
// it.
interiorWarmSofa.userData.night = 9.5;
// The receptionist had exactly the problem the team had, for the same reason
// (Piyush, 2026-12-31: her face has "not much light source" after dark).
// deskLight is the only fixture near her and the blanket x1.7 only carried it
// to 1.02. Set outright, like the sofa light above, and for the same reason:
// turning up a light that already exists is free, adding one is not.
deskLight.userData.night = 3.2;
// The room's two general-purpose lamps reached only 1.53 at night, which is
// what left the floor between the nook and reception reading as a dim cave
// rather than a lit lobby.
interiorWarm.userData.night = 2.6;
interiorWarm2.userData.night = 2.6;

setDayNight(BOOT_MODE === 'day');

// ---------- Phase 7: split look (WASD) / move (arrows) navigation ----------
// Piyush, 2026-09-27: twin-stick split — WASD tilts/turns the camera (look),
// arrow keys move the player's position. Replaces the old single-group
// walk+turn scheme (up/down walk, left/right turn).

const keys = {
  up: false, down: false, left: false, right: false,
  lookUp: false, lookDown: false, lookLeft: false, lookRight: false,
};
const ARROW_KEYS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
const LOOK_CODES = { KeyW: 'lookUp', KeyS: 'lookDown', KeyA: 'lookLeft', KeyD: 'lookRight' };
window.addEventListener('keydown', e => {
  if (ARROW_KEYS[e.key]) { keys[ARROW_KEYS[e.key]] = true; e.preventDefault(); }
  if (LOOK_CODES[e.code]) keys[LOOK_CODES[e.code]] = true;
});
window.addEventListener('keyup', e => {
  if (ARROW_KEYS[e.key]) keys[ARROW_KEYS[e.key]] = false;
  if (LOOK_CODES[e.code]) keys[LOOK_CODES[e.code]] = false;
});

// Mobile (Piyush, 2026-09-27): two on-screen joysticks in landscape, touch
// only — left mirrors WASD (look), right mirrors the arrow keys (move).
// Both just drive the same `keys` flags above, so updateNavigation doesn't
// need to know whether the input came from a keyboard or a thumb.
// joystickActive tracks which stick is actively being dragged right now, so
// updateNavigation can halve speed only for live joystick input (Piyush,
// 2026-12-31) instead of sniffing device/pointer type — a touch-capable
// laptop matches `pointer: coarse` too and that wrongly slowed its keyboard
// controls even though it was never touching the joysticks.
const joystickActive = { look: false, move: false };
function bindJoystick(baseEl, knobEl, map, activeKey) {
  const RADIUS = 40, DEADZONE = 0.35;
  let pid = null;
  function apply(nx, ny) {
    keys[map.left] = nx < -DEADZONE;
    keys[map.right] = nx > DEADZONE;
    keys[map.up] = ny < -DEADZONE;
    keys[map.down] = ny > DEADZONE;
  }
  function move(e) {
    const r = baseEl.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    const dist = Math.hypot(dx, dy) || 1;
    const clamped = Math.min(dist, RADIUS);
    knobEl.style.transform = `translate(${(dx / dist) * clamped}px, ${(dy / dist) * clamped}px)`;
    apply(dx / RADIUS, dy / RADIUS);
  }
  function release(e) {
    if (e.pointerId !== pid) return;
    pid = null;
    joystickActive[activeKey] = false;
    knobEl.style.transform = 'translate(0px, 0px)';
    apply(0, 0);
  }
  baseEl.addEventListener('pointerdown', e => { pid = e.pointerId; joystickActive[activeKey] = true; baseEl.setPointerCapture(pid); move(e); });
  baseEl.addEventListener('pointermove', e => { if (e.pointerId === pid) move(e); });
  baseEl.addEventListener('pointerup', release);
  baseEl.addEventListener('pointercancel', release);
}
bindJoystick(
  document.querySelector('#joystick-left .joy-base'), document.querySelector('#joystick-left .joy-knob'),
  { up: 'lookUp', down: 'lookDown', left: 'lookLeft', right: 'lookRight' }, 'look',
);
bindJoystick(
  document.querySelector('#joystick-right .joy-base'), document.querySelector('#joystick-right .joy-knob'),
  { up: 'up', down: 'down', left: 'left', right: 'right' }, 'move',
);
// Phase 7 follow-up (Piyush, 2026-12-27): same touch+orientation check also
// drives the rotate-device prompt — landscape shows the joysticks, portrait
// shows the rotate overlay instead. Mutually exclusive, one source of truth.
const rotateVideo = document.querySelector('#rotate-overlay video');
function updateMobileLayout() {
  const isTouch = matchMedia('(pointer: coarse)').matches;
  const isLandscape = window.innerWidth > window.innerHeight;
  const needRotate = isTouch && !isLandscape;
  document.body.classList.toggle('show-joysticks', isTouch && isLandscape);
  document.body.classList.toggle('need-rotate', needRotate);
  if (rotateVideo) { if (needRotate) rotateVideo.play().catch(() => {}); else rotateVideo.pause(); }

  // The intro's #intro-tilt panel (shown instead of #intro-controls on mobile
  // portrait) has no Okay button of its own — it was stuck on screen forever
  // after rotating, since nothing ever re-checked orientation to close it.
  if (isTouch && isLandscape && document.body.classList.contains('intro-showing')) {
    dismissIntro();
  }
}
updateMobileLayout();
window.addEventListener('resize', updateMobileLayout);
window.addEventListener('orientationchange', updateMobileLayout);

const MOVE_SPEED = 3.0; // +25% (Piyush, 2026-12-27); look speed unchanged
const TURN_SPEED = 1.8;
const JOYSTICK_SPEED_SCALE = 0.5; // applied only while a stick is actually being dragged — see joystickActive
const PITCH_LIMIT = Math.PI / 2 * 0.85; // clamp short of straight up/down, avoids gimbal flip at +-90deg
const MARGIN = 0.4;
const forward = new THREE.Vector3();
const right = new THREE.Vector3();

// Piyush (2026-09-26): the plinth kept reading as "invisible from the
// back". Root cause — there was no per-furniture collision anywhere in
// this file, only the outer room-wall clamp below, so arrow-key walking
// could drive the camera straight INTO the plinth's solid volume.
// Standing inside a closed box, every face's normal points away from you
// (FrontSide culling), so nothing renders and you see straight through to
// whatever's beyond — exactly "invisible, as if it isn't there". Fixing
// the normals/culling on the box itself was the wrong layer to fix this
// at; the actual bug is that the camera should never have been able to
// get in there.
//
// Phase 4 (Piyush, 2026-09-27): generalised beyond just the plinth — every
// other major piece of furniture was still walk-through. Two kinds of rect:
//   - FREESTANDING (ROOM_COLLIDE_RECTS): nothing but open floor on all 4
//     sides, so the camera gets pushed out toward whichever edge is nearest.
//   - WALL-BACKED (WALL_COLLIDE_RECTS): flush against a room wall on one
//     side. Nearest-edge doesn't work here — the existing room-wall clamp
//     already lets the camera get closer to that wall than the piece's own
//     far face, so "nearest edge" can pick the wall side and shove the
//     camera toward the wall, which the wall clamp then fights every frame.
//     These always resolve to their single named `open` edge (the side that
//     actually faces the room) instead.
const ROOM_COLLIDE_RECTS = [
  { minX: -1.6, maxX: 1.6, minZ: -1.0, maxZ: 1.5 },       // plinth (slab + arm/PCB/hourglass/screen)
  { minX: -2.3, maxX: 3.1, minZ: -8.4, maxZ: -5.85 },     // main sofa sectional + coffee table
];
const WALL_COLLIDE_RECTS = [
  // visitor's sofa set, backed onto the front wall (+Z) — open toward -Z
  { rect: { minX: -2.5, maxX: 2.5, minZ: 7.9, maxZ: 11 }, open: 'minZ' },
  // reception desk, against the reception wall (+X) — open toward -X
  { rect: { minX: 4.05, maxX: 6.8, minZ: 2.6, maxZ: 5.15 }, open: 'minX' },
  // robot gallery, embedded in the entrance wall (-X) — open toward +X
  { rect: { minX: -6.8, maxX: -5.80, minZ: -6.1, maxZ: 3.3 }, open: 'maxX' },
  // UGV charging dock, against the front wall (+Z) — open toward -Z. Tagged
  // ugvOwn so UGV_OBSTACLES (below) can exclude it — this rect keeps the
  // CAMERA out of the dock, but the UGV itself has to be able to sit inside
  // its own dock and drive back into it, not treat it as something to
  // detour around.
  { rect: { minX: 5.55, maxX: 6.45, minZ: 9.55, maxZ: 10.6 }, open: 'minZ', ugvOwn: true },
];

function keepOutsideRect(pos, rect) {
  if (pos.x <= rect.minX || pos.x >= rect.maxX || pos.z <= rect.minZ || pos.z >= rect.maxZ) return;
  const dLeft = pos.x - rect.minX, dRight = rect.maxX - pos.x;
  const dBack = pos.z - rect.minZ, dFront = rect.maxZ - pos.z;
  const m = Math.min(dLeft, dRight, dBack, dFront);
  if (m === dLeft) pos.x = rect.minX;
  else if (m === dRight) pos.x = rect.maxX;
  else if (m === dBack) pos.z = rect.minZ;
  else pos.z = rect.maxZ;
}

function keepOutsideWallRect(pos, rect, open) {
  if (pos.x <= rect.minX || pos.x >= rect.maxX || pos.z <= rect.minZ || pos.z >= rect.maxZ) return;
  if (open === 'minX') pos.x = rect.minX;
  else if (open === 'maxX') pos.x = rect.maxX;
  else if (open === 'minZ') pos.z = rect.minZ;
  else pos.z = rect.maxZ;
}

// Same furniture footprints the camera can't walk into, reused as solid
// obstacles for the UGV's seek-the-camera pathing below — every rect here
// blocks the UGV regardless of which edge the camera-clamp treats as "open".
const UGV_OBSTACLES = [...ROOM_COLLIDE_RECTS, ...WALL_COLLIDE_RECTS.filter(w => !w.ugvOwn).map(w => w.rect)];
const UGV_RADIUS = 0.28;
const UGV_AVOID_RANGE = 0.9;

function closestPointOnRect(px, pz, rect) {
  return { x: Math.min(rect.maxX, Math.max(rect.minX, px)), z: Math.min(rect.maxZ, Math.max(rect.minZ, pz)) };
}

// Simple potential-field repulsion: every obstacle within UGV_AVOID_RANGE
// pushes back proportionally to how close it is, summed across all of them —
// enough to steer a curve around the room's sparse rectangular furniture
// without full pathfinding. Each rect's push also gets a tangential
// component (the outward normal rotated 90°), not just the straight-back
// one — a target directly behind a wide rect (dead centre) would otherwise
// push straight back against straight-ahead attraction with zero sideways
// component, cancel out, and stall in a standoff right at its edge instead
// of ever curving around it (caught by stepping the seek phase in Chrome:
// it sat at the reception desk's boundary until the seekT timeout fired).
function ugvAvoidanceVector(px, pz) {
  let ax = 0, az = 0;
  UGV_OBSTACLES.forEach(rect => {
    const c = closestPointOnRect(px, pz, rect);
    let dx = px - c.x, dz = pz - c.z;
    let dist = Math.hypot(dx, dz);
    if (dist < 1e-4) { dx = px - (rect.minX + rect.maxX) / 2; dz = pz - (rect.minZ + rect.maxZ) / 2; dist = Math.hypot(dx, dz) || 1; }
    const margin = UGV_AVOID_RANGE + UGV_RADIUS;
    if (dist < margin) {
      const strength = (margin - dist) / margin;
      const nx = dx / dist, nz = dz / dist;
      ax += (nx - nz * 0.6) * strength;
      az += (nz + nx * 0.6) * strength;
    }
  });
  return { x: ax, z: az };
}

function ugvClampOutsideObstacles(pos) {
  UGV_OBSTACLES.forEach(rect => {
    keepOutsideRect(pos, { minX: rect.minX - UGV_RADIUS, maxX: rect.maxX + UGV_RADIUS, minZ: rect.minZ - UGV_RADIUS, maxZ: rect.maxZ + UGV_RADIUS });
  });
}

function updateNavigation(dt) {
  // Arrow-key nav is suspended while a scripted camera view (person detail,
  // receptionist card, plinth menu) owns the camera — state.viewMode is
  // 'free' the rest of the time.
  if (state.viewMode !== 'free') return;
  const turnSpeed = TURN_SPEED * (joystickActive.look ? JOYSTICK_SPEED_SCALE : 1);
  if (keys.lookLeft) freeYaw += turnSpeed * dt;
  if (keys.lookRight) freeYaw -= turnSpeed * dt;
  if (keys.lookUp) freePitch = Math.min(PITCH_LIMIT, freePitch + turnSpeed * dt);
  if (keys.lookDown) freePitch = Math.max(-PITCH_LIMIT, freePitch - turnSpeed * dt);
  // Always re-derive rotation from freeYaw/freePitch rather than nudging
  // camera.rotation.y directly (Piyush, 2026-09-27 — "left/right feels
  // inverted, depends on where I was standing before I clicked"). Root
  // cause: THREE.Euler's XYZ decomposition extracts the middle (Y) angle via
  // Math.asin(), which is mathematically restricted to [-pi/2, pi/2]. Once
  // free-roam yaw wanders past +-90 deg (completely normal after turning to
  // face a side wall), restoring the camera's quaternion after a scripted
  // view forces Three onto the OTHER valid XYZ decomposition of the same
  // orientation: rotation.x and .z flip to +-pi and y becomes (pi - y)
  // instead of (0, y, 0) — confirmed empirically (yaw 2.0 rad round-tripped
  // to x:-pi, y:1.1416, z:-pi). That's still the same physical orientation,
  // but it silently reverses which way increasing/decreasing rotation.y
  // reads on screen, and it only shows up past that 90-degree threshold —
  // exactly the "depends where I was standing" symptom. freeYaw is tracked
  // independently of any quaternion round-trip, so it can't inherit that
  // ambiguity, and resetting rotation from it every frame self-corrects
  // regardless of what a scripted-view exit left in rotation.x/z.
  camera.rotation.set(freePitch, freeYaw, 0);

  if (keys.up || keys.down || keys.left || keys.right) {
    camera.getWorldDirection(forward);
    forward.y = 0; forward.normalize();
    right.set(-forward.z, 0, forward.x); // camera's local +X, world-space
    const moveSpeed = MOVE_SPEED * (joystickActive.move ? JOYSTICK_SPEED_SCALE : 1);
    if (keys.up) { camera.position.x += forward.x * moveSpeed * dt; camera.position.z += forward.z * moveSpeed * dt; }
    if (keys.down) { camera.position.x -= forward.x * moveSpeed * dt; camera.position.z -= forward.z * moveSpeed * dt; }
    if (keys.left) { camera.position.x -= right.x * moveSpeed * dt; camera.position.z -= right.z * moveSpeed * dt; }
    if (keys.right) { camera.position.x += right.x * moveSpeed * dt; camera.position.z += right.z * moveSpeed * dt; }
  }
  ROOM_COLLIDE_RECTS.forEach(r => keepOutsideRect(camera.position, r));
  WALL_COLLIDE_RECTS.forEach(({ rect, open }) => keepOutsideWallRect(camera.position, rect, open));
  camera.position.x = Math.min(HW - MARGIN, Math.max(-HW + MARGIN, camera.position.x));
  camera.position.z = Math.min(HD - MARGIN, Math.max(-HD + MARGIN, camera.position.z));
  camera.position.y = EYE_HEIGHT;
}

// ---------- ambient animations (Phase 3) ----------

// Cove strips breathe slowly — on mat.coveGlow only (see its definition),
// not the shared goldEmissive every other gold accent in the room uses.
function updateCoveGlow(t) {
  mat.coveGlow.emissiveIntensity = 1.4 + Math.sin(t * 0.6) * 0.35;
}

// Entrance-facing screen: blank until someone approaches, then glows and
// greets them (Piyush, 2026-09-27). Redrawn only when the eased proximity
// amount actually changes (not every frame) — same "don't repaint a canvas
// + re-upload its texture for content nobody's looking at yet" lesson
// learned the hard way on this exact plinth once already (see the old LED-
// screen lag fix this replaced).
// Tap/click affordance drawn procedurally — a pointing hand under two
// outward-travelling rings. `pulse` is a free-running seconds counter; the
// rings are offset half a cycle apart so there's always one mid-flight.
function drawHandClickIcon(ctx, cx, cy, size, pulse, alpha) {
  // Piyush (2026-12-27): the first version "looks childish and its pulses are
  // too fast... appear AI slop." Two chunky rings at a 1.25s cycle read as a
  // cheap attention-grabber. Now a single ring on a slow ~4s cycle, thin and
  // low-contrast, easing out rather than travelling at constant speed.
  const t = (pulse * 0.25) % 1;
  const ringEase = 1 - Math.pow(1 - t, 2);
  ctx.beginPath();
  ctx.arc(cx, cy, size * (0.62 + ringEase * 0.55), 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(232,201,135,${Math.pow(1 - t, 1.6) * 0.3 * alpha})`;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // A static hairline ring gives the mark a defined edge so the moving one
  // doesn't read as the whole icon.
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.62, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(232,201,135,${0.22 * alpha})`;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  // Hand itself breathes very slightly in sympathy with the rings.
  //
  // Geometry matters here: the first attempt put a single extended finger
  // dead-centre on the palm with the thumb buried, and the silhouette read
  // as an obscene gesture rather than a pointing hand. The index finger is
  // therefore offset to the LEFT of the palm, with the three folded fingers
  // showing as knuckle bumps to its right and the thumb clearly proud of the
  // left edge — that combination is what makes it read as "pointing".
  // Hand drawn as thin line-art rather than a filled blob — the solid
  // silhouette at these proportions was what made it read as a toy. Slimmer
  // digits, a slow 4s breath, and a stroke weight that matches the rings.
  const s = size * (1 + Math.sin(pulse * Math.PI * 0.5) * 0.025);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = `rgba(232,201,135,${0.92 * alpha})`;
  ctx.lineWidth = Math.max(1.6, s * 0.052);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  // folded fingers — shallow knuckles to the right of the pointing finger
  [[0.04, -0.13], [0.17, -0.10], [0.29, -0.04]].forEach(([fx, top]) => {
    ctx.beginPath(); ctx.roundRect(s * (fx - 0.055), s * top, s * 0.11, s * 0.26, s * 0.055); ctx.stroke();
  });
  // palm
  ctx.beginPath(); ctx.roundRect(-s * 0.27, -s * 0.04, s * 0.62, s * 0.44, s * 0.14); ctx.stroke();
  // extended index finger, offset left of the palm's centre
  ctx.beginPath(); ctx.roundRect(-s * 0.26, -s * 0.56, s * 0.12, s * 0.56, s * 0.06); ctx.stroke();
  // thumb, crossing the front of the palm from its left edge
  ctx.save();
  ctx.rotate(0.34);
  ctx.beginPath(); ctx.roundRect(-s * 0.26, s * 0.08, s * 0.28, s * 0.115, s * 0.057); ctx.stroke();
  ctx.restore();
  ctx.restore();
}

// Piyush (2026-12-27): the full room walkthrough was crammed onto this screen
// at 18px and read as "dumb shit". The screen now carries only the greeting
// and a tap affordance; the walkthrough itself moved into the click overlay
// (#plinth-info-overlay), where it has room to breathe.
function drawPlinthWelcomeScreen(ctx, w, h, amount, pulse = 0) {
  drawBlankPlinthScreen(ctx, w, h);
  if (amount < 0.01) return;
  ctx.strokeStyle = `rgba(216,180,103,${0.3 + amount * 0.55})`;
  ctx.lineWidth = 4;
  ctx.strokeRect(12, 12, w - 24, h - 24);
  const glow = ctx.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, w * 0.6);
  glow.addColorStop(0, `rgba(232,201,135,${0.18 * amount})`);
  glow.addColorStop(1, 'rgba(232,201,135,0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
  if (amount < 0.15) return;
  const textAlpha = Math.min(1, (amount - 0.15) / 0.6);
  ctx.textAlign = 'center';
  // Piyush (2026-12-27): the rule used to sit BELOW the headline, which
  // grouped it with the icon and left the kicker jammed against the title
  // with nothing separating them — three elements stacked tight with no
  // hierarchy. The rule now closes off the kicker (matching its width, so
  // the pair reads as one unit), then a deliberate margin before the
  // headline block.
  const k = 'Emperia Smart Solutions';
  const kw = kickerWidth(ctx, k, 14);
  drawKicker(ctx, k, w / 2 - kw / 2, h * 0.185, 14, `rgba(169,154,124,${textAlpha})`);
  goldRule(ctx, w / 2 - kw / 2, h * 0.25, kw, 2, `rgba(184,134,63,${0.75 * textAlpha})`);
  ctx.fillStyle = `rgba(232,201,135,${textAlpha})`;
  ctx.font = `700 40px ${TYPE.serif}`;
  // Hard-broken after "the" rather than auto-wrapped (Piyush, 2026-12-27) —
  // letting it find its own break read "bookish"; this is a title, so the
  // line break is part of how it's set.
  ctx.fillText('Welcome to the', w / 2, h * 0.44);
  ctx.fillText('Future of Smart Interactions!', w / 2, h * 0.44 + 52);
  drawHandClickIcon(ctx, w / 2, h * 0.80, 44, pulse, textAlpha);
}

function redrawPlinthWelcome(amount, pulse) {
  const { tex } = state.plinthWelcome;
  const ctx = tex.image.getContext('2d');
  ctx.setTransform(WELCOME_SS, 0, 0, WELCOME_SS, 0, 0);
  drawPlinthWelcomeScreen(ctx, WELCOME_W, WELCOME_H, amount, pulse);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  tex.needsUpdate = true;
}

const PLINTH_WELCOME_ENTER = 4.0, PLINTH_WELCOME_EXIT = 4.8;
let plinthWelcomeOn = false, plinthWelcomeAmount = 0, plinthWelcomeDrawnAmount = -1;
let plinthPulseT = 0, plinthPulseDrawnT = -1;
function updatePlinthWelcome(dt) {
  if (!state.plinthWelcome) return;
  const m = state.plinthWelcome.mesh;
  const dist = Math.hypot(camera.position.x - m.position.x, camera.position.z - m.position.z);
  if (dist < PLINTH_WELCOME_ENTER) plinthWelcomeOn = true;
  else if (dist > PLINTH_WELCOME_EXIT) plinthWelcomeOn = false;
  const prevAmount = plinthWelcomeAmount;
  plinthWelcomeAmount += ((plinthWelcomeOn ? 1 : 0) - plinthWelcomeAmount) * Math.min(1, dt * 2.5);
  if (prevAmount < 0.05 && plinthWelcomeAmount >= 0.05) playPopupChime();
  plinthPulseT += dt;
  // The pulse needs repainting while the screen is lit, but a canvas redraw +
  // texture re-upload every frame is exactly the cost this file has been bitten
  // by before — 20fps is plenty for a slow ring.
  const amountChanged = Math.abs(plinthWelcomeAmount - plinthWelcomeDrawnAmount) > 0.008;
  const pulseDue = plinthWelcomeAmount > 0.05 && plinthPulseT - plinthPulseDrawnT > 0.05;
  if (amountChanged || pulseDue) {
    redrawPlinthWelcome(plinthWelcomeAmount, plinthPulseT);
    plinthWelcomeDrawnAmount = plinthWelcomeAmount;
    plinthPulseDrawnT = plinthPulseT;
  }
}

// Receptionist idle: a continuous breathing bob, plus sparse timer-driven
// blinks and glances — timers so it reads as idle behaviour rather than a
// robotic constant oscillation.
const receptionistIdle = { blinkTimer: 2 + Math.random() * 3, blinking: false, blinkT: 0, glanceTimer: 5 + Math.random() * 4, glancing: false, glanceT: 0 };
const BLINK_DUR = 0.14, GLANCE_DUR = 1.6, GLANCE_ANGLE = -0.3;
function updateReceptionistIdle(dt, t) {
  const r = state.receptionist;
  if (!r) return;
  r.upper.position.y = r.upper.userData.baseY + (r.standRise || 0) + Math.sin(t * 1.1) * 0.006;

  receptionistIdle.blinkTimer -= dt;
  if (!receptionistIdle.blinking && receptionistIdle.blinkTimer <= 0) {
    receptionistIdle.blinking = true; receptionistIdle.blinkT = 0;
  }
  if (receptionistIdle.blinking) {
    receptionistIdle.blinkT += dt;
    const p = receptionistIdle.blinkT / BLINK_DUR;
    const closed = p < 0.5 ? p * 2 : 2 - p * 2;
    r.eyes.forEach(e => e.scale.y = 1 - closed * 0.85);
    if (p >= 1) {
      receptionistIdle.blinking = false;
      r.eyes.forEach(e => e.scale.y = 1);
      receptionistIdle.blinkTimer = 2.5 + Math.random() * 3.5;
    }
  }

  receptionistIdle.glanceTimer -= dt;
  if (!receptionistIdle.glancing && receptionistIdle.glanceTimer <= 0) {
    receptionistIdle.glancing = true; receptionistIdle.glanceT = 0;
  }
  if (receptionistIdle.glancing) {
    receptionistIdle.glanceT += dt;
    const p = receptionistIdle.glanceT / GLANCE_DUR;
    const ease = Math.sin(Math.min(p, 1) * Math.PI); // out and back
    r.headGroup.rotation.y = GLANCE_ANGLE * ease;
    if (p >= 1) {
      receptionistIdle.glancing = false;
      r.headGroup.rotation.y = 0;
      receptionistIdle.glanceTimer = 6 + Math.random() * 5;
    }
  }
}

// Eases her up out of her chair into a Namaste greeting as the camera
// approaches, and back down as it leaves. Legs stay put (they're never
// visible past the desk's own counter panel — see buildDesk), so "standing"
// is just the visible upper body (upper.position.y, via r.standRise read in
// updateReceptionistIdle) rising by RECEPTION_STAND_RISE while her rest-pose
// arms swap for the Namaste rig at the eased amount's midpoint.
const RECEPTION_GREET_ENTER = 3.2, RECEPTION_GREET_EXIT = 3.8;
const RECEPTION_STAND_RISE = 0.40;
let receptionGreetOn = false, receptionGreetAmount = 0;
function updateReceptionistGreeting(dt) {
  const r = state.receptionist;
  if (!r || !r.greetRig) return;
  const dist = Math.hypot(camera.position.x - r.group.position.x, camera.position.z - r.group.position.z);
  if (dist < RECEPTION_GREET_ENTER) receptionGreetOn = true;
  else if (dist > RECEPTION_GREET_EXIT) receptionGreetOn = false;
  receptionGreetAmount += ((receptionGreetOn ? 1 : 0) - receptionGreetAmount) * Math.min(1, dt * 2.2);
  const showNamaste = receptionGreetAmount > 0.5;
  r.greetRig.raisedGroup.visible = showNamaste;
  r.greetRig.restMeshes.forEach(m => { m.visible = !showNamaste; });
  r.standRise = RECEPTION_STAND_RISE * receptionGreetAmount;
  r.headGroup.rotation.x = 0.14 * receptionGreetAmount;
  if (r.greetRig.filler) {
    const rise = r.standRise;
    r.greetRig.filler.visible = rise > 0.005;
    r.greetRig.filler.scale.y = Math.max(rise, 0.0001);
    r.greetRig.filler.position.y = BODY.hipPivotY + rise / 2;
  }
}

// ---------- robotic arm click animation ----------
// One-shot: elbow swings up then back down, then the gripper pulsates
// (opens/closes twice) — driven from animate() so it stays in step with the
// rest of the scene rather than its own rAF loop.
let armAnimT = null; // null = idle, else seconds since the click
const ARM_SWING_DUR = 1.0, ARM_PULSE_DUR = 0.9;
const ARM_TOTAL_DUR = ARM_SWING_DUR + ARM_PULSE_DUR;

function playArmClickAnimation() {
  if (armAnimT !== null || !state.roboticArm) return; // ignore re-clicks mid-animation
  armAnimT = 0;
  playArmServoSound();
}

function updateArmAnimation(dt) {
  if (armAnimT === null) return;
  armAnimT += dt;
  const { elbow, fingerPivots } = state.roboticArm;
  if (armAnimT <= ARM_SWING_DUR) {
    const p = armAnimT / ARM_SWING_DUR;
    elbow.rotation.x = elbow.userData.restX - Math.sin(p * Math.PI) * 0.35;
  } else if (armAnimT <= ARM_TOTAL_DUR) {
    elbow.rotation.x = elbow.userData.restX;
    const p = (armAnimT - ARM_SWING_DUR) / ARM_PULSE_DUR;
    // Piyush (2026-09-27, several rounds on this same motion):
    // 1) "both claws move in the same direction instead of clamping
    //    together" — fixed by mirroring which finger gets +/- delta.
    // 2) "still moves like rubber, elastic" — tried damping the negative
    //    (past-rest) half of a symmetric sine to 5%.
    // 3) "both claws move down, instead of a double tonging clicking
    //    action" — root cause of THIS one: the delta was applied to all 3
    //    segments of each finger identically. Measured the actual rendered
    //    fingertip (not the pivot's own origin, which doesn't move under
    //    its own rotation): with all 3 joints moving together, Y and Z
    //    shift by comparable amounts, so the whole-arm Y bob reads as
    //    strongly as the pincer's Z closing — "the claw drops down" rather
    //    than "the claw clicks shut". Measured the alternative directly:
    //    moving ONLY the tip joint (fingerPivots[2]/[5]) shifts the
    //    fingertip's Z by ~6-7x more than its Y for the same delta, i.e.
    //    genuinely Z-dominant, pincer-like motion — the base and middle
    //    segments now stay locked at their rest curl and never move here.
    // Also replaced the raw sine with (1-cos(4*pi*p))/2: ranges 0..1 (never
    // negative), so the claw only ever CLOSES from rest and returns to it —
    // no opening-past-rest excursion left to damp at all, which is a
    // cleaner way to get the "solid, non-elastic" feel than damping one
    // half of a symmetric wave. Still two full 0->1->0 cycles over the
    // pulse window, i.e. still "clip twice".
    const closeAmount = (1 - Math.cos(p * Math.PI * 4)) / 2;
    const TIP_DELTA = 0.6;
    fingerPivots[2].rotation.x = fingerPivots[2].userData.restX + closeAmount * TIP_DELTA;
    fingerPivots[5].rotation.x = fingerPivots[5].userData.restX - closeAmount * TIP_DELTA;
  } else {
    elbow.rotation.x = elbow.userData.restX;
    fingerPivots.forEach(fp => { fp.rotation.x = fp.userData.restX; });
    armAnimT = null;
  }
}

// ---------- scripted camera transitions ----------
// Shared by every "camera leaves free-roam to look at X" interaction
// (person detail wall, receptionist card, plinth menu). Position lerps,
// orientation slerps via quaternions (built by aiming a scratch object,
// since PerspectiveCamera has no lookAt-to-quaternion helper of its own).

// A plain Object3D's lookAt() faces +Z toward the target, but Camera's
// faces -Z — using a real (unrendered) Camera here keeps this consistent
// with the actual camera's orientation convention.
const camScratch = new THREE.PerspectiveCamera();
const camFrom = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
const camTo = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
let camTransition = null; // { t, dur, onDone }

function aimQuaternion(pos, lookAt) {
  camScratch.position.copy(pos);
  camScratch.lookAt(lookAt);
  return camScratch.quaternion.clone();
}

function startCameraTransition(toPos, toLookAt, dur, onDone) {
  startCameraTransitionQuat(toPos, aimQuaternion(toPos, toLookAt), dur, onDone);
}

function startCameraTransitionQuat(toPos, toQuat, dur, onDone) {
  camFrom.pos.copy(camera.position);
  camFrom.quat.copy(camera.quaternion);
  camTo.pos.copy(toPos);
  camTo.quat.copy(toQuat);
  camTransition = { t: 0, dur, onDone };
}

function updateCameraTransition(dt) {
  if (!camTransition) return;
  camTransition.t += dt;
  const p = Math.min(camTransition.t / camTransition.dur, 1);
  const ease = p * p * (3 - 2 * p); // smoothstep
  camera.position.lerpVectors(camFrom.pos, camTo.pos, ease);
  camera.quaternion.slerpQuaternions(camFrom.quat, camTo.quat, ease);
  if (p >= 1) {
    const done = camTransition.onDone;
    camTransition = null;
    if (done) done();
  }
}

// ---------- scripted-view helper ----------
// Shared by every "camera leaves free-roam for a scripted shot + HTML
// overlay" interaction (person detail, receptionist card, plinth menu).
// Only one can own the camera at a time — state.viewMode is the guard.
let savedCamera = null;

function enterScriptedView(mode, camPos, camTarget, dur, onArrived) {
  if (state.viewMode !== 'free') return false;
  savedCamera = { pos: camera.position.clone(), quat: camera.quaternion.clone() };
  state.viewMode = mode;
  startCameraTransition(camPos, camTarget, dur, onArrived);
  return true;
}

function exitScriptedView(expectedMode, onLeaving) {
  if (state.viewMode !== expectedMode || !savedCamera) return;
  if (onLeaving) onLeaving();
  startCameraTransitionQuat(savedCamera.pos, savedCamera.quat, 0.9, () => { state.viewMode = 'free'; });
}

// ---------- sofa-person detail: in-world wall projection ----------
// Reception wall's blank span (Piyush's screenshot): x = HW-0.08, z from
// -HD (window-wall corner) to -2.4 (Right gate's inner edge). Centred well
// inside that span, away from both ends.
// Piyush, 2026-09-26: the detail should read as a projection ON that wall,
// not an HTML card floating over the canvas — replaces the earlier #person-
// panel DOM overlay with a real textured plane in the scene.
const PERSON_WALL_TARGET = new THREE.Vector3(HW - 0.08, 2.3, -6.4);
const PERSON_CAM_POS = new THREE.Vector3(2.6, 1.7, -6.4);
const PANEL_M = { w: 6.2, h: 3.3 };          // the field's size on the wall
// The portrait is sized by HEIGHT, not width (2027-01-01): it spans the panel's
// full content band with an even margin above and below, and its width falls out
// of its own aspect — never cropped. Sizing it by width was what left the dead
// space under it, since its height then tracked the copy instead of the panel.
const PANEL_PAD = 0.4, PHOTO_GAP = 0.45;
const PHOTO_MARGIN_M = 0.50;   // even top/bottom margin the portrait leaves
const PHOTO_MAX_W_M = 2.3;     // cap, so a wide source can't eat the copy column
const PHOTO_FALLBACK_AR = 0.8; // 4:5, matching the supplied portraits
// The title auto-fits its measure (2027-01-01, full names): they run from
// "Ayush" to "Vansh Singh Solanki", so one fixed size either overflows the long
// ones or wastes the column on the short ones. 0.393 is the old single size and
// stays the cap, so a short name looks exactly as it did.
const NAME_MAX_M = 0.393, NAME_MIN_M = 0.19;
const ROLE_M = 0.1085, BODY_M = 0.102, BODY_MIN_M = 0.088;
// Baseline-to-baseline gaps under the name, in metres. The name's own baseline
// comes off its measured cap height, so the rhythm holds at any title size.
const ROLE_GAP_M = 0.21, BODY_GAP_M = 0.25;
// Piyush's own portfolio link, under his bio only (2027-01-01). No underline
// — a top-right arrow glyph beside the label signals "external link" instead.
const PIYUSH_PORTFOLIO_URL = 'https://piyushkhanna.space';
const LINK_M = 0.105, LINK_GAP_M = 0.16;
// Texture-pixel rect of the link label+arrow in the currently-drawn panel,
// for the click handler's hit test below — null whenever the panel isn't
// showing Piyush (or hasn't been drawn yet).
let personLinkRect = null;

// Sized to the wall it lands on rather than to a round multiplier: the
// reception wall's blank span between the Right gate and the window corner is
// 8.1 x 5.1 m, and at 6.2 x 3.3 m the throw fills ~70% of the frame from the
// scripted viewpoint. The previous 4.76 x 2.94 used barely a third of it.
const PROJECTION_W = PANEL_M.w, PROJECTION_H = PANEL_M.h;

// Wrapped lines for a measure, without drawing any of them — the bio panel
// has to know its final line count before it can settle on a type size.
function wrapLines(ctx, text, maxWidth) {
  const out = [];
  let line = '';
  text.split(' ').forEach(word => {
    const test = line + word + ' ';
    if (ctx.measureText(test).width > maxWidth && line) { out.push(line.trim()); line = word + ' '; }
    else line = test;
  });
  out.push(line.trim());
  return out;
}

// Returns the y of the last line drawn, so a caller stacking multiple
// wrapped blocks (e.g. several bio paragraphs) knows where the next one
// should start.
function wrapTextLeft(ctx, text, x, y, maxWidth, lineHeight) {
  const words = text.split(' ');
  let line = '', ly = y;
  words.forEach(word => {
    const test = line + word + ' ';
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line.trim(), x, ly); line = word + ' '; ly += lineHeight;
    } else line = test;
  });
  ctx.fillText(line.trim(), x, ly);
  return ly;
}

// THE THROW (Piyush, 2026-12-27). Piyush removed the black backing card in
// September so the content would read as projected rather than as a UI card
// stuck to the wall. Light-on-cream was the wrong way to honour that: the body
// fill measured 1.07:1 against the wall and only survived behind a black
// outline, which is what made it mush. Inverted here — the panel paints the
// LIT FIELD itself, warm white fading to nothing at its edges, and the type is
// dark within it. That is how a projector actually behaves (dark is where it
// withholds light), it keeps the no-card rule, and it buys 13.7:1 with no
// outline anywhere.
//
// Capitalisation is one rule with no exceptions: sentence case. The tracked
// all-caps kicker is gone — it was the only thing on the panel following a
// different convention, and it set a 1.25:1 gold on cream besides.
//
// Media container: a real cover-cropped photo for anyone in PERSON_PHOTOS,
// otherwise the neutral dashed frame + initials disc placeholder — no
// fabricated likeness is ever shown for anyone not actually supplied.

// Thin open corner-arrow (top + right edges of a box, plus the diagonal
// into that corner) — the standard "external link" glyph, drawn as actual
// strokes rather than the Unicode ↗ character, which renders bulky/font-
// dependent on canvas and doesn't match the reference (a light stroke, not
// a solid glyph). (x, y) is the icon's own top-left; size is its box side.
function drawArrowUpRight(ctx, x, y, size, color, strokeWidth) {
  const s = size / 24;
  const px = v => x + v * s, py = v => y + v * s;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(px(7), py(7)); ctx.lineTo(px(17), py(7)); ctx.lineTo(px(17), py(17));
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(px(7), py(17)); ctx.lineTo(px(17), py(7));
  ctx.stroke();
  ctx.restore();
}

// `name` stays the short key (photo lookup, link test); `fullName` is what the
// panel prints.
function drawPersonProjection(ctx, w, h, { name, fullName, role, bio }) {
  ctx.clearRect(0, 0, w, h);
  const PX = w / PANEL_M.w;                   // one metre, in canvas pixels
  const m = v => v * PX;

  // The field of light: a crisp rectangle, edges hard. Two earlier attempts
  // are worth recording so neither gets retried — an elliptical falloff cut
  // visible arcs across all four corners, and blur-feathering the edges read
  // as shadowy rather than as a lit panel. The edge is drawn instead by the
  // travelling gold border (buildPanelBorder), not by a soft gradient.
  const inset = m(0.06), radius = m(0.05);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(inset, inset, w - inset * 2, h - inset * 2, radius);
  ctx.clip();
  ctx.fillStyle = '#fbf6ec';
  ctx.fillRect(0, 0, w, h);
  // Hot spot, so the throw is brightest where the lamp points rather than a
  // flat wash. Clipped to the rect, so it cannot soften the edge.
  const hot = ctx.createRadialGradient(w / 2, h * 0.45, 0, w / 2, h * 0.45, w * 0.55);
  hot.addColorStop(0, 'rgba(255,252,245,0.85)');
  hot.addColorStop(1, 'rgba(255,252,245,0)');
  ctx.fillStyle = hot;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  // ---- portrait is measured before the copy, because the copy column's width
  // is whatever the photo leaves behind ----
  const photoMeta = PERSON_PHOTOS[name];
  const img = personPhotoImages[name];
  const hasPhoto = photoMeta && img && img.complete && img.naturalWidth > 0;
  const ar = hasPhoto ? img.naturalWidth / img.naturalHeight : PHOTO_FALLBACK_AR;
  let pH = h - m(2 * PHOTO_MARGIN_M);
  let pW = pH * ar;
  if (pW > m(PHOTO_MAX_W_M)) { pW = m(PHOTO_MAX_W_M); pH = pW / ar; }
  pW = Math.round(pW); pH = Math.round(pW / ar);
  const pX = m(PANEL_PAD), pTop = Math.round((h - pH) / 2), pR = m(0.10);

  const contentX = pX + pW + m(PHOTO_GAP);
  const contentMaxW = w - m(PANEL_PAD) - contentX;

  // ---- title size, solved to the measure. Tracking scales with it, so it is
  // applied before measuring or the fitted size comes out short ----
  const display = fullName || name;
  const minName = Math.round(m(NAME_MIN_M));
  const setName = s => {
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${s * 0.012}px`;
    ctx.font = `700 ${s}px ${TYPE.serif}`;
    return ctx.measureText(display);
  };
  let nameSize = Math.round(m(NAME_MAX_M));
  let nm = setName(nameSize);
  if (nm.width > contentMaxW) {
    nameSize = Math.max(minName, Math.floor(nameSize * contentMaxW / nm.width));
    nm = setName(nameSize);
    while (nm.width > contentMaxW && nameSize > minName) nm = setName(--nameSize);
  }
  const nameAsc = nm.actualBoundingBoxAscent || nameSize * 0.72;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  // Body size is solved, not fixed: the bios differ by ~2x in length, so one
  // hardcoded size either overflows on the longest or strands the panel on the
  // shortest. Solved before anything is positioned, because the copy column's
  // own height is what centres the composition and sizes the portrait.
  const hasLink = name === 'Piyush';
  const linkSize = Math.round(m(LINK_M));
  const linkGap = Math.round(m(LINK_GAP_M));
  const linkRowH = hasLink ? linkGap + linkSize : 0;

  const paragraphs = Array.isArray(bio) ? bio : [bio];
  const budget = h - m(2 * 0.22) - (nameAsc + m(ROLE_GAP_M + BODY_GAP_M)) - linkRowH;
  let size = Math.round(m(BODY_M)), lead = 0, blocks = [], bioH = 0;
  for (;;) {
    lead = Math.round(size * 1.6);
    ctx.font = `400 ${size}px ${TYPE.bodySerif}`;
    blocks = paragraphs.map(p => wrapLines(ctx, p, contentMaxW));
    const nLines = blocks.reduce((n, ls) => n + ls.length, 0);
    bioH = (nLines - 1) * lead + (blocks.length - 1) * Math.round(size * 0.7);
    if (bioH <= budget || size <= Math.round(m(BODY_MIN_M))) break;
    size -= 1;
  }
  const paraGap = Math.round(size * 0.7);
  // Centre the copy on its INK, not on an em box: `top` IS the name's cap line,
  // so neither a tall em box nor a shorter title leaves dead space above the
  // block and drops the whole column low against the portrait.
  const copyInkH = nameAsc + m(ROLE_GAP_M + BODY_GAP_M) + bioH
    + Math.round(size * 0.24) + linkRowH;
  const top = Math.round((h - copyInkH) / 2);
  const nameBaseline = top + nameAsc;
  const roleBaseline = nameBaseline + m(ROLE_GAP_M);
  const bodyBaseline = roleBaseline + m(BODY_GAP_M);

  // ---- portrait: drawn at its own aspect in a box that already matches it,
  // so cover-fit takes the whole frame and crops nothing. Its own vertical
  // centring is independent of the copy's, which is what keeps the two columns
  // reading as one centred composition however long a bio runs ----
  if (hasPhoto) {
    ctx.save();
    ctx.beginPath(); ctx.roundRect(pX, pTop, pW, pH, pR); ctx.clip();
    drawImageCover(ctx, img, pX, pTop, pW, pH, 0.5, photoMeta.focusY);
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = 'rgba(120,96,48,0.45)'; ctx.lineWidth = Math.max(2, m(0.008));
    ctx.beginPath(); ctx.roundRect(pX, pTop, pW, pH, pR); ctx.stroke();
    ctx.restore();
  } else {
    ctx.save();
    ctx.strokeStyle = 'rgba(120,96,48,0.35)';
    ctx.setLineDash([m(0.03), m(0.025)]);
    ctx.lineWidth = Math.max(2, m(0.008));
    ctx.beginPath(); ctx.roundRect(pX, pTop, pW, pH, pR); ctx.stroke();
    ctx.restore();
    const r = pW * 0.3, cxp = pX + pW / 2, cyp = pTop + pH / 2;
    const g = ctx.createLinearGradient(cxp - r, cyp - r, cxp + r, cyp + r);
    g.addColorStop(0, '#e8c987'); g.addColorStop(1, '#b8863f');
    ctx.beginPath(); ctx.arc(cxp, cyp, r, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
    ctx.fillStyle = '#2a2012';
    ctx.font = `700 ${Math.round(r)}px ${TYPE.serif}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(display.charAt(0), cxp, cyp + r * 0.04);
  }

  // ---- copy: name, role, body. No outline, no shadow, no rule. ----
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = TYPE.ink;
  setName(nameSize);
  ctx.fillText(display, contentX, nameBaseline);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  ctx.fillStyle = TYPE.inkDim;
  ctx.font = `600 ${Math.round(m(ROLE_M))}px ${TYPE.bodySerif}`;
  ctx.fillText(role, contentX, roleBaseline);

  ctx.fillStyle = TYPE.ink;
  ctx.font = `400 ${size}px ${TYPE.bodySerif}`;
  let y = bodyBaseline;
  blocks.forEach((lines, i) => {
    if (i > 0) y += paraGap;
    lines.forEach(line => { ctx.fillText(line, contentX, y); y += lead; });
  });

  // ---- portfolio link (Piyush only): label + top-right arrow, no
  // underline — the arrow itself is what signals "this opens elsewhere" ----
  personLinkRect = null;
  if (hasLink) {
    const lastBaseline = y - lead; // last bio line drawn, before the loop's trailing lead
    const linkBaseline = lastBaseline + linkGap + linkSize;
    const label = 'piyushkhanna.space';
    ctx.font = `600 ${linkSize}px ${TYPE.bodySerif}`;
    const labelW = ctx.measureText(label).width;
    const arrowSize = Math.round(linkSize * 0.8);
    const arrowGap = Math.round(linkSize * 0.28);

    ctx.fillStyle = TYPE.ink;
    ctx.fillText(label, contentX, linkBaseline);
    // Vertically centred on the label's x-height band, not its full em box.
    const arrowX = contentX + labelW + arrowGap;
    const arrowY = linkBaseline - linkSize * 0.78;
    drawArrowUpRight(ctx, arrowX, arrowY, arrowSize, TYPE.ink, Math.max(1.5, linkSize * 0.09));

    personLinkRect = {
      x: contentX, y: linkBaseline - linkSize,
      w: labelW + arrowGap + arrowSize, h: linkSize * 1.3,
    };
  }
}

// `uv` comes straight off the raycaster hit against the projection panel's
// PlaneGeometry — same convention as handleReceptionCardTap, against the
// panel's own texture pixel dimensions (2048x1090) rather than its metre size.
function handlePersonLinkTap(uv) {
  if (!personLinkRect) return;
  const px = uv.x * 2048, py = (1 - uv.y) * 1090;
  const r = personLinkRect;
  if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) {
    openExternalLink(PIYUSH_PORTFOLIO_URL);
  }
}

function buildPersonProjection() {
  // 2048 x 1090 holds the panel's own 1.879 aspect and keeps ~330 px per
  // metre, the density the body text needs at the 4.1 m the view parks at.
  const tex = makeTexture(2048, 1090, () => {}); // blank; mesh starts hidden
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide });
  mat.toneMapped = false; // this is a flat UI/photo overlay, not a lit scene surface — keep its colors true
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(PROJECTION_W, PROJECTION_H), mat);
  mesh.rotation.y = -Math.PI / 2; // faces -X, into the room, off the +X reception wall
  mesh.position.set(PERSON_WALL_TARGET.x - 0.02, PERSON_WALL_TARGET.y, PERSON_WALL_TARGET.z);
  mesh.visible = false;
  scene.add(mesh);

  return { mesh, tex };
}
state.personProjection = buildPersonProjection();

// Piyush (2026-10-12): tried a real 3D spin/flip card here (front =
// portfolio, back = "present in room" photo) for the 3 people with both
// shots — went through several rounds (flat-plane version read as a fake
// 2D transform; a boxed version with real depth/specular fixed that; its
// rotation then read as asymmetric because the scripted camera isn't
// perpendicular to the photo's off-centre position in the panel; fixing
// THAT meant moving the camera, which changed the text/photo margins for
// every person, not just the 3 with two photos). Reverted all of it —
// not worth that blast radius. Back to the plain static cover-cropped
// photo (drawn straight onto the panel canvas in drawPersonProjection)
// for everyone in PERSON_PHOTOS, portfolio or room shot alike. The
// "present in room" photos for Piyush/Jain/Govind and the front-facing
// spin/flip code are no longer used but kept on disk in case this gets
// revisited.

// ---------- the panel's travelling gold border (Piyush, 2026-12-27) ----------
// Two light nodes sit opposite each other on the perimeter and run round it,
// each dragging a trail that paints the border in behind it. Built as a real
// ribbon of geometry with an arc-length attribute rather than a canvas redrawn
// every frame: the panel texture is 2048x1090, and re-uploading that 60 times
// a second to move two dots would cost far more than the whole effect is
// worth. Here the per-frame cost is one uniform.
//
// Seconds for one lap. The time uniform is fed `elapsed % BORDER_LAP_SECONDS`
// rather than raw elapsed, which matters for a cycle meant to run forever: a
// GLSL float is 32-bit, so by the time a session has been open a few hours the
// representable step inside fract(uTime * speed) is coarse enough to make the
// nodes visibly stutter. Wrapping keeps the uniform inside one lap, so the
// motion is bit-for-bit as smooth on hour six as on second one.
const BORDER_LAP_SECONDS = 5.9;

function roundedRectPath(hw, hh, r, steps) {
  const pts = [];
  const corner = (cx, cy, a0) => {
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (Math.PI / 2) * (i / steps);
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  };
  // Traced counter-clockwise from the bottom-right corner, then reversed, so
  // arc length increases CLOCKWISE. The mesh is rotated -90° about Y and read
  // from in front, which maps local +x to screen right and +y to screen up
  // with no mirroring — so clockwise here is clockwise on screen (Piyush,
  // 2026-12-27: the nodes were running counter-clockwise).
  corner(hw - r, -hh + r, -Math.PI / 2);
  corner(hw - r, hh - r, 0);
  corner(-hw + r, hh - r, Math.PI / 2);
  corner(-hw + r, -hh + r, Math.PI);
  pts.reverse();
  return pts;
}

function buildPanelBorder() {
  const hw = PROJECTION_W / 2 - 0.06, hh = PROJECTION_H / 2 - 0.06;
  const halfW = 0.0144; // ribbon half-thickness (40% thinner than the first pass)
  const pts = roundedRectPath(hw, hh, 0.07, 6);
  const n = pts.length;

  // Arc length along the loop, normalised, so the shader can place the heads
  // by distance travelled rather than by vertex index — otherwise the nodes
  // would visibly speed up around the corners, where points bunch together.
  const seg = [], acc = [0];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    seg.push(d); acc.push(acc[i] + d);
  }
  const total = acc[n];

  // The ribbon carries a DUPLICATED seam vertex at the end: position identical
  // to point 0, but with s = 1 rather than s = 0. Closing the loop by indexing
  // the last quad back to vertex 0 instead is the bug this replaces — that
  // quad spans the whole bottom edge, and interpolating its s from 0.677 down
  // to 0 replayed the left and top edges' arc-length range backwards along the
  // bottom. Both nodes then appeared to run the bottom edge and die at the
  // bottom-right corner. The value 1.0 simply did not exist in the mesh.
  const m = n + 1;
  const pos = new Float32Array(m * 2 * 3);
  const aS = new Float32Array(m * 2);
  for (let i = 0; i < m; i++) {
    const k = i % n; // the seam vertex reuses point 0's position
    const p = pts[k], prev = pts[(k - 1 + n) % n], next = pts[(k + 1) % n];
    let tx = next[0] - prev[0], ty = next[1] - prev[1];
    const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
    const nx = ty, ny = -tx; // 2D normal
    pos[i * 6 + 0] = p[0] + nx * halfW; pos[i * 6 + 1] = p[1] + ny * halfW;
    pos[i * 6 + 3] = p[0] - nx * halfW; pos[i * 6 + 4] = p[1] - ny * halfW;
    aS[i * 2] = aS[i * 2 + 1] = i === n ? 1 : acc[i] / total;
  }
  // Where the two nodes start, anchored to real corners rather than to a bare
  // phase offset: the first sets off from the top-left, the second from the
  // bottom-right (Piyush, 2026-12-27). On a rectangle those two corners are
  // exactly antipodal by arc length — TL→BR clockwise is W+H and BR→TL is also
  // W+H — so the pair stays half a lap apart forever and can never overrun
  // each other, whatever the aspect ratio.
  const sAt = (tx, ty) => {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(pts[i][0] - tx, pts[i][1] - ty);
      if (d < bestD) { bestD = d; best = i; }
    }
    return acc[best] / total;
  };
  const phaseA = sAt(-hw, hh);   // top-left
  const phaseB = sAt(hw, -hh);   // bottom-right

  const idx = [];
  for (let i = 0; i < n; i++) {        // no modulo: the seam vertex closes it
    const a = i * 2, b = (i + 1) * 2;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aS', new THREE.BufferAttribute(aS, 1));
  geo.setIndex(idx);

  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 }, uOpacity: { value: 0 },
      uGold: { value: new THREE.Color('#e8c987') },
      uPhaseA: { value: phaseA }, uPhaseB: { value: phaseB },
      uSpeed: { value: 1 / BORDER_LAP_SECONDS },
    },
    vertexShader: `
      attribute float aS;
      varying float vS;
      void main() {
        vS = aS;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float uTime, uOpacity, uPhaseA, uPhaseB, uSpeed;
      uniform vec3 uGold;
      varying float vS;
      // d is distance BEHIND a head, measured along the loop, so the trail
      // always trails. Unrolled rather than looped because GLSL ES 1.0 will
      // not let a loop variable index a vector.
      float trail(float head) { return fract(head - vS); }
      void main() {
        float dA = trail(fract(uTime * uSpeed + uPhaseA));
        float dB = trail(fract(uTime * uSpeed + uPhaseB));
        // Short, hard falloff: the trail spans ~0.15 of the loop, so with the
        // heads half a lap apart there is a clear unlit gap between them and
        // the two never read as merging into one another.
        float g = max(exp(-dA * 15.0), exp(-dB * 15.0));
        float core = max(smoothstep(0.012, 0.0, dA), smoothstep(0.012, 0.0, dB));
        // The node burns near-white, the trail behind it is gold, and a dim
        // base keeps the border present where no trail currently is.
        vec3 c = mix(uGold * (0.85 + 0.45 * g), vec3(1.0, 0.97, 0.88), core);
        float a = clamp(0.16 + 0.84 * g + core, 0.0, 1.0) * uOpacity;
        gl_FragColor = vec4(c, a);
      }`,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.y = -Math.PI / 2;
  mesh.position.set(PERSON_WALL_TARGET.x - 0.03, PERSON_WALL_TARGET.y, PERSON_WALL_TARGET.z);
  mesh.visible = false;
  scene.add(mesh);
  return mesh;
}
state.personBorder = buildPanelBorder();

// Canvas bakes whichever face is resolved at draw time, so a panel opened
// before the serifs have finished decoding would keep fallback metrics until
// something else redrew it. Kick the faces off at load and repaint once.
const panelFontsReady = document.fonts
  ? Promise.all(['700 130px Georgia', '400 34px "Source Serif 4"', '600 36px "Source Serif 4"']
      .map(f => document.fonts.load(f))).catch(() => {})
  : Promise.resolve();

function showPersonProjection(name) {
  const info = SOFA_PERSON_INFO[name] || { role: 'Team Member', bio: ['Bio coming soon.'] };
  const { mesh, tex } = state.personProjection;
  state.personProjection.currentName = name;
  const paint = () => {
    drawPersonProjection(tex.image.getContext('2d'), tex.image.width, tex.image.height,
      { name, fullName: info.fullName, role: info.role, bio: info.bio });
    tex.needsUpdate = true;
  };
  paint();
  panelFontsReady.then(() => {
    if (state.personProjection.currentName === name && mesh.visible) paint();
  });
  mesh.visible = true;
  // Piyush (2026-12-27): the bio is thrown by HoloLocs 1 and 4, so it gets
  // the same laser charge the gem projection fires — without it the beams
  // come up silently and the throw doesn't read as a HoloLoc doing it.
  playRepulsor();
  document.getElementById('wall-back-btn').classList.add('visible');
}

function enterPersonDetail(name) {
  if (state.viewMode === 'personDetail') {
    // Already looking at the wall for someone else — just swap content,
    // no need to re-run the camera move.
    showPersonProjection(name);
    return;
  }
  enterScriptedView('personDetail', PERSON_CAM_POS, PERSON_WALL_TARGET, 0.9, () => showPersonProjection(name));
}

function exitPersonDetail() {
  exitScriptedView('personDetail', () => {
    state.personProjection.mesh.visible = false;
    document.getElementById('wall-back-btn').classList.remove('visible');
  });
}

// Shared "back" affordance for every in-world scripted view (person-detail
// projection, plinth touchscreen) — dispatches on whichever one is active.
document.getElementById('wall-back-btn').addEventListener('click', () => {
  if (state.viewMode === 'personDetail') exitPersonDetail();
  else if (state.viewMode === 'plinthMenu') exitPlinthMenu();
  else if (state.viewMode === 'manual') exitManual();
});

// ---------- receptionist handoff card ----------
// Real contact details supplied by Piyush, Phase 6 (2026-10-10). Call/
// email/WhatsApp/Instagram/LinkedIn/Maps are confirmed real values. X/
// Twitter was never supplied and the line was dropped per Piyush
// (2026-10-10) rather than shipped as a placeholder.
// Each entry carries an `href` so the card's own tiles/lines can be
// tapped to actually open the respective app (tel:/mailto:/wa.me/https),
// per Piyush (2026-10-10) — see handleReceptionCardTap below.
// Piyush, 2026-09-26 (round 3): the earlier HTML overlay this cross-faded
// into was "a hovering card, clearly different in texture" from the 3D
// one the receptionist actually handed over — two distinct objects doing
// the same job. Removed the HTML card entirely: the contact details are
// now drawn straight onto the SAME 3D card's own texture, the same way
// the plinth's touchscreen works — one continuous object throughout, with
// its own Call/Email/WhatsApp/"Hand card back" regions read back via the
// raycast hit's UV.
const RECEPTION_CARD_W = 840, RECEPTION_CARD_H = 512;
const RECEPTION_CARD_INFO = {
  call: { value: '+91 87551 22371', href: 'tel:+918755122371' },
  email: { value: 'emperiainnovations@gmail.com', href: 'mailto:emperiainnovations@gmail.com' },
  whatsapp: { value: '+91 87551 22371', href: 'https://wa.me/918755122371' },
  // Split into name/value (was one 'Instagram · @handle' string) so the Gold
  // Rule layout can set the name left and the value right on one baseline.
  socials: [
    { name: 'Instagram', value: '@highonelixir', href: 'https://www.instagram.com/highonelixir/' },
    { name: 'LinkedIn', value: '/in/piyush-khanna-qmb', href: 'https://in.linkedin.com/in/piyush-khanna-qmb' },
    { name: 'Visit', value: 'Google Maps', href: 'https://maps.app.goo.gl/bqSvVt5RYpT1v5JS8' },
  ],
};

// The bird is a PNG, so it may not have decoded when the card texture is first
// drawn — the card redraws itself once it has. Separate Image rather than
// reaching into birdLogoTex.image, which is three's to own.
const birdCardImg = new Image();
birdCardImg.src = './emperia-bird.png';

// "Gold Rule" layout, chosen by Piyush 2026-12-31 from the five directions in
// artifact 2c9bfea6. Replaces a 270px identity column carrying a large gold
// "R" disc, three cramped tiles and a full-width gold slab at the bottom, all
// competing to lead the eye. Here one full-height hairline is the spine, the
// disc becomes the real bird mark, the tiles get honest tap height, and
// hand-back drops to a quiet outlined pill.
function receptionCardLayout(w, h) {
  const margin = 46, spineX = 312, idCx = 172;
  const rightX = 360, rightW = w - rightX - margin;
  const tileY = 98, tileH = 84, tileGap = 12;
  const tileW = (rightW - tileGap * 2) / 3;
  const actions = ['call', 'email', 'whatsapp'].map((id, i) => ({
    id, label: id === 'call' ? 'Call' : id === 'email' ? 'Email' : 'WhatsApp',
    value: RECEPTION_CARD_INFO[id].value, href: RECEPTION_CARD_INFO[id].href,
    x: rightX + i * (tileW + tileGap), y: tileY, w: tileW, h: tileH,
  }));
  const socialY = 252, socialRowH = 44;
  const socials = RECEPTION_CARD_INFO.socials.map((s, i) => ({
    name: s.name, value: s.value, href: s.href,
    x: rightX, y: socialY + i * socialRowH + 2, w: rightW, h: 40,
    baseY: socialY + i * socialRowH + 26,
    ruleY: socialY + i * socialRowH + 37,
  }));
  const handbackW = 200, handbackH = 50;
  const handback = { x: rightX + rightW - handbackW, y: h - margin - handbackH, w: handbackW, h: handbackH };
  return { margin, spineX, idCx, rightX, rightW, actions, socials, handback };
}

function drawReceptionCard(ctx, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#100f0c';
  ctx.beginPath(); ctx.roundRect(0, 0, w, h, 20); ctx.fill();
  const sheen = ctx.createLinearGradient(0, 0, w, h);
  sheen.addColorStop(0, 'rgba(232,201,135,0.05)');
  sheen.addColorStop(0.55, 'rgba(232,201,135,0)');
  ctx.fillStyle = sheen;
  ctx.beginPath(); ctx.roundRect(0, 0, w, h, 20); ctx.fill();
  ctx.strokeStyle = 'rgba(216,180,103,0.6)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.roundRect(5, 5, w - 10, h - 10, 20); ctx.stroke();

  const L = receptionCardLayout(w, h);

  ctx.strokeStyle = 'rgba(216,180,103,0.38)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(L.spineX, 56); ctx.lineTo(L.spineX, h - 56); ctx.stroke();

  if (birdCardImg.complete && birdCardImg.naturalWidth) {
    const bw = 104, bh = bw * (birdCardImg.naturalHeight / birdCardImg.naturalWidth);
    ctx.drawImage(birdCardImg, L.idCx - bw / 2, 152 - bh / 2, bw, bh);
  }
  const kw = kickerWidth(ctx, 'Emperia', 11, 0.26, TYPE.serif);
  drawKicker(ctx, 'Emperia', L.idCx - kw / 2, 246, 11, TYPE.goldDim, 0.26, { face: TYPE.serif });
  ctx.textAlign = 'center';
  ctx.fillStyle = TYPE.text; ctx.font = `700 38px ${TYPE.serif}`;
  ctx.fillText('Reception', L.idCx, 292);
  ctx.fillStyle = TYPE.textDim; ctx.font = `15px ${TYPE.bodySerif}`;
  ctx.fillText('Front Desk', L.idCx, 320);
  ctx.strokeStyle = 'rgba(216,180,103,0.3)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(L.idCx - 60, 348); ctx.lineTo(L.idCx + 60, 348); ctx.stroke();
  ctx.fillStyle = '#7d7059'; ctx.font = `13px ${TYPE.bodySerif}`;
  ctx.fillText('Tap any detail to open it', L.idCx, 374);

  ctx.textAlign = 'left';
  drawKicker(ctx, 'Direct', L.rightX, 80, 10, TYPE.goldDim, 0.24, { face: TYPE.serif });
  L.actions.forEach(a => {
    ctx.fillStyle = 'rgba(232,201,135,0.07)';
    ctx.strokeStyle = 'rgba(216,180,103,0.45)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.roundRect(a.x, a.y, a.w, a.h, 9); ctx.fill(); ctx.stroke();
    ctx.fillStyle = TYPE.text; ctx.font = `700 18px ${TYPE.serif}`; ctx.textAlign = 'center';
    ctx.fillText(a.label, a.x + a.w / 2, a.y + 32);
    ctx.fillStyle = TYPE.textDim;
    drawValueLines(ctx, a.value, a.x + a.w / 2, a.y + 60, a.w - 20, 13, TYPE.bodySerif, 15);
  });

  drawKicker(ctx, 'Elsewhere', L.rightX, 232, 10, TYPE.goldDim, 0.24, { face: TYPE.serif });
  L.socials.forEach(s => {
    ctx.fillStyle = TYPE.textDim; ctx.font = `15px ${TYPE.bodySerif}`; ctx.textAlign = 'left';
    ctx.fillText(s.name, s.x, s.baseY);
    ctx.fillStyle = TYPE.gold;
    fillTextFit(ctx, s.value, s.x + s.w, s.baseY, s.w - 130, 15, TYPE.bodySerif, 'right');
    ctx.strokeStyle = 'rgba(216,180,103,0.16)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(s.x, s.ruleY); ctx.lineTo(s.x + s.w, s.ruleY); ctx.stroke();
  });

  const b = L.handback;
  ctx.strokeStyle = 'rgba(216,180,103,0.7)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.roundRect(b.x, b.y, b.w, b.h, 25); ctx.stroke();
  ctx.fillStyle = TYPE.gold; ctx.font = `700 16px ${TYPE.serif}`; ctx.textAlign = 'center';
  ctx.fillText('Hand card back', b.x + b.w / 2, b.y + b.h / 2 + 6);
}

// Draws single-line, centre-aligned text that shrinks to fit maxWidth —
// for values (email addresses, numbers) that can't word-wrap onto a second
// line the way the action tiles above are tall enough for a label to.
function fillTextFit(ctx, text, cx, y, maxWidth, baseSize, family, align = 'center') {
  const savedAlign = ctx.textAlign;
  ctx.textAlign = align;
  let size = baseSize;
  ctx.font = `${size}px ${family}`;
  while (size > 8 && ctx.measureText(text).width > maxWidth) {
    size -= 1;
    ctx.font = `${size}px ${family}`;
  }
  ctx.fillText(text, cx, y);
  ctx.textAlign = savedAlign;
}

// A value too long for its tile breaks at the @ instead of shrinking into
// illegibility — the email was landing around 8px under fillTextFit alone.
// Both halves then shrink together so the pair stays one size.
function drawValueLines(ctx, text, cx, y, maxWidth, baseSize, family, lineHeight) {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.font = `${baseSize}px ${family}`;
  if (ctx.measureText(text).width <= maxWidth) {
    ctx.fillText(text, cx, y); ctx.restore(); return;
  }
  const at = text.indexOf('@');
  if (at <= 0) { ctx.restore(); fillTextFit(ctx, text, cx, y, maxWidth, baseSize, family); return; }
  const a = text.slice(0, at), b = text.slice(at);
  let size = baseSize;
  while (size > 9 && Math.max(ctx.measureText(a).width, ctx.measureText(b).width) > maxWidth) {
    size -= 0.5;
    ctx.font = `${size}px ${family}`;
  }
  ctx.fillText(a, cx, y - lineHeight * 0.5);
  ctx.fillText(b, cx, y + lineHeight * 0.5);
  ctx.restore();
}

// Piyush (2026-09-26): "it appears blurry as if just the image is
// enlarged" — exactly right: this card ends up ~0.45m from the camera at
// up to 1.7x scale, filling most of the frame, while its canvas texture
// was only ever drawn at 840x512 source pixels — a real, large upscale.
// The plinth touchscreen never got this complaint because it sits much
// farther from camera and never fills nearly as much of the frame.
//
// Piyush (2026-09-26, round 3): still blurry even after two fixed
// supersample bumps (2.5x, then 4x). Root cause: a FIXED multiplier can
// only ever be tuned against whatever viewport happened to be open while
// testing it — it has no way to know it also needs to cover a bigger
// window or a denser display. The card can fill up to ~85% of the frame
// height at full handoff scale, so what actually matters is how many
// PHYSICAL pixels the current renderer is putting there, which varies
// with window size and devicePixelRatio. Recomputed directly against
// renderer.domElement.height (the real drawing-buffer height) each time
// the card opens, instead of one fixed guess baked in at load time.
const RECEPTION_CARD_MAX_TEX = 4096; // stay under the common GPU max-texture-size floor
let receptionCardSupersample = 2; // cheap placeholder; resized for real before first use

function redrawReceptionCardCanvas(canvas, supersample) {
  canvas.width = Math.round(RECEPTION_CARD_W * supersample);
  canvas.height = Math.round(RECEPTION_CARD_H * supersample);
  const ctx = canvas.getContext('2d');
  ctx.scale(supersample, supersample); // canvas.width/height writes above already reset the transform
  drawReceptionCard(ctx, RECEPTION_CARD_W, RECEPTION_CARD_H);
}

// Called on every enterReceptionCard() — cheap to skip via the threshold
// below when nothing's changed (the common case), so this doesn't cost
// anything on repeat opens at the same window size.
function resizeReceptionCardIfNeeded() {
  const neededH = renderer.domElement.height * 1.15;
  // The card's aspect ratio is wider than tall (840x512), so WIDTH is the
  // dimension that hits the GPU texture-size ceiling first — capping only
  // neededH and deriving width from it (an earlier version of this
  // function) let a wide-enough window push the width straight past
  // RECEPTION_CARD_MAX_TEX uncapped (6113px wide on a simulated 4K test).
  // Clamp on whichever axis is tighter.
  const maxSupersampleForCap = RECEPTION_CARD_MAX_TEX / RECEPTION_CARD_W;
  const supersample = Math.min(Math.max(2, neededH / RECEPTION_CARD_H), maxSupersampleForCap);
  if (Math.abs(supersample - receptionCardSupersample) < 0.25) return;
  receptionCardSupersample = supersample;
  const tex = state.handoffCard.mesh.material.map;
  redrawReceptionCardCanvas(tex.image, supersample);
  tex.needsUpdate = true;
}

function buildHandoffCard() {
  const tex = makeTexture(
    RECEPTION_CARD_W * receptionCardSupersample,
    RECEPTION_CARD_H * receptionCardSupersample,
    (ctx) => { ctx.scale(receptionCardSupersample, receptionCardSupersample); drawReceptionCard(ctx, RECEPTION_CARD_W, RECEPTION_CARD_H); },
  );
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.44, 0.44 * (RECEPTION_CARD_H / RECEPTION_CARD_W)),
    new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, transparent: true }),
  );
  mesh.visible = false;
  scene.add(mesh);
  return { mesh };
}
state.handoffCard = buildHandoffCard();
// If the bird had not decoded by the time the texture above was drawn, redraw
// it once so the mark is not silently missing on a cold load.
if (!birdCardImg.complete) {
  birdCardImg.addEventListener('load', () => {
    const tex = state.handoffCard.mesh.material.map;
    redrawReceptionCardCanvas(tex.image, receptionCardSupersample);
    tex.needsUpdate = true;
  }, { once: true });
}

const HANDOFF_DUR = 1.1;
let handoffT = null, handoffDir = 1; // dir: 1 = hand -> camera, -1 = camera -> hand (hand-back)
const handoffFrom = new THREE.Vector3(), handoffTo = new THREE.Vector3();

function startHandoff(dir, from, to) {
  handoffDir = dir;
  handoffFrom.copy(from); handoffTo.copy(to);
  const card = state.handoffCard.mesh;
  card.position.copy(from);
  card.scale.setScalar(dir === 1 ? 1 : 1.7);
  card.visible = true;
  handoffT = 0;
}

// `camPos`/`camTarget` are the camera's SCRIPTED destination (known in
// advance, not read live) so the card's target point is fixed even while
// the camera itself is still mid-flight toward it.
function playReceptionHandoff(camPos, camTarget) {
  const rh = state.receptionist.rightHand; // world-space [x, y, z] from buildSeatedPerson
  const forward = new THREE.Vector3().subVectors(camTarget, camPos).normalize();
  const to = camPos.clone().addScaledVector(forward, 0.45);
  startHandoff(1, new THREE.Vector3(rh[0], rh[1], rh[2]), to);
}

function playReceptionReturn() {
  const rh = state.receptionist.rightHand;
  startHandoff(-1, state.handoffCard.mesh.position, new THREE.Vector3(rh[0], rh[1], rh[2]));
}

function updateReceptionHandoff(dt) {
  if (handoffT === null) return;
  handoffT += dt;
  const p = Math.min(handoffT / HANDOFF_DUR, 1);
  const ease = p * p * (3 - 2 * p);
  const card = state.handoffCard.mesh;
  card.position.lerpVectors(handoffFrom, handoffTo, ease);
  card.lookAt(camera.position);
  const growth = handoffDir === 1 ? ease : (1 - ease); // grows on the way out, shrinks on the way back
  card.scale.setScalar(1 + growth * 0.7);
  if (p >= 1) {
    handoffT = null;
    if (handoffDir === -1) card.visible = false; // arrived back in her hand
  }
}

// Opens a tel:/mailto:/https: link in a new tab via a throwaway anchor —
// more reliably honoured by browsers across those schemes than a bare
// window.open() call, and still runs as a direct result of the user's own
// click (handleReceptionCardTap is only ever called from the click
// listener), so it isn't treated as an unrequested popup.
function openExternalLink(href) {
  const a = document.createElement('a');
  a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// `uv` comes straight off the raycaster hit against the card's PlaneGeometry.
function handleReceptionCardTap(uv) {
  const px = uv.x * RECEPTION_CARD_W, py = (1 - uv.y) * RECEPTION_CARD_H;
  const L = receptionCardLayout(RECEPTION_CARD_W, RECEPTION_CARD_H);
  const inRect = (r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
  if (inRect(L.handback)) { exitReceptionCard(); return; }
  const action = L.actions.find(inRect);
  if (action) { openExternalLink(action.href); return; }
  const social = L.socials.find(inRect);
  if (social) { openExternalLink(social.href); return; }
}

function enterReceptionCard() {
  resizeReceptionCardIfNeeded();
  const p = state.receptionist.group.position;
  // She faces -X (facingRy=-PI/2 at the desk), so "in front of her" is -X.
  const camPos = new THREE.Vector3(p.x - 1.15, DESK_SEAT_Y + 1.05, p.z);
  const camTarget = new THREE.Vector3(p.x, DESK_SEAT_Y + 0.95, p.z);
  // Camera move and card hand-off run concurrently — the card is still
  // closing the last of its distance as the camera settles into frame.
  const started = enterScriptedView('receptionCard', camPos, camTarget, 0.9, () => {});
  if (started) playReceptionHandoff(camPos, camTarget);
}

function exitReceptionCard() {
  exitScriptedView('receptionCard', () => playReceptionReturn());
}

// ---------- plinth appliance control menu ----------
// Individually-toggleable appliances plus 4 mode presets, spec'd with
// Piyush 2026-09-25 (see timeline.txt's INTERACTIVITY SPEC). Each appliance
// setter is idempotent and safe to call directly (from a checkbox) or from
// applyMode (which just calls all of them together).

const LAMP_LENS_ON = 0xffe6bd, LAMP_LENS_OFF = 0x2a2620;
const STRIP_BASE_COLOR = 0xffe3ad, STRIP_BASE_EMISSIVE = GOLD_EMISSIVE;

// Piyush (2026-09-26): "in morning/day default, the light bulbs should be
// all off and cove light should be on" — so Day runs the downlights off and
// the cove strips on, and Night runs them on. The whole set is derived from
// BOOT_MODE so the panel's own toggles agree with the room at load.
const appliances = {
  ledBulbs: BOOT_MODE === 'night', ledStrips: true, ac: true, speaker: false,
  ugv: BOOT_MODE === 'day', mode: BOOT_MODE,
};

// Applying the boot appliance state: the literal above only sets the
// bookkeeping flag — the ceiling lamps themselves are still lit at their
// original Phase 2 construction-time intensity until something actually
// calls setLedBulbs, and setDayNight only rescales what is already lit.
// Passing the flag back in rather than a hardcoded false is what lets a
// night-time visit open with the downlights on; it also means the call
// cannot fire a relay click, since the value already matches.
// (Deferred to right after `appliances` exists, not called from the lighting
// section above — `appliances` is a const and hasn't been initialized yet at
// that point in module evaluation order, same temporal-dead-zone trap BODY
// hit earlier.)
setLedBulbs(appliances.ledBulbs);

// ---------- tiny generic tween system ----------
// Used for the LED fades below and nothing else — a couple of properties
// eased from a captured start value to a target over a duration.
const tweens = [];
function tweenValue(duration, onUpdate, onComplete) {
  tweens.push({ t: 0, duration, onUpdate, onComplete });
}
function updateTweens(dt) {
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t += dt;
    const p = Math.min(tw.t / tw.duration, 1);
    tw.onUpdate(p);
    if (p >= 1) { tweens.splice(i, 1); if (tw.onComplete) tw.onComplete(); }
  }
}

// ---------- placeholder speaker chime ----------
// Piyush (2026-09-26): "play a sound, any placeholder, for time being the
// speaker is turned on." No audio asset exists (or should — CSP forbids
// external files, same reasoning as every procedural texture in this
// file), so this is a couple of Web Audio oscillators shaped into a short
// two-note chime instead of a sample.
let audioCtx = null;
function getAudioCtx() {
  audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function playSpeakerChime() {
  try {
    const ctx = getAudioCtx();
    const now = ctx.currentTime;
    [523.25, 659.25].forEach((freq, i) => { // C5 -> E5
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      const t0 = now + i * 0.12;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(0.15, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.5);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(t0); osc.stop(t0 + 0.55);
    });
  } catch (e) { /* Web Audio unavailable/blocked — non-critical, skip silently */ }
}

// Soft UI "popup" blip for the plinth welcome screen lighting up as someone
// approaches — a single short rising tone, distinct from the speaker chime's
// two-note jingle above.
function playPopupChime() {
  try {
    const ctx = getAudioCtx();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(760, now);
    osc.frequency.exponentialRampToValueAtTime(1100, now + 0.09);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.12, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(now); osc.stop(now + 0.3);
  } catch (e) { /* Web Audio unavailable/blocked — non-critical, skip silently */ }
}

// ---------- Phase 4: relay/servo/motor sound effects ----------
// Piyush (2026-09-27): sound for the room's actual moving/switching
// elements — appliance relays, the robotic arm's actuator + gripper. Same
// reasoning as the speaker chime above (CSP forbids external audio assets,
// so every sound here is procedural Web Audio, not a sample) — deliberately
// NOT the party-music/ambient side of a full audio pass, which stays out of
// scope for this round. The UGV's continuous drive-motor hum (2026-09-27
// round) was removed per Piyush — too much, and it doesn't get a sound of
// its own back.

// Shared building blocks for a MECHANICAL transient (relay clicks, gripper
// clacks) — Piyush (2026-09-27): the first pass's relay/clack sounds were
// bare oscillator beeps, which read as "electronic chirp" not "mechanical
// click". A real click is a broadband, near-instant transient (an armature
// or contact physically hitting something), which is what filtered NOISE
// gives you — a pure tone can't, no matter how short its envelope. Layered
// with a short low sine "thump" underneath for the felt weight of the
// impact.
function playNoiseBurst(ctx, t0, dur, freq, q, peak, filterType = 'bandpass') {
  const n = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buffer = ctx.createBuffer(1, n, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < n; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource(); src.buffer = buffer;
  const filter = ctx.createBiquadFilter(); filter.type = filterType; filter.frequency.value = freq; filter.Q.value = q;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter); filter.connect(gain); gain.connect(ctx.destination);
  src.start(t0); src.stop(t0 + dur + 0.02);
}
function playThump(ctx, t0, freqFrom, freqTo, peak, dur) {
  const osc = ctx.createOscillator(), gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freqFrom, t0);
  osc.frequency.exponentialRampToValueAtTime(freqTo, t0 + dur * 0.7);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain); gain.connect(ctx.destination);
  osc.start(t0); osc.stop(t0 + dur + 0.02);
}

// A physical relay tripping — engaging (on) is a sharp, energetic snap as
// the solenoid pulls the armature in; releasing (off) is a duller, quieter
// click as the spring lets go, slightly lower-pitched. Piyush (2026-09-27):
// every appliance should make its OWN click when IT actually switches,
// wired into each setter below rather than fired once from the touchscreen
// tap handler — so a mode change that flips 3 appliances now sounds like 3
// distinct relay trips (staggered by the mode cascade's own timing), not one
// generic blip for "the mode changed".
function playRelayClick(on) {
  try {
    const ctx = getAudioCtx();
    const now = ctx.currentTime;
    if (on) {
      playNoiseBurst(ctx, now, 0.014, 3200, 1.1, 0.5, 'highpass');
      playThump(ctx, now, 190, 70, 0.26, 0.07);
    } else {
      playNoiseBurst(ctx, now, 0.01, 1900, 0.9, 0.26, 'highpass');
      playThump(ctx, now, 120, 55, 0.13, 0.06);
    }
  } catch (e) { /* Web Audio unavailable/blocked — non-critical, skip silently */ }
}

// Robotic-arm click animation: a geared-motor whine under the elbow's swing
// — filtered noise with a swept centre frequency (models motor/gear RPM
// rising then falling), not a clean oscillator tone, so it reads as a real
// actuator rather than a synth sweep — then two mechanical clacks (the same
// noise-burst+thump building blocks as the relay click above) timed to the
// gripper's two pulses (updateArmAnimation's `pulse` is sin(p*4*PI), which
// peaks at p=0.25/0.75 over ARM_PULSE_DUR).
function playArmServoSound() {
  try {
    const ctx = getAudioCtx();
    const now = ctx.currentTime;
    const dur = ARM_SWING_DUR;

    const n = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, n, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource(); noise.buffer = buffer;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 6;
    bp.frequency.setValueAtTime(220, now);
    bp.frequency.linearRampToValueAtTime(680, now + dur * 0.5);
    bp.frequency.linearRampToValueAtTime(220, now + dur);
    // Amplified per Piyush (2026-09-27: "use an amplified sound for...
    // the servo sound") — noise peak 0.11 -> 0.32, whine 0.02 -> 0.06,
    // roughly 3x, so the arm's motor is clearly audible over the room
    // rather than a background texture.
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.linearRampToValueAtTime(0.32, now + 0.1);
    noiseGain.gain.setValueAtTime(0.32, now + dur - 0.12);
    noiseGain.gain.linearRampToValueAtTime(0.0001, now + dur);
    noise.connect(bp); bp.connect(noiseGain); noiseGain.connect(ctx.destination);
    noise.start(now); noise.stop(now + dur + 0.02);

    // Tonal whine under the noise, tracking the same sweep — small geared
    // motors do have an audible electrical tone, just not a clean one.
    const whine = ctx.createOscillator(), whineGain = ctx.createGain();
    whine.type = 'triangle';
    whine.frequency.setValueAtTime(140, now);
    whine.frequency.linearRampToValueAtTime(360, now + dur * 0.5);
    whine.frequency.linearRampToValueAtTime(140, now + dur);
    whineGain.gain.setValueAtTime(0.0001, now);
    whineGain.gain.linearRampToValueAtTime(0.06, now + 0.1);
    whineGain.gain.linearRampToValueAtTime(0.0001, now + dur);
    whine.connect(whineGain); whineGain.connect(ctx.destination);
    whine.start(now); whine.stop(now + dur + 0.02);

    [0.25, 0.75].forEach(p => {
      const t0 = now + ARM_SWING_DUR + p * ARM_PULSE_DUR;
      playNoiseBurst(ctx, t0, 0.02, 2600, 1.4, 0.28, 'bandpass');
      playThump(ctx, t0, 150, 60, 0.15, 0.06);
    });
  } catch (e) { /* Web Audio unavailable/blocked — non-critical, skip silently */ }
}

// ---------- party mode music ----------
// Piyush (2026-09-27) supplied his own licensed copy of the actual track
// (m_jackson_thriller.mp3, bundled alongside room.js like the other binary
// assets — three.module.min.js, the two PNGs) — the first pass here was an
// original procedural placeholder specifically because I wouldn't generate
// the real copyrighted composition myself; a file HE provides is a
// different matter, so this now just loops the real thing via a plain
// HTMLAudioElement (no need for the Web Audio graph — nothing here shapes
// the sound, it just plays/pauses/loops).
const partyAudio = new Audio('./m_jackson_thriller.mp3');
partyAudio.loop = true;
partyAudio.volume = 0.55;
function startPartyAnthem() {
  partyAudio.play().catch(() => { /* autoplay blocked — will retry on next state change */ });
}
function stopPartyAnthem() {
  partyAudio.pause();
  partyAudio.currentTime = 0;
}
function updatePartyAnthemState() {
  if (appliances.mode === 'party' && appliances.speaker) startPartyAnthem();
  else stopPartyAnthem();
}

function setLedBulbs(on) {
  if (on !== appliances.ledBulbs) playRelayClick(on);
  appliances.ledBulbs = on;
  mat.lampLens.color.set(on ? LAMP_LENS_ON : LAMP_LENS_OFF);
  ceilingLampLights.forEach(l => {
    l.intensity = on ? (state.isDay ? (l.userData.day ?? l.intensity) : (l.userData.night ?? l.intensity)) : 0;
  });
}

function setLedStrips(on) {
  if (on !== appliances.ledStrips) playRelayClick(on);
  appliances.ledStrips = on;
  if (appliances.mode === 'party') return; // party's RGB cycle owns strip colour/intensity while active
  // emissiveIntensity alone isn't enough to go dark: these are lit
  // MeshStandardMaterials, so their base `color` (a bright warm gold) still
  // reflects the room's ambient/hemisphere/sun light even at
  // emissiveIntensity 0 — the strip has to darken its albedo too, not just
  // its glow, to actually read as off.
  [mat.ledStripGlow, mat.coveGlow].forEach(m => {
    m.color.set(on ? STRIP_BASE_COLOR : LAMP_LENS_OFF);
    m.emissive.set(on ? STRIP_BASE_EMISSIVE : 0x000000);
    m.emissiveIntensity = on ? 1.4 : 0;
  });
  [...deskGlowLights, ...plinthUpLights, ...robotGalleryLights].forEach(l => {
    l.intensity = on ? (l.userData.day ?? l.intensity) : 0;
  });
}

// Fading counterparts of the two setters above, used ONLY by applyMode's
// staged sequence (Piyush, 2026-09-26: "make the change in LED status a
// bit more fading/animated/smooth when the modes are switched") — direct
// touchscreen taps stay instant via setLedBulbs/setLedStrips, since that's
// direct manual control and should respond immediately.
function fadeLedStrips(on, duration = 0.5) {
  if (on !== appliances.ledStrips) playRelayClick(on);
  appliances.ledStrips = on;
  if (appliances.mode === 'party') return;
  const targetColor = new THREE.Color(on ? STRIP_BASE_COLOR : LAMP_LENS_OFF);
  const targetEmissive = new THREE.Color(on ? STRIP_BASE_EMISSIVE : 0x000000);
  const targetIntensity = on ? 1.4 : 0;
  [mat.ledStripGlow, mat.coveGlow].forEach(m => {
    const startColor = m.color.clone(), startEmissive = m.emissive.clone(), startIntensity = m.emissiveIntensity;
    tweenValue(duration, p => {
      m.color.copy(startColor).lerp(targetColor, p);
      m.emissive.copy(startEmissive).lerp(targetEmissive, p);
      m.emissiveIntensity = startIntensity + (targetIntensity - startIntensity) * p;
    });
  });
  [...deskGlowLights, ...plinthUpLights, ...robotGalleryLights].forEach(l => {
    const start = l.intensity, target = on ? (l.userData.day ?? l.intensity) : 0;
    tweenValue(duration, p => { l.intensity = start + (target - start) * p; });
  });
}

function fadeLedBulbs(on, duration = 0.5) {
  if (on !== appliances.ledBulbs) playRelayClick(on);
  appliances.ledBulbs = on;
  if (appliances.mode === 'party') return; // party's RGB cycle owns this colour while active — same as fadeLedStrips
  const startColor = mat.lampLens.color.clone();
  const targetColor = new THREE.Color(on ? LAMP_LENS_ON : LAMP_LENS_OFF);
  tweenValue(duration, p => { mat.lampLens.color.copy(startColor).lerp(targetColor, p); });
  ceilingLampLights.forEach(l => {
    const start = l.intensity;
    const target = on ? (state.isDay ? (l.userData.day ?? l.intensity) : (l.userData.night ?? l.intensity)) : 0;
    tweenValue(duration, p => { l.intensity = start + (target - start) * p; });
  });
}

function setAC(on) {
  if (on !== appliances.ac) playRelayClick(on);
  appliances.ac = on;
  mat.acStatus.emissiveIntensity = on ? 1.2 : 0.05;
  mat.acStatus.emissive.set(on ? 0x4fe0c0 : 0x1a1a1a);
}

function setSpeaker(on) {
  const wasOn = appliances.speaker;
  if (on !== wasOn) playRelayClick(on);
  appliances.speaker = on;
  state.speaker.statusMat.emissive.set(on ? 0x6fffb0 : 0x222222);
  state.speaker.statusMat.emissiveIntensity = on ? 1.3 : 0.3;
  // Party mode gets the anthem instead of the plain chime — see
  // updatePartyAnthemState below.
  if (on && !wasOn && appliances.mode !== 'party') playSpeakerChime();
  updatePartyAnthemState();
}

// Piyush (2026-09-26): "the UGV should start retreating and stop at its
// dock when it is turned off... currently turning it off does nothing."
// It DID eventually park (updateUGV let it finish its current patrol loop
// back to the dock), but on a long route that could take the better part
// of a minute, reading as "nothing happened". Now handled by ugv.active
// directly in updateUGV — see the retreat branch there — which drives it
// straight back the instant it's switched off. Reactivating restarts the
// patrol cleanly from the dock rather than snapping onto wherever the old
// leg/t happened to still point.
function setUGVActive(on) {
  const wasActive = ugv.active;
  if (on !== wasActive) playRelayClick(on);
  appliances.ugv = on;
  ugv.dancing = false;
  ugv.active = on;
  if (on && !wasActive) {
    ugv.leg = 0; ugv.t = 0;
    ugv.group.position.set(UGV_ROUTE[0][0], 0, UGV_ROUTE[0][1]);
  }
}

// ---------- mode-switch step sequencer ----------
// Piyush (2026-09-26): "I want it to appear cool... give it that smart
// room vibe" — mode changes now play out as a short staged cascade
// instead of every appliance snapping at once. Order mirrors his example
// (party -> reading: disco ball retracts, then lasers, then LEDs, then
// bulbs): the ball already eases continuously via updatePartyEffects
// regardless of mode, so it's already retracting the instant a mode
// change fires; everything else is staggered behind it here.
let modeSeq = [], modeSeqIndex = 0, modeSeqTimer = 0;

function scheduleSequence(steps) {
  modeSeq = steps; modeSeqIndex = 0;
  modeSeqTimer = steps.length ? steps[0].delay : 0;
}

function updateModeSequence(dt) {
  if (modeSeqIndex >= modeSeq.length) return;
  modeSeqTimer -= dt;
  if (modeSeqTimer > 0) return;
  modeSeq[modeSeqIndex].action();
  modeSeqIndex++;
  redrawControlPanel(); // the panel is always visible now, not just while zoomed in
  if (modeSeqIndex < modeSeq.length) modeSeqTimer = modeSeq[modeSeqIndex].delay;
}

function applyMode(name) {
  const prevMode = appliances.mode;
  if (prevMode === name) return;
  appliances.mode = name;
  const leavingParty = prevMode === 'party' && name !== 'party';
  const enteringParty = name === 'party';
  // Stop the anthem the instant party mode is left, even though the
  // cascade below may keep the speaker itself on (e.g. party -> reading) —
  // same "don't wait for the staged sequence" reasoning as the disco ball.
  updatePartyAnthemState();
  // Piyush (2026-09-26): "in morning/day default, the bulbs should be all
  // off and cove light should be on" — the cove/accent strips now stay on
  // across every preset, Day included; only the ceiling downlights vary
  // by mode.
  const wantStrips = true;
  const wantBulbs = name === 'night' || name === 'party';

  // Entering party: the ball's descent and the strip/bulb RGB cycle are
  // already driven unconditionally by updatePartyEffects the instant
  // appliances.mode flips to 'party' above — visibility has to go on NOW,
  // not at the end of the staged sequence below, or the ball would already
  // be partway down before it ever appears.
  if (enteringParty) {
    state.discoBall.group.visible = true; state.lasers.group.visible = true;
    ugv.dancing = true; appliances.ugv = true;
  }

  const seq = [];
  if (leavingParty) {
    seq.push({ delay: 0.5, action: () => { state.lasers.group.visible = false; } });
  }
  seq.push({
    delay: leavingParty ? 0.35 : 0,
    action: () => { if (leavingParty) restoreStripColors(); fadeLedStrips(wantStrips); },
  });
  seq.push({ delay: 0.4, action: () => fadeLedBulbs(wantBulbs) });
  seq.push({
    delay: 0.3,
    action: () => {
      setAC(true);
      if (name === 'day') { setDayNight(true); setSpeaker(false); setUGVActive(true); }
      else if (name === 'night') { setDayNight(false); setSpeaker(false); setUGVActive(false); }
      else if (name === 'party') { setSpeaker(true); }
      else if (name === 'reading') { setSpeaker(true); setUGVActive(false); }
    },
  });
  scheduleSequence(seq);
  redrawControlPanel(); // active-mode highlight updates immediately, panel is always visible
}

function restoreStripColors() {
  [mat.ledStripGlow, mat.coveGlow].forEach(m => {
    m.color.set(STRIP_BASE_COLOR); m.emissive.set(STRIP_BASE_EMISSIVE);
  });
  mat.lampLens.color.set(appliances.ledBulbs ? LAMP_LENS_ON : LAMP_LENS_OFF);
  state.discoBall.group.visible = false;
  state.lasers.group.visible = false;
}

let partyHue = 0;
function updatePartyEffects(dt) {
  if (appliances.mode === 'party') {
    partyHue = (partyHue + dt * 0.25) % 1;
    [mat.ledStripGlow, mat.coveGlow].forEach((m, i) => {
      const h = (partyHue + i * 0.15) % 1;
      m.color.setHSL(h, 1, 0.6); m.emissive.setHSL(h, 1, 0.5);
    });
    mat.lampLens.color.setHSL((partyHue + 0.4) % 1, 1, 0.65);
    state.lasers.group.rotation.y += dt * 1.4;
  }
  // Disco ball eases toward its target height regardless of mode, so leaving
  // party mid-descent still retracts smoothly rather than snapping.
  const targetY = appliances.mode === 'party' ? DISCO_PARTY_Y : DISCO_RETRACTED_Y;
  const ball = state.discoBall.group;
  ball.position.y += (targetY - ball.position.y) * Math.min(1, dt * 2.2);
  ball.rotation.y += dt * 0.8;
  if (appliances.mode !== 'party' && Math.abs(ball.position.y - DISCO_RETRACTED_Y) < 0.01) {
    ball.position.y = DISCO_RETRACTED_Y;
    ball.visible = false;
  }
}

// ---------- device control panel (the back screen IS the menu) ----------
// Piyush (2026-09-26): "the control menu should appear ON the plinth
// itself... as if the plinth is a touch screen" — replaces the earlier
// floating HTML #plinth-menu entirely. Moved onto the back (sofa-facing)
// screen 2026-09-27, and painted unconditionally rather than only while
// zoomed in — taps are resolved via the raycast hit's UV coordinate against
// a hand-laid-out button grid, same canvas size as the screen (CONTROL_
// PANEL_W/H, declared up by buildControlPanelScreen).
// Piyush (2026-09-26): "Remove 'Daytime' as a selectable from the plinth
// control panel" — day/night is a Mode choice, not a separate appliance.
const PLINTH_TOGGLES = [
  { key: 'ledBulbs', label: 'LED Bulbs' }, { key: 'ledStrips', label: 'LED Strips' }, { key: 'ac', label: 'AC' },
  { key: 'ugv', label: 'UGV' }, { key: 'speaker', label: 'Speaker' },
];
const PLINTH_MODES = ['day', 'night', 'party', 'reading'];

// Piyush (2026-12-27): "all the buttons appear too large currently due to no
// margins" — marginX was 24 against a frame stroke already inset 12, so the
// buttons very nearly touched the screen's own border. Content is now inset
// well clear of the frame on all four sides and scaled down to suit.
// Piyush (2026-12-27), second pass: the title sat almost on top of the first
// button row while a ~100px void opened up above MODES. The toggles now start
// well clear of the title and the buttons are taller, so the same vertical
// space is carried by the content instead of pooling in one gap.
function plinthScreenLayout(w, h) {
  const cols = 3, gap = 18, marginX = 58, topY = 112, btnH = 64;
  const btnW = (w - marginX * 2 - gap * (cols - 1)) / cols;
  const toggleRects = PLINTH_TOGGLES.map((t, i) => {
    const row = Math.floor(i / cols), col = i % cols;
    const itemsInRow = Math.min(cols, PLINTH_TOGGLES.length - row * cols);
    const rowStartX = marginX + ((cols - itemsInRow) * (btnW + gap)) / 2; // centres a short last row
    return { ...t, x: rowStartX + col * (btnW + gap), y: topY + row * (btnH + gap), w: btnW, h: btnH };
  });
  // Mode row is anchored to the BOTTOM margin rather than stacked straight
  // after the toggles — that keeps the clear space below it equal to the
  // margin on every other side instead of absorbing all the slack.
  const marginBottom = 58, modeBtnH = 70;
  const modeY = h - marginBottom - modeBtnH;
  const modeBtnW = (w - marginX * 2 - gap * 3) / 4;
  const modeRects = PLINTH_MODES.map((m, i) => ({
    mode: m, x: marginX + i * (modeBtnW + gap), y: modeY, w: modeBtnW, h: modeBtnH,
  }));
  return { toggleRects, modeRects, modeY, marginX };
}

function drawPlinthScreen(ctx, w, h) {
  ctx.fillStyle = '#0b0b0c'; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(216,180,103,0.5)'; ctx.lineWidth = 4;
  ctx.strokeRect(12, 12, w - 24, h - 24);
  // No kicker above the title here — "ROOM CONTROLS / RetroHub" stacked two
  // labels into the same corner and read as clutter (Piyush, 2026-12-27).
  ctx.fillStyle = TYPE.gold; ctx.textAlign = 'center';
  ctx.font = `700 31px ${TYPE.serif}`;
  ctx.fillText('RetroHub', w / 2, 56);
  goldRule(ctx, w / 2 - 38, 72, 76, 2);

  const { toggleRects, modeRects, modeY, marginX } = plinthScreenLayout(w, h);
  toggleRects.forEach(r => {
    const on = appliances[r.key];
    ctx.fillStyle = on ? 'rgba(232,201,135,0.22)' : 'rgba(255,255,255,0.05)';
    ctx.strokeStyle = on ? '#e8c987' : 'rgba(216,180,103,0.3)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 9); ctx.fill(); ctx.stroke();
    ctx.fillStyle = on ? TYPE.gold : TYPE.textDim;
    ctx.font = `600 17px ${TYPE.sans}`;
    ctx.fillText(r.label, r.x + r.w / 2, r.y + r.h / 2 + 6);
    ctx.beginPath(); ctx.arc(r.x + r.w - 14, r.y + 14, 5, 0, Math.PI * 2);
    ctx.fillStyle = on ? '#6fffb0' : '#555'; ctx.fill();
  });

  drawKicker(ctx, 'Modes', marginX, modeY - 14, 11, TYPE.textDim);
  ctx.textAlign = 'center';
  modeRects.forEach(r => {
    const active = appliances.mode === r.mode;
    ctx.fillStyle = active ? TYPE.gold : 'rgba(255,255,255,0.05)';
    ctx.strokeStyle = 'rgba(216,180,103,0.4)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 9); ctx.fill(); ctx.stroke();
    ctx.fillStyle = active ? '#16110a' : TYPE.text;
    ctx.font = `600 18px ${TYPE.serif}`;
    ctx.fillText(r.mode.charAt(0).toUpperCase() + r.mode.slice(1), r.x + r.w / 2, r.y + r.h / 2 + 6);
  });
}

function redrawControlPanel() {
  const { tex } = state.controlPanel;
  const ctx = tex.image.getContext('2d');
  ctx.setTransform(CONTROL_PANEL_SS, 0, 0, CONTROL_PANEL_SS, 0, 0);
  drawPlinthScreen(ctx, CONTROL_PANEL_W, CONTROL_PANEL_H);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  tex.needsUpdate = true;
}

// `uv` comes straight off the raycaster hit against the screen's PlaneGeometry.
function handlePlinthScreenTap(uv) {
  const px = uv.x * CONTROL_PANEL_W, py = (1 - uv.y) * CONTROL_PANEL_H;
  const { toggleRects, modeRects } = plinthScreenLayout(CONTROL_PANEL_W, CONTROL_PANEL_H);
  const inRect = (r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
  const toggle = toggleRects.find(inRect);
  if (toggle) {
    // Each setter now plays its own relay click on an actual state change
    // (Piyush, 2026-09-27) — no blanket click fired from here any more.
    if (toggle.key === 'ledBulbs') setLedBulbs(!appliances.ledBulbs);
    else if (toggle.key === 'ledStrips') setLedStrips(!appliances.ledStrips);
    else if (toggle.key === 'ac') setAC(!appliances.ac);
    else if (toggle.key === 'ugv') setUGVActive(!appliances.ugv);
    else if (toggle.key === 'speaker') setSpeaker(!appliances.speaker);
    redrawControlPanel();
    return;
  }
  const modeHit = modeRects.find(inRect);
  if (modeHit) applyMode(modeHit.mode);
}

// Camera sits on the SOFA side, flat-on to the screen — mirrors the old
// entrance-side framing this replaced, just facing the other way since the
// screen's visible face points -Z (toward the sofa). Framed relative to the
// screen's own world position so it can't drift out of alignment if it ever
// moves.
function enterPlinthMenu() {
  const boardPos = new THREE.Vector3();
  state.controlPanel.mesh.getWorldPosition(boardPos);
  const camPos = new THREE.Vector3(boardPos.x, boardPos.y - 0.05, boardPos.z - 1.9);
  enterScriptedView('plinthMenu', camPos, boardPos, 0.8, () => {
    document.getElementById('wall-back-btn').classList.add('visible');
  });
}

function exitPlinthMenu() {
  exitScriptedView('plinthMenu', () => {
    document.getElementById('wall-back-btn').classList.remove('visible');
  });
}

// ---------- plinth info popup (entrance-facing screen, on click) ----------
// A "hovering" HTML overlay, not an in-world projection — Piyush (2026-09-
// 27) asked for this one specifically as an HTML popup, unlike every other
// screen's content in this file (which is drawn onto its own canvas
// texture). Doesn't touch state.viewMode/camera at all — free-roam controls
// keep working underneath it.
function showPlinthInfoOverlay() {
  document.getElementById('plinth-info-overlay').classList.add('visible');
}
function hidePlinthInfoOverlay() {
  document.getElementById('plinth-info-overlay').classList.remove('visible');
}

// Piyush (2026-12-27): clicking this screen used to pop the overlay with the
// camera left wherever it was — the back screen's click flies you in to face
// it, and this one should match. Camera framing mirrors enterPlinthMenu,
// just on the entrance (+Z) side since this board faces that way.
function enterPlinthInfo() {
  const boardPos = new THREE.Vector3();
  state.plinthWelcome.mesh.getWorldPosition(boardPos);
  const camPos = new THREE.Vector3(boardPos.x, boardPos.y - 0.05, boardPos.z + 1.9);
  enterScriptedView('plinthInfo', camPos, boardPos, 0.8, () => showPlinthInfoOverlay());
}

function exitPlinthInfo() {
  hidePlinthInfoOverlay();
  exitScriptedView('plinthInfo', () => {});
}

document.getElementById('plinth-info-close').addEventListener('click', exitPlinthInfo);
document.getElementById('plinth-info-overlay').addEventListener('click', (e) => {
  if (e.target.id === 'plinth-info-overlay') exitPlinthInfo();
});

// ---------- click interactions ----------

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

function findInteractable(obj) {
  let o = obj;
  while (o) {
    if (o.userData.interactable) return o;
    o = o.parent;
  }
  return null;
}

// Keyed by the string set on each root's userData.interactable — more
// entries (plinth) join this as it's built. Each handler receives the
// tagged root object, so it can read back whatever that root's userData
// carries (e.g. sofaPerson's personName).
const interactionHandlers = {
  roboticArm: () => playArmClickAnimation(),
  sofaPerson: (target) => enterPersonDetail(target.userData.personName),
  receptionist: () => enterReceptionCard(),
  controlPanel: () => enterPlinthMenu(),
  plinthInfo: () => enterPlinthInfo(),
  hourglass: () => playHourglassFlip(),
  ugv: () => playUGVNotice(),
  manual: () => enterManual(),
  hololoc: (target) => triggerHoloLoc(target),
};

// Three's Raycaster does NOT skip objects with visible === false, so hidden
// meshes still block clicks on whatever is behind them. This room parks a
// lot of things hidden at the world origin until they are needed — the
// bio-projection panels above all — and those are large planes facing +-X.
// The effect (Piyush: "why is Party mode not selectable through RetroHub?")
// was that the RetroHub buttons whose ray happened to cross x=0 were
// unclickable, while the ones either side of them worked: Party and Speaker
// were dead, Day/Night/Reading were fine. Nothing was wrong with the button,
// the layout, or applyMode — the click never arrived.
// Ancestors count too: hiding a group leaves its children's own .visible
// true, so checking the hit object alone would miss it.
function visibleHits(hits) {
  return hits.filter(h => {
    for (let o = h.object; o; o = o.parent) if (o.visible === false) return false;
    return true;
  });
}

renderer.domElement.addEventListener('click', (e) => {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = visibleHits(raycaster.intersectObjects(scene.children, true));
  if (hits.length === 0) return;
  // Only the CLOSEST hit counts — Piyush (2026-09-26): clicking the LED
  // screen (sofa side) was opening the plinth menu, because the old code
  // walked past whatever it hit first looking for ANY interactable further
  // along the same ray, reaching straight through the screen to the
  // plinth's hitbox behind it. Whatever's actually closest to the camera
  // along the ray is what the click should hit — if that's not part of an
  // interactable, the click hits nothing, full stop.
  // While the plinth touchscreen is open, a tap ON THE BOARD ITSELF is a UI
  // tap (resolved via the hit's UV against the button grid), not a fresh
  // "open menu" trigger — same mesh, different meaning depending on mode.
  if (state.viewMode === 'plinthMenu' && hits[0].object === state.controlPanel.mesh) {
    handlePlinthScreenTap(hits[0].uv);
    return;
  }
  // Same idea for the receptionist's handoff card — its Call/Email/
  // WhatsApp tiles and "Hand card back" are read off the tap's UV, not a
  // fresh handler dispatch.
  if (state.viewMode === 'receptionCard' && hits[0].object === state.handoffCard.mesh) {
    handleReceptionCardTap(hits[0].uv);
    return;
  }
  // Piyush's portfolio link on his own bio panel — same UV-hit-rect pattern,
  // scoped to personDetail mode so it doesn't swallow clicks elsewhere.
  if (state.viewMode === 'personDetail' && hits[0].object === state.personProjection.mesh) {
    handlePersonLinkTap(hits[0].uv);
    return;
  }
  const target = findInteractable(hits[0].object);
  if (!target) return;
  const kind = target.userData.interactable;
  // While a scripted view owns the camera, only allow switching between
  // sofa people (swap panel content) — everything else waits until we're
  // back to free-roam.
  if (state.viewMode !== 'free' && kind !== 'sofaPerson') return;
  const handler = interactionHandlers[kind];
  if (handler) handler(target);
});

const pointInRect = (px, py, r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;

// Piyush (2026-09-26): "the options on the card do not appear clickable...
// cursor doesn't turn to the hand icon." Same raycast the click handler
// runs, but on every pointer move instead of on click, deciding only
// whether to show a pointer cursor — mirrors each surface's own tap-
// resolution logic (touchscreen/card button rects vs. plain interactable
// tagging) rather than treating the whole mesh as one big clickable area,
// since parts of the plinth screen (e.g. inactive areas between buttons)
// aren't actually clickable.
function isPointerOverClickable(hits) {
  if (hits.length === 0) return false;
  const hit = hits[0];
  if (state.viewMode === 'plinthMenu' && hit.object === state.controlPanel.mesh) {
    const px = hit.uv.x * CONTROL_PANEL_W, py = (1 - hit.uv.y) * CONTROL_PANEL_H;
    const { toggleRects, modeRects } = plinthScreenLayout(CONTROL_PANEL_W, CONTROL_PANEL_H);
    return [...toggleRects, ...modeRects].some(r => pointInRect(px, py, r));
  }
  if (state.viewMode === 'receptionCard' && hit.object === state.handoffCard.mesh) {
    const px = hit.uv.x * RECEPTION_CARD_W, py = (1 - hit.uv.y) * RECEPTION_CARD_H;
    const L = receptionCardLayout(RECEPTION_CARD_W, RECEPTION_CARD_H);
    return [L.handback, ...L.actions, ...L.socials].some(r => pointInRect(px, py, r));
  }
  if (state.viewMode === 'personDetail' && hit.object === state.personProjection.mesh && personLinkRect) {
    const px = hit.uv.x * 2048, py = (1 - hit.uv.y) * 1090;
    return pointInRect(px, py, personLinkRect);
  }
  const target = findInteractable(hit.object);
  if (!target) return false;
  const kind = target.userData.interactable;
  if (state.viewMode !== 'free' && kind !== 'sofaPerson') return false;
  return !!interactionHandlers[kind];
}

renderer.domElement.addEventListener('mousemove', (e) => {
  const rect = renderer.domElement.getBoundingClientRect();
  pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = visibleHits(raycaster.intersectObjects(scene.children, true));
  renderer.domElement.style.cursor = isPointerOverClickable(hits) ? 'pointer' : '';
});

// Where a HoloLoc projects to. Declared up here because each corner unit is
// physically AIMED at this point when it is built.
const HOLO_GEM_POS = new THREE.Vector3(0, 1.7, 4.6);

// ---------- HoloLoc corner units (Phase 9, Piyush 2026-12-27) ----------
// One in each top corner of the room, angled down into the space like a
// CCTV head. Each housing carries BOTH sensing and projection — a camera
// lens and a projector lens — which is the whole point of HoloLoc: it sees
// the room and projects into it from the same unit.

const holoHousing = new THREE.MeshStandardMaterial({ color: 0x0c0c0f, roughness: 0.42, metalness: 0.35 });
const holoLensGlass = new THREE.MeshStandardMaterial({ color: 0x05070c, roughness: 0.08, metalness: 0.75 });
const holoProjGlass = new THREE.MeshBasicMaterial({ color: 0x8fd4ff });

const HOLOLOC_INSET = 0.5;
const HOLOLOC_Y = ROOM.height - 0.62;

function buildHoloLocUnit(cx, cz) {
  const g = new THREE.Group();
  g.position.set(cx, HOLOLOC_Y, cz);
  // 'YXZ' so the downward tilt is applied after the yaw and doesn't roll the
  // housing — same reason the camera itself uses this order.
  g.rotation.order = 'YXZ';
  // Aimed at the projection point, derived rather than eyeballed. With this
  // order the housing's local +Z ends up at
  //   (sin(yaw)cos(pitch), -sin(pitch), cos(yaw)cos(pitch))
  // so a DOWNWARD aim needs a POSITIVE pitch. The previous -0.44 tipped every
  // unit's face up at the ceiling instead (Piyush, 2026-12-27).
  const aim = new THREE.Vector3().subVectors(HOLO_GEM_POS, g.position).normalize();
  g.rotation.y = Math.atan2(aim.x, aim.z);
  g.rotation.x = Math.asin(-aim.y);

  // wall bracket, behind the housing
  addTo(g, new THREE.CylinderGeometry(0.035, 0.035, 0.3, 10), holoHousing, 0, 0.06, -0.3, Math.PI / 2);
  addTo(g, new THREE.SphereGeometry(0.055, 12, 10), holoHousing, 0, 0.04, -0.17);

  // rAddTo, not rbox — rbox parents straight to the scene, which would leave
  // the housing behind at the origin instead of inside this unit's group.
  rAddTo(g, 0.3, 0.22, 0.44, holoHousing, 0, 0, 0, 0.045);

  // Face plate on the front (+Z) end, so both lenses read as one assembly.
  const faceZ = 0.225;
  addTo(g, new THREE.BoxGeometry(0.26, 0.18, 0.012), holoHousing, 0, 0, faceZ);

  // Projector lens — the larger of the two, faintly lit so you can tell
  // which end is live without it acting as a real light source.
  addTo(g, new THREE.CylinderGeometry(0.058, 0.058, 0.035, 20), holoHousing, -0.055, 0, faceZ + 0.015, Math.PI / 2);
  addTo(g, new THREE.CircleGeometry(0.046, 20), holoProjGlass, -0.055, 0, faceZ + 0.034);

  // Camera lens — smaller, dark glass, with a ring bezel.
  addTo(g, new THREE.CylinderGeometry(0.04, 0.04, 0.035, 18), holoHousing, 0.062, 0, faceZ + 0.015, Math.PI / 2);
  addTo(g, new THREE.CircleGeometry(0.029, 18), holoLensGlass, 0.062, 0, faceZ + 0.034);
  addTo(g, new THREE.TorusGeometry(0.033, 0.005, 8, 20), mat.goldEmissive, 0.062, 0, faceZ + 0.032);

  // status pip
  addTo(g, new THREE.SphereGeometry(0.011, 8, 8), holoProjGlass, 0.0, -0.068, faceZ + 0.02);

  g.userData.interactable = 'hololoc';
  scene.add(g);
  // World position of the projector lens, so a beam starts at the glass
  // rather than at the housing's centre.
  g.updateMatrixWorld(true);
  g.userData.lensWorld = g.localToWorld(new THREE.Vector3(-0.055, 0, faceZ + 0.034));
  return g;
}

// HOLOLOC NUMBERING (Piyush, 2026-12-27) — reference only, nothing is
// labelled in the scene. This is the shared vocabulary for naming a unit
// in conversation, so keep it if the build order below ever changes.
//
// Using this file's axis convention (-X entrance wall, +X reception wall,
// +Z front/spawn wall, -Z window wall), and noting the entry gate sits on
// the -X wall at z = +7, near its corner with the front wall:
//
//   1  (-X, +Z)  front wall, directly above the entry gate's corner
//   2  (+X, +Z)  front wall, reception side
//   3  (+X, -Z)  window wall — on your RIGHT when facing the window
//   4  (-X, -Z)  window wall — on your LEFT when facing the window
//
// Against the build order below that is:
//   1 = state.holoLocs[1]   2 = state.holoLocs[3]
//   3 = state.holoLocs[2]   4 = state.holoLocs[0]
state.holoLocs = [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([sx, sz]) =>
  buildHoloLocUnit(sx * (HW - HOLOLOC_INSET), sz * (HD - HOLOLOC_INSET)));

// ---------- holographic gem (what a HoloLoc projects) ----------
// Open floor between the plinth's front edge (z ~1.4) and the visitor's
// sofa (z ~7.9), so the projection has clear space around it.
// Piyush (2026-12-27) chose a diamond over the earlier bird: a cut gem is
// made of flat facets, which is exactly what reads as "projected" — and it
// is far less geometry to get wrong than a creature.
const HOLO_GEM_HOLD = 3.0;   // seconds at full strength, per the spec
const HOLO_GEM_FADE = 0.55;

function buildHoloGem() {
  const g = new THREE.Group();
  g.position.copy(HOLO_GEM_POS);
  // NOT additive. Additive blending only ever ADDS light, and this room is a
  // near-white cream floor under full day lighting, so an additive hologram
  // had nothing left to add and rendered invisible (confirmed in Chrome:
  // in-frame, non-zero opacity, no pixels on screen). Normal blending with a
  // saturated cyan is what actually reads against a bright background.
  const skin = new THREE.MeshBasicMaterial({
    color: 0x2bb8f0, transparent: true, opacity: 0,
    depthWrite: false, side: THREE.DoubleSide,
  });
  const edge = new THREE.MeshBasicMaterial({
    color: 0xffd98a, transparent: true, opacity: 0, wireframe: true,
    depthWrite: false, side: THREE.DoubleSide,
  });

  // Brilliant cut: flat table on top, crown flaring out to the girdle, then
  // a long pavilion tapering to the culet. 8 sides so the facets read.
  // Sizing history (Piyush, 2026-12-27): started R=0.42 / H=0.88, i.e.
  // taller than wide, which no brilliant cut is — widened 40% to R=0.588,
  // then the whole gem scaled a further 40% with the aspect locked.
  // Now ~1.65 wide x 1.23 tall.
  const R = 0.823, CROWN_H = 0.364, PAV_H = 0.868;
  const crown = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.55, R, CROWN_H, 8), skin);
  crown.position.y = PAV_H / 2 + CROWN_H / 2;
  g.add(crown);
  const pavilion = new THREE.Mesh(new THREE.ConeGeometry(R, PAV_H, 8), skin);
  pavilion.position.y = 0;
  pavilion.rotation.x = Math.PI; // point the culet down
  g.add(pavilion);

  // Facet lines over the same two solids, slightly scaled out so the
  // wireframe sits proud of the fill instead of z-fighting with it.
  const crownEdge = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.55, R, CROWN_H, 8), edge);
  crownEdge.position.copy(crown.position);
  crownEdge.scale.setScalar(1.012);
  g.add(crownEdge);
  const pavEdge = new THREE.Mesh(new THREE.ConeGeometry(R, PAV_H, 8), edge);
  pavEdge.rotation.x = Math.PI;
  pavEdge.scale.setScalar(1.012);
  g.add(pavEdge);

  // Floor pad the projection appears to stand on.
  // Pad scales with the gem so it still reads as the footprint beneath it.
  const pad = new THREE.Mesh(new THREE.RingGeometry(0.98, 1.4, 36), edge.clone());
  pad.rotation.x = -Math.PI / 2;
  pad.position.y = -(HOLO_GEM_POS.y - FLOOR_TOP) + 0.004;
  g.add(pad);

  g.visible = false;
  scene.add(g);
  return { group: g, skin, edge, pad: pad.material, padMesh: pad };
}
state.holoGem = buildHoloGem();

// ---------- projector beams ----------
// A real projector beam is only visible where dust catches it: brightest at
// the lens, thinning and dying out well before the far end, with no hard
// edge anywhere. So the beam is a narrow open-ended cone carrying an alpha
// gradient that fades along its length AND across its width, drawn at low
// opacity. A solid-edged cylinder at high opacity is what reads as fake.
// Length fade only. An earlier version also tried to feather the beam's
// sides with a horizontal gradient — pointless on a cylinder, where u runs
// AROUND the circumference, so all that did was erase the seam. Softening
// the silhouette properly needs a view-dependent (fresnel) term in a custom
// shader; instead the beam is kept narrow and faint enough that its edge
// never asserts itself.
function makeBeamTexture() {
  return makeTexture(16, 256, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    // Brightened per Piyush (2026-12-27) — hotter, near-white core and
    // higher alpha along the shaft. Radii are deliberately untouched: the
    // ask was brighter, not wider.
    g.addColorStop(0.00, 'rgba(212,241,255,0.00)'); // feather in at the lens
    g.addColorStop(0.10, 'rgba(226,246,255,0.98)');
    g.addColorStop(0.50, 'rgba(205,238,255,0.52)');
    g.addColorStop(0.88, 'rgba(195,234,255,0.12)');
    g.addColorStop(1.00, 'rgba(195,234,255,0.00)'); // dies before the gem
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
}

const BEAM_UP = new THREE.Vector3(0, 1, 0);
// The bio throw gets its own GOLD beam (Piyush, 2026-12-27) — the diamond's
// cold white shaft is deliberately left exactly as it was. Same length-fade
// construction, warmer stops and a hotter core so it carries over the lit
// wall panel, which the pale blue version was washing out against.
function makeGoldBeamTexture() {
  return makeTexture(16, 256, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0.00, 'rgba(255,243,214,0.00)'); // feather in at the lens
    g.addColorStop(0.10, 'rgba(255,248,230,0.85)');
    g.addColorStop(0.50, 'rgba(240,206,132,0.42)');
    g.addColorStop(0.88, 'rgba(226,186,104,0.10)');
    g.addColorStop(1.00, 'rgba(226,186,104,0.00)'); // dies before the wall
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
}

function buildBeam(from, to, farR = 0.3, gold = false) {
  const dir = new THREE.Vector3().subVectors(to, from);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(0.025, farR, len, 18, 1, true);
  geo.translate(0, -len / 2, 0); // pivot at the lens end
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    map: gold ? makeGoldBeamTexture() : makeBeamTexture(),
    transparent: true, opacity: 0,
    depthWrite: false, side: THREE.DoubleSide,
    // Normal blending for the gold shaft, not additive: the bio beams land on
    // the lit cream panel, and additive over a near-white surface saturates
    // straight to white — the colour was being lost exactly where the beam is
    // most visible. Normal blending keeps it reading gold.
    blending: THREE.NormalBlending,
  }));
  m.position.copy(from);
  m.quaternion.setFromUnitVectors(BEAM_UP, dir.clone().normalize().negate());
  m.visible = false;
  scene.add(m);
  return m;
}
state.holoBeams = state.holoLocs.map(u => buildBeam(u.userData.lensWorld, HOLO_GEM_POS));

// ---------- bio panels are thrown by HoloLocs 1 and 4 ----------
// Piyush (2026-12-27): a team member's details should read as being PRINTED
// onto the reception wall by the HoloLocs rather than just appearing there.
// Units 1 and 4 are the pair on the entrance (-X) side, i.e. the two that
// actually face the +X wall the panel lives on — see the numbering comment
// above for which array slots those are.
// Aimed at the panel's CENTRE, far radius 0.42, normal blending, and that is
// deliberate after a round trip: the shafts were re-aimed at the panel's
// border (first the top corners, then the side-edge midpoints) so they would
// not cross the card, and Piyush reverted it — "I think this one was just
// perfect." The scripted view sits between the emitters and the wall, so a
// centre-aimed shaft does graze the top of the card; that reads as the throw
// actually landing on it. Border-aimed versions kept the card pristine but
// ran almost entirely off the top of the frame and went invisible.
// Normal blending, not additive: these land on a lit cream panel, and
// additive over a near-white surface saturates to white, losing the gold.
state.personBeams = [1, 0].map(i =>
  buildBeam(state.holoLocs[i].userData.lensWorld, PERSON_WALL_TARGET, 0.42, true));

// Eased so the beams come up with the panel instead of snapping on.
let personBeamAmt = 0;
function updatePersonBeams(dt) {
  if (!state.personBeams || !state.personProjection) return;
  const target = state.personProjection.mesh.visible ? 1 : 0;
  personBeamAmt += (target - personBeamAmt) * Math.min(1, dt * 3.4);
  const on = personBeamAmt > 0.004;
  // Projector flicker, shared by the beams and the panel itself — a
  // perfectly steady image is the thing that reads as a decal rather than
  // as light being thrown across a room.
  const flicker = 0.86 + Math.sin(elapsed * 23) * 0.05 + Math.sin(elapsed * 7.9) * 0.09;
  state.personBeams.forEach(b => {
    b.visible = on;
    if (on) b.material.opacity = 0.40 * personBeamAmt * flicker;
  });
  // The field carries the flicker now that it is the lit surface itself.
  state.personProjection.mesh.material.opacity = 0.88 + 0.12 * flicker;

  // Border nodes: one uniform per frame, no texture upload.
  const bd = state.personBorder;
  bd.visible = on;
  if (on) {
    // Wrapped to one lap: same phase, but the uniform never grows large
    // enough for float32 precision to coarsen the motion.
    bd.material.uniforms.uTime.value = elapsed % BORDER_LAP_SECONDS;
    bd.material.uniforms.uOpacity.value = personBeamAmt;
  }
}

// Which unit fires alongside the clicked one. Indices are
// 0=(-x,-z) 1=(-x,+z) 2=(+x,-z) 3=(+x,+z). Paired ACROSS the room on the
// same z wall, not along the same x wall: same-wall pairing put one unit
// ~15m from the gem and the other ~9m, and that long beam swept the whole
// ceiling as an obvious slab. Same-z partners are equidistant and converge
// on the gem symmetrically.
const HOLOLOC_PARTNER = [2, 3, 0, 1];

// ~1s laser charge. Piyush (2026-12-27) rejected the first attempt — it was
// built low and bassy (70Hz saws under a sub sine), which read as a
// generator spinning up rather than a weapon. This one is deliberately
// SHRILL: everything lives above 1kHz, there is no sub at all, and the
// character comes from a high resonant bandpass tracking a fast upward
// sweep, which is what gives a laser its piercing edge.
function playRepulsor() {
  try {
    const ctx = getAudioCtx();
    const now = ctx.currentTime, dur = 1.0;
    const out = ctx.createGain();
    // Shrill content is perceptually much louder than low end, so the
    // absolute gain here is well below what the old bassy version used.
    out.gain.setValueAtTime(0.0001, now);
    out.gain.exponentialRampToValueAtTime(0.055, now + 0.22);
    out.gain.setValueAtTime(0.055, now + 0.62);
    out.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    // Resonant peak riding the sweep — the "laser" in the sound.
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 14;
    bp.frequency.setValueAtTime(1200, now);
    bp.frequency.exponentialRampToValueAtTime(5200, now + 0.65);
    bp.frequency.exponentialRampToValueAtTime(4200, now + dur);
    // Hard highpass so nothing muddy survives underneath.
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 900;
    bp.connect(hp); hp.connect(out); out.connect(ctx.destination);

    // Two detuned saws plus a fifth above: the beating between them is what
    // stops it sounding like a single clean test tone.
    [[0, 1], [14, 1], [-11, 1.5]].forEach(([detune, mult]) => {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.detune.value = detune;
      o.frequency.setValueAtTime(1150 * mult, now);
      o.frequency.exponentialRampToValueAtTime(3400 * mult, now + 0.6);
      o.frequency.exponentialRampToValueAtTime(3000 * mult, now + dur);
      o.connect(bp); o.start(now); o.stop(now + dur);
    });

    // Bright hiss, highpassed hard — the energy/air around the beam.
    const frames = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource(); noise.buffer = buf;
    const nf = ctx.createBiquadFilter();
    nf.type = 'highpass'; nf.frequency.setValueAtTime(3500, now);
    nf.frequency.exponentialRampToValueAtTime(7500, now + 0.7);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0, now);
    ng.gain.linearRampToValueAtTime(0.03, now + 0.3);
    ng.gain.exponentialRampToValueAtTime(0.0005, now + dur);
    noise.connect(nf); nf.connect(ng); ng.connect(ctx.destination);
    noise.start(now); noise.stop(now + dur);

    // Sharp tick at the very front so the charge has an attack to hang off.
    const tick = ctx.createOscillator(), tg = ctx.createGain();
    tick.type = 'square';
    tick.frequency.setValueAtTime(2600, now);
    tick.frequency.exponentialRampToValueAtTime(5200, now + 0.05);
    tg.gain.setValueAtTime(0.03, now);
    tg.gain.exponentialRampToValueAtTime(0.0005, now + 0.09);
    tick.connect(tg); tg.connect(ctx.destination);
    tick.start(now); tick.stop(now + 0.1);
  } catch (e) { /* Web Audio unavailable/blocked — non-critical, skip silently */ }
}

// phase: 'idle' | 'in' | 'hold' | 'out'
let holoPhase = 'idle', holoT = 0;
// Turning the view toward the projection is done by easing freeYaw, NOT by
// taking over the camera with a scripted view — the visitor keeps control
// of movement the whole time.
let holoTurnFrom = 0, holoTurnTo = 0, holoTurnT = -1;

let activeBeams = [];
function triggerHoloLoc(unit) {
  if (holoPhase !== 'idle' || state.viewMode !== 'free') return;
  holoPhase = 'in'; holoT = 0;
  state.holoGem.group.visible = true;
  // The clicked unit and its partner along the same wall both fire.
  const i = state.holoLocs.indexOf(unit);
  const idx = i < 0 ? [0, HOLOLOC_PARTNER[0]] : [i, HOLOLOC_PARTNER[i]];
  activeBeams = idx.map(n => state.holoBeams[n]);
  activeBeams.forEach(b => { b.visible = true; b.material.opacity = 0; });
  playRepulsor();
  // Shortest-path yaw toward the gem, so it never spins the long way round.
  const dx = HOLO_GEM_POS.x - camera.position.x, dz = HOLO_GEM_POS.z - camera.position.z;
  holoTurnFrom = freeYaw;
  let delta = Math.atan2(-dx, -dz) - freeYaw;
  delta = Math.atan2(Math.sin(delta), Math.cos(delta));
  holoTurnTo = freeYaw + delta;
  holoTurnT = 0;
}

function updateHoloGem(dt) {
  if (holoTurnT >= 0) {
    holoTurnT = Math.min(1, holoTurnT + dt / 0.9);
    const e = smoothstep(holoTurnT);
    freeYaw = holoTurnFrom + (holoTurnTo - holoTurnFrom) * e;
    if (holoTurnT >= 1) holoTurnT = -1;
  }
  if (holoPhase === 'idle') return;
  const b = state.holoGem;
  holoT += dt;
  let amount;
  if (holoPhase === 'in') {
    amount = Math.min(1, holoT / HOLO_GEM_FADE);
    if (holoT >= HOLO_GEM_FADE) { holoPhase = 'hold'; holoT = 0; }
  } else if (holoPhase === 'hold') {
    amount = 1;
    if (holoT >= HOLO_GEM_HOLD) { holoPhase = 'out'; holoT = 0; }
  } else {
    amount = Math.max(0, 1 - holoT / HOLO_GEM_FADE);
    if (holoT >= HOLO_GEM_FADE) { holoPhase = 'idle'; b.group.visible = false; }
  }
  // Flicker keeps it reading as projected light rather than a solid model.
  const flicker = 0.88 + Math.sin(elapsed * 27) * 0.06 + Math.sin(elapsed * 9.3) * 0.06;
  b.skin.opacity = 0.62 * amount * flicker;
  b.edge.opacity = 0.8 * amount * flicker;
  b.pad.opacity = 0.5 * amount;
  // Beams sit well under the gem's own brightness — a projector beam you can
  // see clearly through the whole room is the thing that looks fake.
  const shimmer = 0.8 + Math.sin(elapsed * 6.1) * 0.12 + Math.sin(elapsed * 13.7) * 0.08;
  activeBeams.forEach(bm => {
    bm.material.opacity = 0.46 * amount * shimmer;
    if (amount <= 0.001) bm.visible = false;
  });
  b.group.rotation.y += dt * 0.6;
  b.group.position.y = HOLO_GEM_POS.y + Math.sin(elapsed * 1.4) * 0.05;
  // Counter the bob so the floor pad stays pinned to the floor rather than
  // riding up and down with the gem it sits under.
  b.padMesh.position.y = -(b.group.position.y - FLOOR_TOP) + 0.004;
}

// ---------- entry footstep trail (Phase 9) ----------
// A one-time trail from where the visitor enters to the plinth. Each print
// fades as they walk over it, and the whole trail is disposed for good once
// they arrive — it is an onboarding cue, not permanent floor decor.
const FOOT_START = new THREE.Vector3(camStartX, 0, camStartZ);
const FOOT_END = new THREE.Vector3(0, 0, 2.0); // just clear of the plinth's front face
const FOOT_COUNT = 15;
const FOOT_ARRIVE = 1.5;  // metres from FOOT_END that counts as "arrived"
const FOOT_SPLAY = 0.14; // radians each foot turns outward (~8deg)

// Brightness lives in the TEXTURE, not the opacity — the wave already drives
// material.opacity up to 1.0, so there is no headroom left there. Roughly
// doubling the glow therefore means a hotter core (near-white rather than
// mid-gold) plus a soft bloom halo around each print, drawn at a larger
// canvas size so the halo has pixels to fall off across.
function makeFootprintTexture() {
  return makeTexture(96, 192, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const sole = () => {
      ctx.beginPath(); ctx.ellipse(w / 2, h * 0.34, w * 0.27, h * 0.22, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(w / 2, h * 0.72, w * 0.19, h * 0.15, 0, 0, Math.PI * 2); ctx.fill();
    };
    // Bloom: the same shape laid down repeatedly through a wide shadow blur,
    // so the light reads as spilling onto the floor around the print.
    ctx.save();
    ctx.shadowColor = 'rgba(255,214,130,0.9)';
    ctx.fillStyle = 'rgba(255,214,130,0.55)';
    for (const blur of [26, 16, 9]) { ctx.shadowBlur = blur; sole(); }
    ctx.restore();
    // Hot core.
    ctx.fillStyle = 'rgba(255,246,222,1)';
    sole();
  });
}

function buildFootsteps() {
  const tex = makeFootprintTexture();
  const dir = new THREE.Vector3().subVectors(FOOT_END, FOOT_START);
  // Toe direction. The plane is laid flat by rotation.x = -PI/2, and with
  // Euler order 'XYZ' the Z rotation is applied FIRST, i.e. within the
  // texture's own plane, before it is tipped down. Working the two
  // rotations through together, a print's toe ends up pointing along
  // (-sin z, 0, -cos z) — so z = atan2(-dx, -dz) aims it down the path.
  // The previous -atan2(dx, dz) came from treating rotation.z as a plain
  // world-Y heading, which is why every print faced off to one side.
  const footAngle = Math.atan2(-dir.x, -dir.z);
  const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
  const prints = [];
  for (let i = 0; i < FOOT_COUNT; i++) {
    const t = (i + 0.5) / FOOT_COUNT;
    const p = new THREE.Vector3().lerpVectors(FOOT_START, FOOT_END, t);
    const onRight = i % 2 === 1;
    p.addScaledVector(side, onRight ? 0.15 : -0.15); // alternate left/right
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(0.17, 0.34),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false }),
    );
    m.rotation.x = -Math.PI / 2;
    // Toe-out. Nobody walks with both feet dead parallel to their heading —
    // each foot splays away from the body's centre line. Increasing z turns
    // the toe toward -side, so the right foot needs -SPLAY and the left
    // +SPLAY for both to point outward.
    m.rotation.z = footAngle + (onRight ? -FOOT_SPLAY : FOOT_SPLAY);
    m.position.set(p.x, FLOOR_TOP + 0.004, p.z);
    scene.add(m);
    prints.push(m);
  }
  return { prints, done: false };
}
state.footsteps = buildFootsteps();

// Travelling highlight (Piyush, 2026-12-27): a glow runs from the print
// nearest the visitor toward the plinth, each print lighting in turn and the
// ones it has passed decaying to a weaker gold. When the head reaches the
// plinth end the wave restarts from the visitor's current position, so the
// faded prints light up again.
const FOOT_WAVE_SPEED = 4.2; // prints per second the head advances
const FOOT_TAIL = 2.6;       // prints the glow trails behind the head
const FOOT_BASE = 0.20;      // faint shade for prints the head hasn't reached
let footWave = 0;

function updateFootsteps(dt) {
  const f = state.footsteps;
  if (!f || f.done) return;
  const distToEnd = Math.hypot(camera.position.x - FOOT_END.x, camera.position.z - FOOT_END.z);
  const arrived = distToEnd < FOOT_ARRIVE;

  // The trail always begins at whichever print the visitor is standing by,
  // so it re-anchors to them as they walk rather than to the entry door.
  let startIdx = 0, best = Infinity;
  f.prints.forEach((m, i) => {
    const d = Math.hypot(camera.position.x - m.position.x, camera.position.z - m.position.z);
    if (d < best) { best = d; startIdx = i; }
  });

  footWave += dt * FOOT_WAVE_SPEED;
  const span = Math.max(1, f.prints.length - startIdx);
  if (footWave > span + FOOT_TAIL) footWave = 0; // head reached the plinth: run it again
  const head = startIdx + footWave;

  let anyVisible = false;
  f.prints.forEach((m, i) => {
    let target;
    if (arrived || i < startIdx) {
      target = 0; // behind the visitor, or they've arrived
    } else {
      const behind = head - i;
      target = behind < 0 ? FOOT_BASE : FOOT_BASE + (1 - FOOT_BASE) * Math.exp(-behind / FOOT_TAIL);
    }
    m.material.opacity += (target - m.material.opacity) * Math.min(1, dt * 9);
    if (m.material.opacity > 0.01) anyVisible = true;
  });

  if (arrived && !anyVisible) {
    // One-time: dispose rather than hide, so it can never come back.
    f.prints.forEach(m => { scene.remove(m); m.geometry.dispose(); m.material.dispose(); });
    f.prints.length = 0;
    f.done = true;
  }
}

// ---------- intro overlay ----------
// Replaces the old permanent HUD card. Stays up until the visitor dismisses
// it with Okay (Piyush, 2026-12-27) — a 3s auto-dismiss wasn't long enough to
// read a control scheme. Landscape screens get the controls; phones get the
// rotate prompt instead.
function dismissIntro() {
  document.body.classList.remove('intro-visible');
  setTimeout(() => document.body.classList.remove('intro-showing'), 500);
}
function showIntro() {
  const isTouch = matchMedia('(pointer: coarse)').matches;
  const portrait = window.innerHeight > window.innerWidth;
  const tilt = isTouch && portrait;
  document.getElementById('intro-controls').style.display = tilt ? 'none' : '';
  document.getElementById('intro-tilt').style.display = tilt ? '' : 'none';
  document.body.classList.add('intro-showing');
  requestAnimationFrame(() => document.body.classList.add('intro-visible'));
}
document.getElementById('intro-skip').addEventListener('click', dismissIntro);

// ---------- exit gate: back to the parent site (Phase 11) ----------
// The reception-wall gate opens as the visitor walks up to it, and stepping
// through returns them to the main Emperia site.
//
// The room is served at /room/ under the parent site, in dev as well as
// production (see the site's vite.config.js), so the way back is simply the
// origin root — no port sniffing, no environment branch. It used to guess
// from location.port, which meant dev and production took different code
// paths and only one of them was ever tested.
//
// Returning lands below the hero rather than at the top of the page (Piyush,
// 2026-12-28): the visitor has already been through the hero to get here, so
// dropping them back at it would make them scroll the approach a second time
// — and the hero's scroll-to-enter would pull them straight back into the
// room. The hash is what the site keys off to disarm that trigger.
const PARENT_SITE_RETURN = '#ribbon';
const PARENT_SITE_URL = '/' + PARENT_SITE_RETURN;

const EXIT_OPEN_DIST = 3.4;   // doors start parting
const EXIT_SHUT_DIST = 4.2;   // and close again beyond this (hysteresis)
const EXIT_LEAVE_DIST = 1.5;  // close enough to count as stepping through
const EXIT_OPEN_DUR = 0.9;

let exitOpen = 0, exitOpening = false, exitLeaving = false;

function updateExitGate(dt) {
  const g = state.exitGate;
  if (!g || !g.doors.length) return;
  const dist = Math.hypot(camera.position.x - g.wallX, camera.position.z - g.gateZ);

  if (dist < EXIT_OPEN_DIST) exitOpening = true;
  else if (dist > EXIT_SHUT_DIST) exitOpening = false;

  const target = exitOpening ? 1 : 0;
  if (exitOpen !== target) {
    const step = dt / EXIT_OPEN_DUR;
    exitOpen = target > exitOpen ? Math.min(1, exitOpen + step) : Math.max(0, exitOpen - step);
    const e = smoothstep(exitOpen);
    g.doors.forEach(d => {
      d.panel.position.z = d.baseZ + d.slide * e;
      d.handle.position.z = d.handleBaseZ + d.slide * e;
      // Step onto the front track as it opens, so the leaf passes IN FRONT
      // of the static panel instead of ending up coplanar with it.
      d.panel.position.x = d.baseX + d.track * e;
      d.handle.position.x = d.handleBaseX + d.track * e;
    });
  }

  // The void only exists while the gate is parting — it fades in with the
  // doors and is switched off entirely when shut, so nothing dark shows
  // through the closed glass. Haze drifts slowly so it reads as air rather
  // than a flat painted panel.
  const voidAmt = smoothstep(exitOpen);
  g.voidPanes.forEach((v, i) => {
    v.mesh.visible = voidAmt > 0.01;
    if (!v.mesh.visible) return;
    v.mesh.material.opacity = v.full * voidAmt;
    // Layers drift at different rates so the smoke shears against itself.
    v.mesh.material.map.offset.y = (elapsed * (0.011 + i * 0.007)) % 1;
    v.mesh.material.map.offset.x = Math.sin(elapsed * 0.05 + i * 1.7) * 0.035;
  });

  // The light that actually crosses the threshold, tied to the same amount
  // so it arrives with the doors and leaves with them.
  if (g.fog) g.fog.update(voidAmt, elapsed);

  // Stepping through. Guarded so it can only fire once — a navigation
  // kicked off twice would race the fade.
  if (!exitLeaving && dist < EXIT_LEAVE_DIST && exitOpen > 0.6) {
    exitLeaving = true;
    const fade = document.getElementById('exit-fade');
    if (fade) fade.classList.add('visible');
    // Let the fade actually play before the page goes; the listener is a
    // belt-and-braces fallback in case the transition never fires.
    let gone = false;
    const go = () => { if (!gone) { gone = true; location.href = PARENT_SITE_URL; } };
    if (fade) fade.addEventListener('transitionend', go, { once: true });
    setTimeout(go, 1100);
  }
}

// ---------- animation loop ----------

const clock = new THREE.Clock();
let elapsed = 0;
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;
  updateNavigation(dt);
  updateCameraTransition(dt);
  updateUGV(dt);
  updateCoveGlow(elapsed);
  updateReceptionistGreeting(dt);
  updateReceptionistIdle(dt, elapsed);
  updatePlinthWelcome(dt);
  updateArmAnimation(dt);
  updatePartyEffects(dt);
  updateModeSequence(dt);
  updateTweens(dt);
  updateReceptionHandoff(dt);
  updateBrochure(dt);
  updateHoloGem(dt);
  updateFootsteps(dt);
  updateExitGate(dt);
  updatePersonBeams(dt);
  renderer.render(scene, camera);
}

// ---------- Sprint 3: grounding (shadow flags + contact decals) ----------
// Both run ONCE here, after every builder, rather than being set per-mesh at
// construction. 1000+ meshes are created across ~40 builders; tagging each
// call site would be unmaintainable and would miss anything added later,
// whereas one rule-driven sweep cannot drift out of step with the scene.

const FLOOR_TOP_Y = 0.025;

// Not every mesh should take part. Unlit materials (lens glass, screens, the
// sky) have no shading to darken, emissive strips are light sources rather
// than occluders, and transparent panes would cast a solid black slab.
function shadowEligible(m) {
  if (!m || m.isMeshBasicMaterial) return false;
  if (m.transparent && m.opacity < 0.92) return false;
  if (m.emissive && m.emissiveIntensity > 0.5 && m.emissive.getHex() !== 0) return false;
  return true;
}

// Size gate on CASTING only. Letting all ~1000 meshes cast would roughly
// double the scene's draw calls, since the shadow map is a second full pass
// over every caster — and the 4GB-phone budget is the binding constraint on
// this sprint. Fingers, eyes, screws and LED segments contribute nothing a
// viewer could identify, so only objects of real size cast. Receiving is
// free by comparison (no extra pass, just a lookup), so everything receives.
const SHADOW_CAST_MIN = 0.3;

function applyShadowFlags() {
  const box = new THREE.Box3(), size = new THREE.Vector3();
  let casters = 0, receivers = 0;
  scene.traverse(o => {
    if (!o.isMesh || o === state.skyMesh || !shadowEligible(o.material)) return;
    o.receiveShadow = true; receivers++;
    box.setFromObject(o); box.getSize(size);
    if (Math.max(size.x, size.y, size.z) >= SHADOW_CAST_MIN) { o.castShadow = true; casters++; }
  });
  return { casters, receivers };
}

// Contact shadows, which do a different job from the shadow map and are not
// redundant with it: they are lighting-independent, so they still ground
// everything at night when the sun is at 0.05 and its shadow map contributes
// nothing visible. Every decal merges into ONE geometry sharing one radial
// texture, so the whole room's grounding costs a single draw call.
function buildContactShadows() {
  const tex = makeTexture(128, 128, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(0,0,0,0.5)');
    g.addColorStop(0.5, 'rgba(0,0,0,0.26)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });

  const box = new THREE.Box3(), size = new THREE.Vector3(), centre = new THREE.Vector3();
  const quads = [];
  scene.traverse(o => {
    if (!o.isMesh || o.visible === false || o === state.skyMesh) return;
    if (!shadowEligible(o.material)) return;
    box.setFromObject(o); box.getSize(size); box.getCenter(centre);
    const foot = Math.max(size.x, size.z);
    // Standing on the floor, and neither a detail nor a wall/floor slab.
    if (box.min.y > FLOOR_TOP_Y + 0.3 || box.min.y < -0.2) return;
    if (foot < 0.25 || foot > 8) return;
    const w = Math.min(size.x * 1.45 + 0.12, 9), d = Math.min(size.z * 1.45 + 0.12, 9);
    const q = new THREE.PlaneGeometry(w, d);
    q.rotateX(-Math.PI / 2);
    q.translate(centre.x, FLOOR_TOP_Y + 0.004, centre.z);
    quads.push(q);
  });
  if (!quads.length) return 0;

  const mesh = new THREE.Mesh(mergeGeos(quads), new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthWrite: false,
  }));
  // Drawn after the floor so it darkens it, and never writes depth, so it
  // cannot occlude the furniture standing in it.
  mesh.renderOrder = 1;
  // Opted out of raycasting entirely. It is one merged plane covering most
  // of the floor, so otherwise it would sit in front of anything at floor
  // level and swallow its clicks — the same class of bug as the hidden
  // panels blocking the RetroHub buttons.
  mesh.raycast = () => {};
  scene.add(mesh);
  return quads.length;
}

// MANDATORY before either pass. Both measure world bounding boxes, and
// nothing has rendered at this point, so every group's matrixWorld is still
// identity — object positions set via group.position had not been baked down
// yet. Without this, meshes inside groups measured at their LOCAL coords:
// a dozen decals collapsed onto the origin and the gate pots got none at all.
scene.updateMatrixWorld(true);
applyShadowFlags();
buildContactShadows();

// buildControlPanelScreen() painted the back screen blank, since it runs
// during buildPlinth() — well before appliances/PLINTH_TOGGLES/PLINTH_MODES
// are declared. Paint the real initial state now that everything is.
redrawControlPanel();
renderer.render(scene, camera);
const loadingEl = document.getElementById('loading');
if (loadingEl) {
  loadingEl.style.opacity = '0';
  setTimeout(() => loadingEl.remove(), 450);
}

// Intro runs once the loading screen has cleared, so it isn't revealed
// behind a black panel.
setTimeout(showIntro, 450);

animate();
