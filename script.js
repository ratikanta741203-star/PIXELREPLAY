/* ==========================================================================
   PixelReplay — script.js  (Part 9: final UI/UX polish)
   Vanilla ES6+, no dependencies. Everything lives inside one IIFE so the
   page has no global variables.

   Architecture
   ------------
   CONFIG          Shared constants, tool definitions and the colour palette.
   Emitter         Tiny event system so modules stay decoupled.
   StorageService  The only code that touches LocalStorage.
   HistoryManager  Branching undo/redo made of complete canvas snapshots (cap 100).
   DrawingEventLog What was drawn, stroke by stroke, kept apart from the snapshots.
   TimeLapseEngine Stroke-by-stroke animated reconstruction on a separate replay grid.
   Exporter        Turns the pixel array into a downloadable PNG.
   Toast           Short status messages.
   PixelGrid       The 16x16 DOM grid and drawing engine: pencil, eraser, bucket, eyedropper.
   App             Wires the grid and time-lapse engine to the interface.
   ========================================================================== */

'use strict';

(() => {

  /* ------------------------------------------------------------------------
     Config
     ------------------------------------------------------------------------ */
  const CONFIG = Object.freeze({
    GRID_SIZE: 16,
    STORAGE_KEY: 'pixelreplay:v1:session',
    PROJECTS_KEY: 'pixelreplay:v1:projects',
    STORAGE_VERSION: 1,
    DEFAULT_TOOL: 'pencil',
    DEFAULT_COLOR: '#00FF66',
    DEFAULT_PROJECT_NAME: 'Untitled Pixel Art',
    PROJECT_NAME_MAX: 40,
    HISTORY_LIMIT: 100,
    CLEAR_CONFIRM_MS: 3000,
    TOAST_MS: 2200,
    REPLAY_SPEEDS: Object.freeze([0.5, 1, 2, 4]),
    DEFAULT_REPLAY_SPEED: 1,
    ZOOM_STEPS: Object.freeze([25, 50, 75, 100, 150, 200, 300, 400, 600, 800]),
    MIN_ZOOM: 25,
    MAX_ZOOM: 800,
    DEFAULT_ZOOM: 100,
    SYMMETRY_MODES: Object.freeze(['none', 'horizontal', 'vertical', 'four-way']),
    SYMMETRY_LABELS: Object.freeze({
      none: 'Off',
      horizontal: 'Horizontal',
      vertical: 'Vertical',
      'four-way': '4-Way',
    }),

    DEFAULT_SETTINGS: Object.freeze({ showGrid: true, tilt: true, autosave: true }),

    TOOLS: Object.freeze({
      pencil:       { name: 'Pencil',           hint: 'Click or drag to paint. Right-click restores black.' },
      eraser:       { name: 'Eraser',           hint: 'Click or drag to restore pixels to black.' },
      bucket:       { name: 'Bucket fill',      hint: 'Click a pixel to fill the connected area with the active colour.' },
      eyedropper:   { name: 'Eyedropper',       hint: 'Click any pixel to pick up its colour.' },
      line:         { name: 'Straight line',    hint: 'Click and drag from start to end pixel to draw a straight line.' },
      rect:         { name: 'Rectangle',        hint: 'Click and drag to draw a pixel rectangle outline.' },
      'rect-fill':  { name: 'Filled rectangle', hint: 'Click and drag to draw a filled pixel rectangle.' },
      circle:       { name: 'Circle',           hint: 'Click centre and drag outward to draw a pixel circle.' },
      'circle-fill':{ name: 'Filled circle',    hint: 'Click centre and drag outward to draw a filled pixel circle.' },
      pattern:      { name: 'Pattern',          hint: 'Click or drag to paint a diagonal pixel stripe pattern.' },
      checker:      { name: 'Checkerboard',     hint: 'Click or drag to paint a 1×1 checkerboard pattern.' },
      dither:       { name: 'Pixel dither',     hint: 'Click or drag to apply 4×4 Bayer ordered pixel dithering.' },
      pan:          { name: 'Pan canvas',       hint: 'Drag to pan the zoomed canvas (or middle-drag with any tool).' },
    }),

    /* Shades of white, grey, black, and green ordered from lighter to darker. */
    PALETTE: Object.freeze([
      // White -> Black (lighter to darker)
      { name: 'Pure White',     hex: '#FFFFFF', key: '1' },
      { name: 'Light Grey',     hex: '#D8DCD9' },
      { name: 'Medium Grey',    hex: '#9BA39E' },
      { name: 'Dark Grey',      hex: '#5A625D' },
      { name: 'Charcoal',       hex: '#262B28' },
      { name: 'Pure Black',     hex: '#000000', key: '3' },
      // Light -> Mid Greens (lighter to darker)
      { name: 'Mint Glow',      hex: '#CCFFE0' },
      { name: 'Pastel Green',   hex: '#80FFB3' },
      { name: 'Lime Mint',      hex: '#40FF8C' },
      { name: 'Neon Green',     hex: '#00FF66', key: '2' },
      { name: 'Emerald',        hex: '#00CC52' },
      { name: 'Jade',           hex: '#00993D' },
      // Deep -> Darkest Greens (lighter to darker)
      { name: 'Leaf Green',     hex: '#22B55A' },
      { name: 'Moss',           hex: '#1E7A42' },
      { name: 'Forest',         hex: '#006629' },
      { name: 'Pine',           hex: '#00441B' },
      { name: 'Deep Moss',      hex: '#0D2B18' },
      { name: 'Midnight Green', hex: '#04140A' },
    ]),

    SAVE_LABELS: Object.freeze({
      saved: 'Saved',
      dirty: 'Unsaved changes',
      error: 'Not saved',
    }),
  });

  const COLOR_NAMES = Object.freeze(
    Object.fromEntries(CONFIG.PALETTE.map((c) => [c.hex, c.name]))
  );
  const HEX_COLOR = /^#[0-9A-F]{6}$/i;
  const EMPTY_COLOR = '#000000'; // every cell starts black

  const colorLabel = (hex) => COLOR_NAMES[hex] ?? hex;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const formatTime = (ms) => {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  };

  const PALETTE_HEXES = CONFIG.PALETTE.map((c) => c.hex);
  const LEGACY_PALETTE = ['#FFFFFF', '#00FF66', '#000000'];

  const SHAPE_TOOLS = new Set(['line', 'rect', 'rect-fill', 'circle', 'circle-fill']);
  const PATTERN_TOOLS = new Set(['pattern', 'checker', 'dither']);
  const BAYER_4X4 = Object.freeze([
    [0, 8, 2, 10],
    [12, 4, 14, 6],
    [3, 11, 1, 9],
    [15, 7, 13, 5],
  ]);

  const hexToRgb = (hex) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];

  /** Map any stored colour onto the closest colour in the palette. */
  const snapToPalette = (value) => {
    if (!value || typeof value !== 'string' || !HEX_COLOR.test(value)) return EMPTY_COLOR;
    const hex = value.toUpperCase();
    if (PALETTE_HEXES.includes(hex)) return hex;
    const [r, g, b] = hexToRgb(hex);
    let best = EMPTY_COLOR;
    let bestDist = Infinity;
    for (const candidate of PALETTE_HEXES) {
      const [cr, cg, cb] = hexToRgb(candidate);
      const dist = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
      if (dist < bestDist) {
        bestDist = dist;
        best = candidate;
      }
    }
    return best;
  };

  /** Compact text form of a snapshot (base-36 palette index per pixel) for LocalStorage. */
  const encodeSnapshot = (pixels) =>
    `v2:${pixels.map((c) => Math.max(0, PALETTE_HEXES.indexOf(c)).toString(36)).join('')}`;

  const decodeSnapshot = (text, length) => {
    if (typeof text !== 'string') return null;
    if (text.startsWith('v2:')) {
      const body = text.slice(3);
      if (body.length !== length) return null;
      const pixels = [...body].map((ch) => PALETTE_HEXES[parseInt(ch, 36)]);
      return pixels.every(Boolean) ? pixels : null;
    }
    if (text.length !== length || !/^\d+$/.test(text)) return null;
    const pixels = [...text].map((digit) => LEGACY_PALETTE[Number(digit)]);
    return pixels.every(Boolean) ? pixels : null;
  };

  const emptyCanvas = (length) => new Array(length).fill(EMPTY_COLOR);
  const makeProjectId = () => `proj_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const TEMPLATE_LEGEND = Object.freeze({
    '.': '#000000',
    'W': '#FFFFFF',
    'G': '#00FF66',
  });

  const TEMPLATE_CATEGORIES = Object.freeze([
    'Love & Emotions',
    'Nature & Environment',
    'Animals',
    'Gaming & Technology',
    'Indian & Odisha Culture',
    'Symbols & Objects',
  ]);

  const parseTemplate = (rows) => {
    const pixels = [];
    for (let r = 0; r < CONFIG.GRID_SIZE; r += 1) {
      const row = rows[r] ?? '';
      for (let c = 0; c < CONFIG.GRID_SIZE; c += 1) {
        pixels.push(TEMPLATE_LEGEND[row[c]] ?? EMPTY_COLOR);
      }
    }
    return Object.freeze(pixels);
  };

  const makeTpl = (id, name, category, rows) => Object.freeze({
    id,
    name,
    category,
    pixels: parseTemplate(rows),
  });

  const TEMPLATES = Object.freeze([
    // ===== CATEGORY 1: LOVE & EMOTIONS (1-10) =====
    makeTpl('heart', 'Heart', 'Love & Emotions', [
      '................',
      '................',
      '...GGGG..GGGG...',
      '..GWWWWGGWWGGG..',
      '.GWGGGGGGGGGGGG.',
      '.GWGGGGGGGGGGGG.',
      '.GGGGGGGGGGGGGG.',
      '.GGGGGGGGGGGGGG.',
      '..GGGGGGGGGGGG..',
      '...GGGGGGGGGG...',
      '....GGGGGGGG....',
      '.....GGGGGG.....',
      '......GGGG......',
      '.......GG.......',
      '................',
      '................',
    ]),
    makeTpl('broken-heart', 'Broken Heart', 'Love & Emotions', [
      '................',
      '................',
      '...GGGG..GGGG...',
      '..GGGG.GG.GGGG..',
      '.GGGGGG..GGGGGG.',
      '.GGGGGW..WGGGGG.',
      '.GGGGWW..GGGGGG.',
      '..GGGG.WW.GGGG..',
      '...GGG.WW.GGG...',
      '....GGW..WGG....',
      '.....GG..GG.....',
      '......G..G......',
      '......G..G......',
      '................',
      '................',
      '................',
    ]),
    makeTpl('smile', 'Smile', 'Love & Emotions', [
      '................',
      '.....GGGGGG.....',
      '...GGGGGGGGGG...',
      '..GGGGGGGGGGGG..',
      '..GGGWWGGWWGGG..',
      '.GGGGWWGGWWGGGG.',
      '.GGGGGGGGGGGGGG.',
      '.GGGGGGGGGGGGGG.',
      '.GGGGGGGGGGGGGG.',
      '.GGGWGWWWWGWGGG.',
      '.GGGGWWWWWWGGGG.',
      '..GGGGGGGGGGGG..',
      '..GGGGGGGGGGGG..',
      '...GGGGGGGGGG...',
      '.....GGGGGG.....',
      '................',
    ]),
    makeTpl('crying-face', 'Crying Face', 'Love & Emotions', [
      '................',
      '.....GGGGGG.....',
      '...GGGGGGGGGG...',
      '..GGGGGGGGGGGG..',
      '..GGG..GG..GGG..',
      '.GGGGWWGGWWGGGG.',
      '.GGGGWWGGWWGGGG.',
      '.GGGGWWGGWWGGGG.',
      '.GGGGGGGGGGGGGG.',
      '.GGGGWWWWWWGGGG.',
      '.GGGWGWWWWGWGGG.',
      '..GGGGGGGGGGGG..',
      '..GGGGGGGGGGGG..',
      '...GGGGGGGGGG...',
      '.....GGGGGG.....',
      '................',
    ]),
    makeTpl('love-couple', 'Love Couple', 'Love & Emotions', [
      '......GGGG......',
      '.....GWWWWG.....',
      '......GGGG......',
      '..WW........GG..',
      '.WWWW......GGGG.',
      '.WWWW......GGGG.',
      '..WW........GG..',
      '.WWWW......GGGG.',
      'WWWWWW....GGGGGG',
      'WWWWWW....GGGGGG',
      'WWWWWW....GGGGGG',
      '.WWWW......GGGG.',
      '.W..W......G..G.',
      '.W..W......G..G.',
      '.W..W......G..G.',
      '................',
    ]),
    makeTpl('rose', 'Rose', 'Love & Emotions', [
      '................',
      '......GGGG......',
      '....GGWWWWGG....',
      '...GWWGGGGWWG...',
      '...GWGGGGGGWG...',
      '....GGGGGGGG....',
      '.....GGGGGG.....',
      '.......GG.......',
      '.....GGGG.......',
      '....GGG.GG......',
      '.......GG.GGG...',
      '.......GGGGG....',
      '.......GG.......',
      '.......GG.......',
      '.......GG.......',
      '................',
    ]),
    makeTpl('diamond', 'Diamond', 'Love & Emotions', [
      '................',
      '.....WWWWWW.....',
      '....WGGGGGGW....',
      '...WGGGGGGGGW...',
      '..WGGGGGGGGGGW..',
      '..WWWWWWWWWWWW..',
      '...GGGGGGGGGG...',
      '....GGGGGGGG....',
      '.....GGGGGG.....',
      '......GGGG......',
      '.......GG.......',
      '................',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('angel-wings', 'Angel Wings', 'Love & Emotions', [
      '................',
      '.WWW........WWW.',
      '.WWWW......WWWW.',
      '.WWWWW....WWWWW.',
      '..WWWW.GG.WWWW..',
      '..WWWWGGGGWWWW..',
      '...WWWGGGGWWW...',
      '...WWWWGGWWWW...',
      '....WWWWWWWW....',
      '....WWW..WWW....',
      '.....WW..WW.....',
      '.....W....W.....',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('heart-star', 'Heart Star', 'Love & Emotions', [
      '.......WW.......',
      '......WWWW......',
      '..GGGGWWWWGGGG..',
      '.GGGGGGGGGGGGGG.',
      '.GGGGGWWWWGGGGG.',
      '..GGGWWWWWWGGG..',
      '...GGWWWWWWGG...',
      '....GGWWWWGG....',
      '.....GGGGGG.....',
      '....GG....GG....',
      '...GG......GG...',
      '..W..........W..',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('moon-love', 'Moon Love', 'Love & Emotions', [
      '................',
      '.....WWWWWW.....',
      '...WWWWWWWWWW...',
      '..WWWWWW........',
      '.WWWWW...GG.GG..',
      '.WWWW...GGGGGGG.',
      '.WWWW...GGGGGGG.',
      '.WWWW....GGGGG..',
      '.WWWWW....GGG...',
      '..WWWWWW...G....',
      '...WWWWWWWWWW...',
      '.....WWWWWW.....',
      '................',
      '................',
      '................',
      '................',
    ]),

    // ===== CATEGORY 2: NATURE & ENVIRONMENT (11-20) =====
    makeTpl('tree', 'Tree', 'Nature & Environment', [
      '.......GG.......',
      '......GGGG......',
      '.....GGGGGG.....',
      '....GGGGGGGG....',
      '......GGGG......',
      '....GGGGGGGG....',
      '...GGGGGGGGGG...',
      '..GGGGGGGGGGGG..',
      '.....GGGGGG.....',
      '...GGGGGGGGGG...',
      '..GGGGGGGGGGGG..',
      '.GGGGGGGGGGGGGG.',
      '.......WW.......',
      '.......WW.......',
      '......WWWW......',
      '................',
    ]),
    makeTpl('cactus', 'Cactus', 'Nature & Environment', [
      '.......GG.......',
      '......GGGG......',
      '..GG..GGGG......',
      '.GGGG.GGGG..GG..',
      '.GGGG.GGGG.GGGG.',
      '.GGGG.GGGG.GGGG.',
      '..GGGGGGGG.GGGG.',
      '...GGGGGGGGGGG..',
      '......GGGG......',
      '......GGGG......',
      '......GGGG......',
      '......GGGG......',
      '.....WWWWWW.....',
      '....WWWWWWWW....',
      '....WWWWWWWW....',
      '................',
    ]),
    makeTpl('flower', 'Flower', 'Nature & Environment', [
      '................',
      '.....WW..WW.....',
      '....WWWWWWWW....',
      '...WWWWGGWWWW...',
      '...WWWGGGGWWW...',
      '....WWWWWWWW....',
      '.....WW..WW.....',
      '.......GG.......',
      '....GG.GG.......',
      '.....GGGG.GG....',
      '.......GGGG.....',
      '.......GG.......',
      '.......GG.......',
      '.......GG.......',
      '......GGGG......',
      '................',
    ]),
    makeTpl('mushroom', 'Mushroom', 'Nature & Environment', [
      '................',
      '.....GGGGGG.....',
      '...GGGGWWGGGG...',
      '..GGWWGGGGWWGG..',
      '.GGGGGGGGGGGGGG.',
      '.GGGWGGGGGGWGGG.',
      '.GGGGGGGGGGGGGG.',
      '..GGGGGGGGGGGG..',
      '.....WWWWWW.....',
      '.....WWWWWW.....',
      '.....WWWWWW.....',
      '.....WWWWWW.....',
      '.....WWWWWW.....',
      '....WWWWWWWW....',
      '................',
      '................',
    ]),
    makeTpl('mountain', 'Mountain', 'Nature & Environment', [
      '................',
      '................',
      '.......WW.......',
      '......WWWW......',
      '.....WWWWWW.....',
      '....WWGGGGWW....',
      '...GGGGGGGGGG...',
      '..GGGGGGGGGGGG..',
      '.GGGGGGGGGGGGGG.',
      'GGGGGGGGGGGGGGGG',
      'GGGGGGGGGGGGGGGG',
      'GGGGGGGGGGGGGGGG',
      'WWWWWWWWWWWWWWWW',
      '................',
      '................',
      '................',
    ]),
    makeTpl('sun', 'Sun', 'Nature & Environment', [
      '.......WW.......',
      '..W....WW....W..',
      '...W..GGGG..W...',
      '....GGGGGGGG....',
      '...GGGGGGGGGG...',
      '..GGGGGGGGGGGG..',
      'WWGGGGGGGGGGGGWW',
      'WWGGGGGGGGGGGGWW',
      '..GGGGGGGGGGGG..',
      '...GGGGGGGGGG...',
      '....GGGGGGGG....',
      '...W..GGGG..W...',
      '..W....WW....W..',
      '.......WW.......',
      '................',
      '................',
    ]),
    makeTpl('cloud', 'Cloud', 'Nature & Environment', [
      '................',
      '................',
      '................',
      '.....WWWWWW.....',
      '....WWWWWWWW....',
      '..WWWWWWWWWWWW..',
      '.WWWWWWWWWWWWWW.',
      'WWWWWWWWWWWWWWWW',
      'WWWWWWWWWWWWWWWW',
      '.WWWWWWWWWWWWWW.',
      '................',
      '...G...G...G....',
      '..G...G...G.....',
      '................',
      '................',
      '................',
    ]),
    makeTpl('lightning', 'Lightning', 'Nature & Environment', [
      '................',
      '........WWWW....',
      '.......WWGW.....',
      '......WWGW......',
      '.....WGGW.......',
      '....WGGGW.......',
      '...WGGGGGGGGW...',
      '..WGGGGGGGGW....',
      '......WGGGW.....',
      '.....WGGGW......',
      '....WGGGW.......',
      '...WGGW.........',
      '..WGGW..........',
      '..WW............',
      '................',
      '................',
    ]),
    makeTpl('leaf', 'Leaf', 'Nature & Environment', [
      '................',
      '...........GGG..',
      '.........GGGGGG.',
      '.......GGGGWGGG.',
      '......GGGGWGGGG.',
      '.....GGGGWGGGG..',
      '....GGGGWGGGG...',
      '...GGGGWGGGG....',
      '...GGGWGGGG.....',
      '..GGGWGGGG......',
      '..GGGGGGG.......',
      '...WGGG.........',
      '..WW............',
      '.W..............',
      '................',
      '................',
    ]),
    makeTpl('water-drop', 'Water Drop', 'Nature & Environment', [
      '.......WW.......',
      '.......WW.......',
      '......GGGG......',
      '.....GGGGGG.....',
      '....GGWWGGGG....',
      '...GGWWGGGGGG...',
      '..GGWGGGGGGGGG..',
      '..GGGGGGGGGGGG..',
      '..GGGGGGGGGGGG..',
      '..GGGGGGGGGGGG..',
      '...GGGGGGGGGG...',
      '....GGGGGGGG....',
      '.....GGGGGG.....',
      '................',
      '................',
      '................',
    ]),

    // ===== CATEGORY 3: ANIMALS (21-30) =====
    makeTpl('panda', 'Panda', 'Animals', [
      '..GG........GG..',
      '.GGGG......GGGG.',
      '.GGGGWWWWWWGGGG.',
      '..WWWWWWWWWWWW..',
      '.WWWWWWWWWWWWWW.',
      '.WWGGGWWWWGGGWW.',
      '.WWG.GWWWWG.GWW.',
      '.WWGGGWWWWGGGWW.',
      '.WWWWWWGGWWWWWW.',
      '..WWWWGGGGWWWW..',
      '...WWWWWWWWWW...',
      '..GGGGWWWWGGGG..',
      '..GGGGWWWWGGGG..',
      '...GG......GG...',
      '................',
      '................',
    ]),
    makeTpl('cat', 'Cat', 'Animals', [
      '..W..........W..',
      '.WWW........WWW.',
      '.WWWW......WWWW.',
      '.WWWWWWWWWWWWWW.',
      '.WWGGGWWWWGGGWW.',
      '.WWG.GWWWWG.GWW.',
      '.WWWWWWWWWWWWWW.',
      '..WWWWWGGWWWWW..',
      '..WWWWWWWWWWWW..',
      '...WWWWWWWWWW...',
      '...WWWWWWWWWW...',
      '...WWWWWWWWWW.W.',
      '...WW..WW..WW.W.',
      '...WW..WW..WWWW.',
      '................',
      '................',
    ]),
    makeTpl('dog', 'Dog', 'Animals', [
      '................',
      '..GGG......GGG..',
      '.GGGGWWWWWWGGGG.',
      '.GGGGWWWWWWGGGG.',
      '.GGGWWGWWGWWGGG.',
      '.GGGWWWWWWWWGGG.',
      '..GWWWWGGWWWWG..',
      '....WWWGGWWW....',
      '....GGGGGGGG....',
      '....WWWWWWWW....',
      '....WWWWWWWW....',
      '....WWWWWWWW.W..',
      '....WW....WW.W..',
      '....WW....WWWW..',
      '................',
      '................',
    ]),
    makeTpl('butterfly', 'Butterfly', 'Animals', [
      '....W......W....',
      '.GGGG......GGGG.',
      'GGGGGG.WW.GGGGGG',
      'GGWWGGWWWWGGWWGG',
      'GGWWGGGGGGGGWWGG',
      '.GGGGGGGGGGGGGG.',
      '..GGGGWWWWGGGG..',
      '...GGGWWWWGGG...',
      '..GGGGWWWWGGGG..',
      '.GGWWGWWWWGWWGG.',
      '.GGGGGGGGGGGGGG.',
      '..GGGG....GGGG..',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('penguin', 'Penguin', 'Animals', [
      '................',
      '.....GGGGGG.....',
      '....GGGGGGGG....',
      '...GGWGGGGWGG...',
      '...GGWGWWGWGG...',
      '...GGGGGGGGGG...',
      '...GGWWWWWWGG...',
      '..GGGWWWWWWGGG..',
      '..GGGWWWWWWGGG..',
      '..GGGWWWWWWGGG..',
      '...GGWWWWWWGG...',
      '...GGGGGGGGGG...',
      '....GG....GG....',
      '...GGG....GGG...',
      '................',
      '................',
    ]),
    makeTpl('snake', 'Snake', 'Animals', [
      '................',
      '....GGGGGG......',
      '...GGGGWGGG.....',
      '...GGGGGGGGWW...',
      '...GGGGGG.......',
      '....GGGGGG......',
      '.......GGGG.....',
      '........GGGG....',
      '.......GGGG.....',
      '....GGGGGG......',
      '...GGGG.........',
      '...GGGG.........',
      '....GGGGGGGG....',
      '.......GGGGGGG..',
      '................',
      '................',
    ]),
    makeTpl('fish', 'Fish', 'Animals', [
      '................',
      '................',
      '......GGGG......',
      '....GGGGGGGG....',
      '.W..GGGGWGGGG...',
      'WW.GGGGGGGGGGG..',
      'WWWGGGGGGGGGGGG.',
      'WWWGGGGGGGGGGGG.',
      'WW.GGGGGGGGGGG..',
      '.W..GGGGGGGGGG..',
      '....GGGGGGGG....',
      '......GGGG......',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('frog', 'Frog', 'Animals', [
      '................',
      '...GGG....GGG...',
      '..GWGWG..GWGWG..',
      '..GGGGG..GGGGG..',
      '..GGGGGGGGGGGG..',
      '.GGGGGGGGGGGGGG.',
      '.GGGGWWWWWWGGGG.',
      '.GGGGGGGGGGGGGG.',
      '..GGGGGGGGGGGG..',
      '..GGGGWWWWGGGG..',
      '.GGGG.WWWW.GGGG.',
      '.GGG..WWWW..GGG.',
      'GGG..........GGG',
      '................',
      '................',
      '................',
    ]),
    makeTpl('owl', 'Owl', 'Animals', [
      '..W..........W..',
      '...GGGGGGGGGG...',
      '..GGGGGGGGGGGG..',
      '..GGWWGGGGWWGG..',
      '..GGW.GGGG.WGG..',
      '..GGWWGWWGWWGG..',
      '...GGGGWWGGGG...',
      '..GGGGWWWWGGGG..',
      '..GGGWWGGWWGGG..',
      '..GGGWWGGWWGGG..',
      '...GGWWWWWWGG...',
      '....GGGGGGGG....',
      '.....W....W.....',
      '....WWW..WWW....',
      '................',
      '................',
    ]),
    makeTpl('turtle', 'Turtle', 'Animals', [
      '................',
      '................',
      '.....GGGGGG.....',
      '...GGWGGGGWGG...',
      '..GGGGWGGWGGGG..',
      '..GGGWWWWWWGGG..',
      '.GGGGGGGGGGGGGG.',
      '.WWWWWWWWWWWWWW.',
      '..GG........GG..',
      '..GG........GG..',
      '................',
      '............WWW.',
      '...........WWGW.',
      '...........WWWW.',
      '................',
      '................',
    ]),

    // ===== CATEGORY 4: GAMING & TECHNOLOGY (31-40) =====
    makeTpl('space-invader', 'Space Invader', 'Gaming & Technology', [
      '................',
      '................',
      '...G........G...',
      '....G......G....',
      '...GGGGGGGGGG...',
      '..GG.GGGGGG.GG..',
      '.GGGGGGGGGGGGGG.',
      '.G.GGGGGGGGGG.G.',
      '.G.G........G.G.',
      '....GG....GG....',
      '................',
      '................',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('game-controller', 'Game Controller', 'Gaming & Technology', [
      '................',
      '.......WW.......',
      '.......WW.......',
      '..WWWWWWWWWWWW..',
      '.WWWWWWWWWWWWWW.',
      '.WWGWWWWWWWWGWW.',
      '.WGGGWW..WWGGGW.',
      '.WWGWWWWWWWWGWW.',
      '.WWWWWW..WWWWWW.',
      '.WWWW......WWWW.',
      '.WWW........WWW.',
      '..W..........W..',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('computer', 'Computer', 'Gaming & Technology', [
      '................',
      '.WWWWWWWWWWWWWW.',
      '.WGGGGGGGGGGGGW.',
      '.WGWWGGGGGGGGGW.',
      '.WGGGGGGGGGGGGW.',
      '.WGWWWWGGGGGGGW.',
      '.WGGGGGGGGGGGGW.',
      '.WWWWWWWWWWWWWW.',
      '......WWWW......',
      '.....WWWWWW.....',
      '..WWWWWWWWWWWW..',
      '.W.W.W.W.W.W.WW.',
      '.WWWWWWWWWWWWWW.',
      '................',
      '................',
      '................',
    ]),
    makeTpl('robot', 'Robot', 'Gaming & Technology', [
      '.......GG.......',
      '.......WW.......',
      '...WWWWWWWWWW...',
      '...WGGGGGGGGW...',
      '...WGWWGGWWGW...',
      '...WGGGGGGGGW...',
      '...WWWWWWWWWW...',
      '......WWWW......',
      '..WWWWWWWWWWWW..',
      '.WWGGGGGGGGGGWW.',
      '.WWGGGGGGGGGGWW.',
      '..WWWWWWWWWWWW..',
      '....WW....WW....',
      '....WW....WW....',
      '...WWW....WWW...',
      '................',
    ]),
    makeTpl('alien', 'Alien', 'Gaming & Technology', [
      '.....GGGGGG.....',
      '...GGGGGGGGGG...',
      '..GGGGGGGGGGGG..',
      '.GGGGGGGGGGGGGG.',
      '.GG...GGGG...GG.',
      '.GG.W.GGGG.W.GG.',
      '.GG...GGGG...GG.',
      '..GGGGGGGGGGGG..',
      '...GGGGGGGGGG...',
      '....GGG..GGG....',
      '....GGGGGGGG....',
      '.....GGGGGG.....',
      '....GG....GG....',
      '...GG......GG...',
      '................',
      '................',
    ]),
    makeTpl('sword', 'Sword', 'Gaming & Technology', [
      '.............WW.',
      '............WWGW',
      '...........WWGW.',
      '..........WWGW..',
      '.........WWGW...',
      '........WWGW....',
      '.......WWGW.....',
      '......WWGW......',
      '...W.WWGW.......',
      '....WWGW........',
      '...WWWW.........',
      '..WW.W..........',
      '.WW.............',
      'WW..............',
      '................',
      '................',
    ]),
    makeTpl('potion', 'Potion', 'Gaming & Technology', [
      '......WWWW......',
      '......WWWW......',
      '.......WW.......',
      '......WWWW......',
      '.....W....W.....',
      '....W......W....',
      '...WGGGGGGGGW...',
      '..WGGGGWWGGGGW..',
      '..WGGGGWWGGGGW..',
      '..WGGGGGGGGGGW..',
      '..WGGGGGGGGGGW..',
      '...WGGGGGGGGW...',
      '....WWWWWWWW....',
      '................',
      '................',
      '................',
    ]),
    makeTpl('treasure-chest', 'Treasure Chest', 'Gaming & Technology', [
      '................',
      '................',
      '..WWWWWWWWWWWW..',
      '.WGGGGGGGGGGGGW.',
      '.WGGGGGGGGGGGGW.',
      '.WWWWWWGGWWWWWW.',
      '.W....GGGG....W.',
      '.WWWWWWGGWWWWWW.',
      '.WGGGGGGGGGGGGW.',
      '.WGGGGGGGGGGGGW.',
      '.WGGGGGGGGGGGGW.',
      '.WWWWWWWWWWWWWW.',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('skull', 'Skull', 'Gaming & Technology', [
      '................',
      '....WWWWWWWW....',
      '...WWWWWWWWWW...',
      '..WWWWWWWWWWWW..',
      '..WWWWWWWWWWWW..',
      '..WW...WW...WW..',
      '..WW.G.WW.G.WW..',
      '..WW...WW...WW..',
      '...WWWW..WWWW...',
      '....WWWWWWWW....',
      '....W.W..W.W....',
      '....W.W..W.W....',
      '.....WWWWWW.....',
      '................',
      '................',
      '................',
    ]),
    makeTpl('rocket', 'Rocket', 'Gaming & Technology', [
      '.......WW.......',
      '......WWWW......',
      '.....WWWWWW.....',
      '.....WWGGWW.....',
      '....WWWGGWWW....',
      '....WWWWWWWW....',
      '....WWWWWWWW....',
      '...WWWWWWWWWW...',
      '..WW.WWWWWW.WW..',
      '.WW..WWWWWW..WW.',
      '.....WWWWWW.....',
      '......GGGG......',
      '.....GGGGGG.....',
      '......GGGG......',
      '.......GG.......',
      '................',
    ]),

    // ===== CATEGORY 5: INDIAN & ODISHA CULTURE (41-50) =====
    makeTpl('diya', 'Diya', 'Indian & Odisha Culture', [
      '.......WW.......',
      '......WWWW......',
      '......WGGW......',
      '.....GGGGGG.....',
      '.....GGGGGG.....',
      '......GGGG......',
      '.......WW.......',
      '.WWWWWWWWWWWWWW.',
      '..WWWWWWWWWWWW..',
      '...WWGGGGGGWW...',
      '....WWWWWWWW....',
      '.....WWWWWW.....',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('lotus', 'Lotus', 'Indian & Odisha Culture', [
      '.......WW.......',
      '......WWWW......',
      '....WWWWWWWW....',
      '..WW.WWWWWW.WW..',
      '.WWW.WWWWWW.WWW.',
      '.WWWWWWWWWWWWWW.',
      '..WWWWWWWWWWWW..',
      '...WWWWWWWWWW...',
      '....WWWWWWWW....',
      '..GGGGGGGGGGGG..',
      '...GGGGGGGGGG...',
      '.......GG.......',
      '.......GG.......',
      '................',
      '................',
      '................',
    ]),
    makeTpl('temple', 'Temple', 'Indian & Odisha Culture', [
      '.......GG.......',
      '.......WW.......',
      '......WWWW......',
      '.....WWWWWW.....',
      '....WWWWWWWW....',
      '....WWGGGGWW....',
      '...WWWWWWWWWW...',
      '...WWGGGGGGWW...',
      '..WWWWWWWWWWWW..',
      '..WW..GGGG..WW..',
      '..WW..GGGG..WW..',
      '.WWWWWWWWWWWWWW.',
      '.WWWWWWWWWWWWWW.',
      'WWWWWWWWWWWWWWWW',
      '................',
      '................',
    ]),
    makeTpl('indian-flag', 'Indian Flag', 'Indian & Odisha Culture', [
      'W...............',
      'W.GGGGGGGGGGGG..',
      'W.GGGGGGGGGGGG..',
      'W.GGGGGGGGGGGG..',
      'W.WWWWWWWWWWWW..',
      'W.WWWWGGGGWWWW..',
      'W.WWWWWWWWWWWW..',
      'W.GGGGGGGGGGGG..',
      'W.GGGGGGGGGGGG..',
      'W.GGGGGGGGGGGG..',
      'W...............',
      'W...............',
      'W...............',
      'W...............',
      'WWW.............',
      '................',
    ]),
    makeTpl('jagannath', 'Jagannath', 'Indian & Odisha Culture', [
      '..WWWWWWWWWWWW..',
      '.WWWWGGGGGGWWWW.',
      '.WWWWWWWWWWWWWW.',
      '.WW..........WW.',
      '.W.WWWW..WWWW.W.',
      '.W.WGGW..WGGW.W.',
      '.W.WWWW..WWWW.W.',
      '.W............W.',
      '.W.....WW.....W.',
      '.W..WWWWWWWW..W.',
      '.W...WWWWWW...W.',
      '..W..........W..',
      '..GGGGGGGGGGGG..',
      '...GGGGGGGGGG...',
      '................',
      '................',
    ]),
    makeTpl('konark-chakra', 'Konark Chakra', 'Indian & Odisha Culture', [
      '.....WWWWWW.....',
      '...WW..WW..WW...',
      '..W.G..WW..G.W..',
      '.W...G.WW.G...W.',
      '.W..G..WW..G..W.',
      'W.....GGGG.....W',
      'W.WWWWGGGGWWWW.W',
      'W.WWWWGGGGWWWW.W',
      'W.....GGGG.....W',
      '.W..G..WW..G..W.',
      '.W...G.WW.G...W.',
      '..W.G..WW..G.W..',
      '...WW..WW..WW...',
      '.....WWWWWW.....',
      '................',
      '................',
    ]),
    makeTpl('peacock', 'Peacock', 'Indian & Odisha Culture', [
      '..G..G....G..G..',
      '.GG.GG.GG.GG.GG.',
      'GWWGWWGGGGWWGWWG',
      'GGGGGGGGGGGGGGGG',
      '.GGGGGGGGGGGGGG.',
      '..GGGG.WW.GGGG..',
      '......WWWW......',
      '.....WWGGWW.....',
      '......GGGG......',
      '......GGGG......',
      '......GGGG......',
      '.......GG.......',
      '......W..W......',
      '.....WW..WW.....',
      '................',
      '................',
    ]),
    makeTpl('namaste', 'Namaste', 'Indian & Odisha Culture', [
      '.......WW.......',
      '......WWWW......',
      '......WWWW......',
      '.....WWWWWW.....',
      '.....WWGGWW.....',
      '....WWWGGWWW....',
      '....WWWGGWWW....',
      '....WWWGGWWW....',
      '....WWWGGWWW....',
      '.....WWGGWW.....',
      '.....WWWWWW.....',
      '....GGG..GGG....',
      '...GGG....GGG...',
      '................',
      '................',
      '................',
    ]),
    makeTpl('flute', 'Flute', 'Indian & Odisha Culture', [
      '................',
      '.............GG.',
      '............GGGG',
      '...........GGWW.',
      '................',
      '................',
      '.WWWWWWWWWWWWWW.',
      'WWGWWWGWWWGWWWGW',
      '.WWWWWWWWWWWWWW.',
      '................',
      '....G......G....',
      '...GGG....GGG...',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('elephant', 'Elephant', 'Indian & Odisha Culture', [
      '................',
      '....WWWWWWWW....',
      '..WWWWWWWWWWWW..',
      '.WWWWWGGWWWWWWW.',
      '.WWWWWWWWWWWWWW.',
      'WWWWWW.W.WWWWWWW',
      'WWWWWW...WWWWWWW',
      'WWWWWW...WWWWWW.',
      '.WWWWW...WW.WW..',
      '.WW.WW...WW.WW..',
      '.WW.WW......WW..',
      '.WW.WW......WW..',
      '.WW.WW......WWW.',
      '................',
      '................',
      '................',
    ]),

    // ===== CATEGORY 6: SYMBOLS & OBJECTS (51-60) =====
    makeTpl('infinity', 'Infinity', 'Symbols & Objects', [
      '................',
      '................',
      '................',
      '................',
      '..GGGG....GGGG..',
      '.G....G..G....G.',
      'G......GG......G',
      'G......GG......G',
      '.G....G..G....G.',
      '..GGGG....GGGG..',
      '................',
      '................',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('crown', 'Crown', 'Symbols & Objects', [
      '................',
      '................',
      '..W....WW....W..',
      '..W...WWWW...W..',
      '.WWW..WWWW..WWW.',
      '.WWWWWWWWWWWWWW.',
      '.WWGWWWWWWWWGWW.',
      '.WWWWWWGGWWWWWW.',
      '.WWWWWWWWWWWWWW.',
      '.GGGGGGGGGGGGGG.',
      '.WWWWWWWWWWWWWW.',
      '................',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('music-note', 'Music Note', 'Symbols & Objects', [
      '................',
      '......GGGGGGGG..',
      '......GGGGGGGG..',
      '......GG....GG..',
      '......GG....GG..',
      '......GG....GG..',
      '......GG....GG..',
      '......GG....GG..',
      '...GGGGG..GGGG..',
      '..GGGGGG.GGGGG..',
      '..GGGGGG.GGGGG..',
      '...GGGG...GGG...',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('clock', 'Clock', 'Symbols & Objects', [
      '.....WWWWWW.....',
      '...WWWWWWWWWW...',
      '..WWW......WWW..',
      '.WW....GG....WW.',
      '.W.....GG.....W.',
      'W......GG......W',
      'W......GG......W',
      'W......GGGGGG..W',
      'W..............W',
      '.W............W.',
      '.WW..........WW.',
      '..WWW......WWW..',
      '...WWWWWWWWWW...',
      '.....WWWWWW.....',
      '................',
      '................',
    ]),
    makeTpl('key', 'Key', 'Symbols & Objects', [
      '................',
      '................',
      '...WWWW.........',
      '..W....W........',
      '.W..GG..W.......',
      '.W..GG..WWWWWWWW',
      '..W....W......WW',
      '...WWWW.....WW.W',
      '............WW..',
      '................',
      '................',
      '................',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('house', 'House', 'Symbols & Objects', [
      '.......GG.......',
      '......GGGG......',
      '.....GGGGGG.....',
      '....GGGGGGGG....',
      '...GGGGGGGGGG...',
      '..GGGGGGGGGGGG..',
      '.GGGGGGGGGGGGGG.',
      '..WWWWWWWWWWWW..',
      '..WWGGGGGGGGWW..',
      '..WWGG....GGWW..',
      '..WWWWWWWWWWWW..',
      '..WWWWWWWWWWWW..',
      '..WWWW....WWWW..',
      '..WWWW....WWWW..',
      '..WWWWWWWWWWWW..',
      '................',
    ]),
    makeTpl('bicycle', 'Bicycle', 'Symbols & Objects', [
      '................',
      '................',
      '................',
      '.....GGG...GG...',
      '......G...G.....',
      '.....GGGGGG.....',
      '....G.G...G.....',
      '..WWWG.....GWWW.',
      '.W...W.....W...W',
      'W..G..W...W..G..W',
      'W.....W...W.....W',
      '.W...W.....W...W',
      '..WWW.......WWW.',
      '................',
      '................',
      '................',
    ]),
    makeTpl('coffee', 'Coffee', 'Symbols & Objects', [
      '....G...G...G...',
      '.....G...G...G..',
      '....G...G...G...',
      '................',
      '..WWWWWWWWWW....',
      '..WWWWWWWWWWWW..',
      '..WWWWWWWWWW..W.',
      '..WWGGGGGGWW..W.',
      '..WWWWWWWWWW..W.',
      '..WWWWWWWWWWWW..',
      '...WWWWWWWWWW...',
      '....WWWWWWWW....',
      '.GGGGGGGGGGGGGG.',
      '................',
      '................',
      '................',
    ]),
    makeTpl('book', 'Book', 'Symbols & Objects', [
      '................',
      '.WWWWWW..WWWWWW.',
      '.WGGGGW..WGGGGW.',
      '.WGGGGW..WGGGGW.',
      '.WGGGGW..WGGGGW.',
      '.WGGGGW..WGGGGW.',
      '.WGGGGW..WGGGGW.',
      '.WGGGGW..WGGGGW.',
      '.WGGGGW..WGGGGW.',
      '.WGGGGW..WGGGGW.',
      '.WWWWWW..WWWWWW.',
      '..WWWWWWWWWWWW..',
      '................',
      '................',
      '................',
      '................',
    ]),
    makeTpl('trophy', 'Trophy', 'Symbols & Objects', [
      '................',
      '...GGGGGGGGGG...',
      '.WWGGGGGGGGGGWW.',
      'W..GGGGGGGGGG..W',
      'W..GGGGWWGGGG..W',
      '.WWGGGGGGGGGGWW.',
      '...GGGGGGGGGG...',
      '....GGGGGGGG....',
      '.....GGGGGG.....',
      '.......GG.......',
      '.......GG.......',
      '.....WWWWWW.....',
      '....WWWWWWWW....',
      '................',
      '................',
      '................',
    ]),
  ]);

  /* ------------------------------------------------------------------------
     Emitter: minimal publish/subscribe
     ------------------------------------------------------------------------ */
  class Emitter {
    #handlers = new Map();

    on(name, handler) {
      if (!this.#handlers.has(name)) this.#handlers.set(name, new Set());
      this.#handlers.get(name).add(handler);
      return this;
    }

    emit(name, payload) {
      this.#handlers.get(name)?.forEach((handler) => handler(payload));
    }
  }

  /* ------------------------------------------------------------------------
     ProjectDB: IndexedDB storage for scalable local projects, with automatic
     migration from LocalStorage and graceful fallback when IDB is unavailable.
     ------------------------------------------------------------------------ */
  class ProjectDB {
    #dbName = 'pixelreplay_db';
    #storeName = 'projects';
    #db = null;

    async open() {
      if (this.#db) return this.#db;
      if (typeof indexedDB === 'undefined') return null;
      return new Promise((resolve) => {
        try {
          const req = indexedDB.open(this.#dbName, 1);
          req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains(this.#storeName)) {
              db.createObjectStore(this.#storeName, { keyPath: 'id' });
            }
          };
          req.onsuccess = (e) => { this.#db = e.target.result; resolve(this.#db); };
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }

    async getAll() {
      const db = await this.open();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(this.#storeName, 'readonly');
          const req = tx.objectStore(this.#storeName).getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }

    async put(entry) {
      const db = await this.open();
      if (!db) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(this.#storeName, 'readwrite');
          tx.objectStore(this.#storeName).put(entry);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    }

    async delete(id) {
      const db = await this.open();
      if (!db) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(this.#storeName, 'readwrite');
          tx.objectStore(this.#storeName).delete(id);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch {
          resolve(false);
        }
      });
    }
  }

  /* ------------------------------------------------------------------------
     StorageService: LocalStorage + IndexedDB project library with migration
     ------------------------------------------------------------------------ */
  class StorageService {
    #key;
    #projectsKey;
    #db;
    #cache = null;

    constructor(key, projectsKey = CONFIG.PROJECTS_KEY) {
      this.#key = key;
      this.#projectsKey = projectsKey;
      this.#db = new ProjectDB();
      this.#cache = this.#loadLocalProjects();
    }

    async initProjects() {
      const idbList = await this.#db.getAll();
      if (!idbList) return this.#cache;

      // Migrate any legacy LocalStorage projects into IndexedDB once
      const localList = this.#loadLocalProjects();
      if (localList.length > 0) {
        const existingIds = new Set(idbList.map((p) => p.id));
        for (const proj of localList) {
          if (!existingIds.has(proj.id)) {
            await this.#db.put(proj);
            idbList.push(proj);
          }
        }
      }
      this.#cache = idbList;
      return this.#cache;
    }

    #loadLocalProjects() {
      try {
        const raw = localStorage.getItem(this.#projectsKey);
        if (!raw) return [];
        const list = JSON.parse(raw);
        if (!Array.isArray(list)) return [];
        return list.filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && Array.isArray(item.pixels));
      } catch {
        return [];
      }
    }

    load() {
      try {
        const raw = localStorage.getItem(this.#key);
        if (!raw) return null;
        const data = JSON.parse(raw);
        return data && data.version === CONFIG.STORAGE_VERSION ? data : null;
      } catch {
        return null;
      }
    }

    save(data) {
      try {
        localStorage.setItem(
          this.#key,
          JSON.stringify({ version: CONFIG.STORAGE_VERSION, ...data })
        );
        return true;
      } catch {
        return false;
      }
    }

    loadProjects() {
      return [...(this.#cache ?? this.#loadLocalProjects())];
    }

    saveProjectEntry(entry) {
      this.#cache = [entry, ...this.loadProjects().filter((item) => item.id !== entry.id)];
      this.#db.put(entry);
      try {
        localStorage.setItem(this.#projectsKey, JSON.stringify(this.#cache));
        return true;
      } catch {
        return true; // IndexedDB still persists even if LocalStorage quota is full
      }
    }

    deleteProjectEntry(id) {
      this.#cache = this.loadProjects().filter((item) => item.id !== id);
      this.#db.delete(id);
      try {
        localStorage.setItem(this.#projectsKey, JSON.stringify(this.#cache));
        return true;
      } catch {
        return true;
      }
    }
  }

  /* ------------------------------------------------------------------------
     HistoryManager: branching undo/redo made of COMPLETE canvas snapshots

       snapshots   [Initial, A, B, C ...]   each one is a full copy of the canvas
       index       which snapshot is on screen right now

     Branching: Initial > A > B > C, undo twice (index 1), then draw D:
       the redo branch (B, C) is discarded and the timeline becomes Initial > A > D.

     Capped at `limit` entries (100). When the cap is reached the oldest entry
     falls off. This class knows nothing about strokes: those live in DrawingEventLog.
     ------------------------------------------------------------------------ */
  class HistoryManager {
    #snapshots = [];
    #index = 0;
    #limit;

    constructor(limit, initialSnapshot) {
      this.#limit = limit;
      this.resetHistory(initialSnapshot);
    }

    /** Start over with a single entry: the given snapshot (the initial empty canvas). */
    resetHistory(initialSnapshot) {
      this.#snapshots = [Object.freeze([...initialSnapshot])];
      this.#index = 0;
    }

    /**
     * Record the artwork as a new history entry.
     * Returns false, and records nothing, when it is identical to the current entry.
     */
    saveState(snapshot) {
      const next = [...snapshot];
      if (this.#same(this.#snapshots[this.#index], next)) return false;

      // Branching: everything after the current entry (the redo branch) is discarded.
      this.#snapshots.length = this.#index + 1;
      this.#snapshots.push(Object.freeze(next));

      // Cap: the oldest entry falls off.
      if (this.#snapshots.length > this.#limit) {
        this.#snapshots.splice(0, this.#snapshots.length - this.#limit);
      }
      this.#index = this.#snapshots.length - 1;
      return true;
    }

    /** Step back. Returns the complete previous snapshot, or null if there is none. */
    undo() {
      if (!this.canUndo()) return null;
      this.#index -= 1;
      return this.current();
    }

    /** Step forward. Returns the complete next snapshot, or null if there is none. */
    redo() {
      if (!this.canRedo()) return null;
      this.#index += 1;
      return this.current();
    }

    canUndo() { return this.#index > 0; }
    canRedo() { return this.#index < this.#snapshots.length - 1; }

    /** A copy of the snapshot at the current position. */
    current() { return [...this.#snapshots[this.#index]]; }

    /** A copy of the oldest retained snapshot (empty 16x16 unless history exceeded cap). */
    baseSnapshot() { return [...this.#snapshots[0]]; }

    get index() { return this.#index; }        // 0-based
    get position() { return this.#index + 1; } // 1-based, for display
    get total() { return this.#snapshots.length; }
    get limit() { return this.#limit; }

    /** Compact form for LocalStorage. */
    serialize() {
      return { snapshots: this.#snapshots.map(encodeSnapshot), index: this.#index };
    }

    /** Load a saved history. Returns false, and changes nothing, if the data is invalid. */
    restore(data, snapshotLength) {
      if (!data || !Array.isArray(data.snapshots)) return false;
      if (data.snapshots.length < 1 || data.snapshots.length > this.#limit) return false;
      if (!Number.isInteger(data.index) || data.index < 0 || data.index >= data.snapshots.length) return false;

      const decoded = data.snapshots.map((text) => decodeSnapshot(text, snapshotLength));
      if (decoded.some((snapshot) => snapshot === null)) return false;

      this.#snapshots = decoded.map((snapshot) => Object.freeze(snapshot));
      this.#index = data.index;
      return true;
    }

    #same(a, b) {
      return a.length === b.length && a.every((color, i) => color === b[i]);
    }
  }

  /* ------------------------------------------------------------------------
     DrawingEventLog: the record of what was DRAWN, kept apart from the snapshots.

     One event per history entry after the first. Event k created snapshot k + 1,
     so undo, redo and branching keep the two lists in step (the App does the
     bookkeeping). Each event stores:
       - id      (Stroke ID)
       - tool    (Tool type: pencil | eraser | bucket | clear | restored)
       - color   (Selected colour)
       - changes (Ordered list of affected pixel coordinates + previous values:
                  { i, x, y, c, prev })
       - at      (Timestamp)
     ------------------------------------------------------------------------ */
  class DrawingEventLog {
    #events = [];
    #nextId = 1;

    record(event) {
      this.#events.push(Object.freeze({ id: this.#nextId, at: Date.now(), ...event }));
      this.#nextId += 1;
    }

    /** Keep only the first `count` events (used when a branch is discarded). */
    truncate(count) {
      this.#events.length = Math.min(this.#events.length, Math.max(0, count));
    }

    /** Keep only the newest `maxCount` events (used when the history cap drops the oldest entry). */
    trimOldest(maxCount) {
      const excess = this.#events.length - Math.max(0, maxCount);
      if (excess > 0) this.#events.splice(0, excess);
    }

    at(index) { return this.#events[index] ?? null; }
    all() { return [...this.#events]; }
    get length() { return this.#events.length; }

    countBy(actions) {
      return this.#events.filter((e) => actions.includes(e.action)).length;
    }

    serialize() {
      return this.#events.map((e) => ({
        id: e.id,
        at: e.at,
        action: e.action,
        label: e.label,
        tool: e.tool ?? null,
        color: e.color ?? null,
        changes: e.changes.map(({ i, c, prev }) => [
          i,
          c,
          prev ?? EMPTY_COLOR,
        ]),
      }));
    }

    /** Load a saved log. Returns false, and changes nothing, if the data is invalid. */
    load(list) {
      if (!Array.isArray(list)) return false;
      const events = [];

      for (const e of list) {
        const valid =
          e && typeof e === 'object' && Number.isInteger(e.id) && Number.isFinite(e.at) &&
          typeof e.action === 'string' && typeof e.label === 'string' && Array.isArray(e.changes);
        if (!valid) return false;

        const changes = [];
        for (const entry of e.changes) {
          let idx;
          let color;
          let prev = EMPTY_COLOR;

          if (Array.isArray(entry)) {
            if (!Number.isInteger(entry[0]) || entry[0] < 0 || entry[0] >= CONFIG.GRID_SIZE * CONFIG.GRID_SIZE) return false;
            idx = entry[0];
            if (typeof entry[1] === 'string' && HEX_COLOR.test(entry[1])) {
              color = snapToPalette(entry[1]);
              if (typeof entry[2] === 'string' && HEX_COLOR.test(entry[2])) prev = snapToPalette(entry[2]);
            } else if (Number.isInteger(entry[1]) && LEGACY_PALETTE[entry[1]]) {
              color = LEGACY_PALETTE[entry[1]];
              if (Number.isInteger(entry[2]) && LEGACY_PALETTE[entry[2]]) prev = LEGACY_PALETTE[entry[2]];
            } else {
              return false;
            }
          } else if (entry && typeof entry === 'object' && Number.isInteger(entry.i) && typeof entry.c === 'string' && HEX_COLOR.test(entry.c)) {
            if (entry.i < 0 || entry.i >= CONFIG.GRID_SIZE * CONFIG.GRID_SIZE) return false;
            idx = entry.i;
            color = snapToPalette(entry.c);
            if (typeof entry.prev === 'string' && HEX_COLOR.test(entry.prev)) prev = snapToPalette(entry.prev);
          } else {
            return false;
          }

          changes.push({
            i: idx,
            x: idx % CONFIG.GRID_SIZE,
            y: Math.floor(idx / CONFIG.GRID_SIZE),
            c: color,
            prev,
          });
        }
        events.push(Object.freeze({
          id: e.id, at: e.at, action: e.action, label: e.label,
          tool: typeof e.tool === 'string' ? e.tool : null,
          color: typeof e.color === 'string' ? e.color : null,
          changes,
        }));
      }

      this.#events = events;
      this.#nextId = events.reduce((max, e) => Math.max(max, e.id), 0) + 1;
      return true;
    }
  }

  /* ------------------------------------------------------------------------
     TimeLapseEngine: stroke-by-stroke animated reconstruction on a separate
     16x16 replay grid. Never touches the original editing canvas.

     States: 'idle' | 'playing' | 'paused' | 'completed'
     Events emitted: 'statechange', 'progress', 'complete', 'empty'
     ------------------------------------------------------------------------ */
  class TimeLapseEngine extends Emitter {
    #root;
    #size;
    #cells = [];
    #state;          // separate 16x16 pixel array
    #events = [];
    #basePixels;

    #status = 'idle';
    #speed = CONFIG.DEFAULT_REPLAY_SPEED;
    #strokeIndex = 0;
    #pixelIndex = 0;
    #elapsedMs = 0;
    #lastTickAt = 0;
    #stepTimer = null;
    #clockRaf = null;
    #runToken = 0;

    constructor(root, size) {
      super();
      this.#root = root;
      this.#size = size;
      this.#basePixels = emptyCanvas(size * size);
      this.#state = Array.from({ length: size }, () => new Array(size).fill(EMPTY_COLOR));
      this.#build();
      this.#root.dataset.grid = 'on';
    }

    /* ---- Public API ---- */

    setGridVisible(visible) {
      this.#root.dataset.grid = visible ? 'on' : 'off';
    }

    /**
     * Replace the valid drawing history used for replay.
     * Cancels any active playback so stale strokes never linger after edits/undo/branching.
     */
    setEvents(events, basePixels = null) {
      this.#clearTimers();
      this.#runToken += 1;
      this.#events = Array.isArray(events) ? [...events] : [];
      this.#basePixels = Array.isArray(basePixels) && basePixels.length === this.#size * this.#size
        ? [...basePixels]
        : emptyCanvas(this.#size * this.#size);

      this.#status = 'idle';
      this.#strokeIndex = 0;
      this.#pixelIndex = 0;
      this.#elapsedMs = 0;
      this.#resetGrid(this.#basePixels);
      this.emit('statechange');
      this.emit('progress');
    }

    play() {
      if (this.#events.length === 0) {
        this.emit('empty');
        return false;
      }
      if (this.#status === 'playing') return false;

      if (this.#status === 'idle' || this.#status === 'completed') {
        this.#clearTimers();
        this.#runToken += 1;
        this.#strokeIndex = 0;
        this.#pixelIndex = 0;
        this.#elapsedMs = 0;
        this.#resetGrid(this.#basePixels);
      }

      this.#status = 'playing';
      this.#lastTickAt = performance.now();
      this.emit('statechange');
      this.emit('progress');
      this.#startClock();
      this.#scheduleNextStep(0);
      return true;
    }

    pause() {
      if (this.#status !== 'playing') return false;
      this.#syncElapsedClock();
      this.#clearTimers();
      this.#runToken += 1;
      this.#status = 'paused';
      this.emit('statechange');
      this.emit('progress');
      return true;
    }

    stop() {
      const wasActive = this.#status !== 'idle';
      this.#clearTimers();
      this.#runToken += 1;
      this.#status = 'idle';
      this.#strokeIndex = 0;
      this.#pixelIndex = 0;
      this.#elapsedMs = 0;
      this.#resetGrid(this.#basePixels);
      if (wasActive) {
        this.emit('statechange');
        this.emit('progress');
      }
    }

    restart() {
      if (this.#events.length === 0) {
        this.emit('empty');
        return false;
      }
      this.#clearTimers();
      this.#runToken += 1;
      this.#strokeIndex = 0;
      this.#pixelIndex = 0;
      this.#elapsedMs = 0;
      this.#resetGrid(this.#basePixels);
      this.#status = 'playing';
      this.#lastTickAt = performance.now();
      this.emit('statechange');
      this.emit('progress');
      this.#startClock();
      this.#scheduleNextStep(0);
      return true;
    }

    setSpeed(speed) {
      const nextSpeed = Number(speed);
      if (!CONFIG.REPLAY_SPEEDS.includes(nextSpeed) || nextSpeed === this.#speed) return false;

      if (this.#status === 'playing') this.#syncElapsedClock();
      const ratio = this.#speed / nextSpeed;
      this.#elapsedMs = Math.min(this.#elapsedMs * ratio, this.#totalDurationAt(nextSpeed));
      this.#speed = nextSpeed;

      if (this.#status === 'playing') {
        clearTimeout(this.#stepTimer);
        this.#stepTimer = null;
        this.#runToken += 1;
        this.#lastTickAt = performance.now();
        this.#scheduleNextStep(0);
      }

      this.emit('statechange');
      this.emit('progress');
      return true;
    }

    seekToStroke(targetStroke) {
      if (this.#events.length === 0) return false;
      const count = Math.max(0, Math.min(this.#events.length, Math.round(targetStroke)));

      const wasPlaying = this.#status === 'playing';
      this.#clearTimers();
      this.#runToken += 1;

      this.#resetGrid(this.#basePixels);
      for (let i = 0; i < count; i += 1) {
        this.#applyEventInstant(this.#events[i]);
      }

      this.#strokeIndex = count;
      this.#pixelIndex = 0;
      this.#elapsedMs = this.#durationUpTo(count, this.#speed);

      if (count >= this.#events.length) {
        this.#status = 'completed';
      } else {
        this.#status = wasPlaying ? 'playing' : 'paused';
      }

      this.emit('statechange');
      this.emit('progress');

      if (this.#status === 'playing') {
        this.#lastTickAt = performance.now();
        this.#startClock();
        this.#scheduleNextStep(0);
      } else if (this.#status === 'completed') {
        this.emit('complete');
      }
      return true;
    }

    get state() { return this.#status; }
    get speed() { return this.#speed; }
    get totalStrokes() { return this.#events.length; }
    get currentStroke() {
      if (this.#status === 'idle') return 0;
      if (this.#status === 'completed') return this.#events.length;
      return Math.min(this.#events.length, this.#strokeIndex + (this.#pixelIndex > 0 ? 1 : 0));
    }
    get activeEvent() {
      if (this.#status === 'idle') return null;
      const idx = Math.min(this.#strokeIndex, this.#events.length - 1);
      return this.#events[idx] ?? null;
    }
    get elapsedMs() { return this.#elapsedMs; }
    get totalDurationMs() { return this.#totalDurationAt(this.#speed); }
    get progress() {
      const total = this.totalDurationMs;
      if (total <= 0) return this.#events.length > 0 && this.#status === 'completed' ? 1 : 0;
      return Math.max(0, Math.min(1, this.#elapsedMs / total));
    }
    getPixels() { return this.#state.flat(); }

    /* ---- Internal playback ---- */

    #build() {
      const size = this.#size;
      const fragment = document.createDocumentFragment();
      for (let row = 0; row < size; row += 1) {
        for (let col = 0; col < size; col += 1) {
          const index = row * size + col;
          const cell = document.createElement('div');
          cell.className = 'pixel';
          cell.dataset.row = String(row);
          cell.dataset.col = String(col);
          cell.dataset.index = String(index);
          cell.dataset.color = EMPTY_COLOR;
          fragment.append(cell);
          this.#cells.push(cell);
        }
      }
      this.#root.style.setProperty('--grid-size', String(size));
      this.#root.replaceChildren(fragment);
    }

    #resetGrid(pixels) {
      for (let i = 0; i < this.#cells.length; i += 1) {
        this.#setPixel(i, pixels[i] ?? EMPTY_COLOR, false);
      }
    }

    #applyEventInstant(event) {
      if (!event?.changes) return;
      for (const change of event.changes) {
        this.#setPixel(change.i, change.c, false);
      }
    }

    #setPixel(index, color, animate) {
      const row = Math.floor(index / this.#size);
      const col = index % this.#size;
      if (this.#state[row][col] === color) return;
      this.#state[row][col] = color;

      const cell = this.#cells[index];
      cell.dataset.color = color;
      if (color === EMPTY_COLOR) {
        cell.style.removeProperty('--pixel-color');
        cell.classList.remove('is-filled', 'is-popping');
      } else {
        cell.style.setProperty('--pixel-color', color);
        cell.classList.add('is-filled');
        if (animate) {
          cell.classList.remove('is-popping');
          void cell.offsetWidth;
          cell.classList.add('is-popping');
          cell.addEventListener('animationend', () => cell.classList.remove('is-popping'), { once: true });
        }
      }
    }

    #stepConfig(event) {
      const len = event.changes.length;
      if (event.action === 'template') {
        const batch = Math.max(2, Math.ceil(len / 28));
        return { batch, stepMs: 8, pauseMs: 180 };
      }
      if (event.action === 'fill') {
        const batch = len > 64 ? 3 : len > 24 ? 2 : 1;
        return { batch, stepMs: 10, pauseMs: 150 };
      }
      if (event.action === 'clear') {
        const batch = Math.max(1, Math.ceil(len / 16));
        return { batch, stepMs: 14, pauseMs: 160 };
      }
      return { batch: 1, stepMs: 26, pauseMs: 150 };
    }

    #eventDurationAt(event, speed) {
      if (!event || event.changes.length === 0) return 100 / speed;
      const { batch, stepMs, pauseMs } = this.#stepConfig(event);
      const steps = Math.ceil(event.changes.length / batch);
      return (steps * Math.max(4, stepMs) + pauseMs) / speed;
    }

    #totalDurationAt(speed) {
      return this.#events.reduce((sum, e) => sum + this.#eventDurationAt(e, speed), 0);
    }

    #durationUpTo(count, speed) {
      let sum = 0;
      for (let i = 0; i < count; i += 1) sum += this.#eventDurationAt(this.#events[i], speed);
      return sum;
    }

    #scheduleNextStep(delayMs) {
      const token = this.#runToken;
      this.#stepTimer = setTimeout(() => {
        if (token !== this.#runToken || this.#status !== 'playing') return;
        this.#step();
      }, Math.max(0, Math.round(delayMs)));
    }

    #step() {
      if (this.#strokeIndex >= this.#events.length) {
        this.#finish();
        return;
      }

      const event = this.#events[this.#strokeIndex];
      const changes = event.changes;

      if (changes.length === 0) {
        this.#strokeIndex += 1;
        this.#pixelIndex = 0;
        this.emit('progress');
        this.#scheduleNextStep(100 / this.#speed);
        return;
      }

      const { batch, stepMs, pauseMs } = this.#stepConfig(event);
      const end = Math.min(changes.length, this.#pixelIndex + batch);
      for (let i = this.#pixelIndex; i < end; i += 1) {
        this.#setPixel(changes[i].i, changes[i].c, true);
      }
      this.#pixelIndex = end;

      if (this.#pixelIndex >= changes.length) {
        this.#strokeIndex += 1;
        this.#pixelIndex = 0;
        this.emit('progress');
        if (this.#strokeIndex >= this.#events.length) {
          this.#scheduleNextStep(80 / this.#speed);
        } else {
          this.#scheduleNextStep(pauseMs / this.#speed);
        }
      } else {
        this.emit('progress');
        this.#scheduleNextStep(Math.max(4, stepMs / this.#speed));
      }
    }

    #finish() {
      this.#clearTimers();
      this.#runToken += 1;
      this.#elapsedMs = this.totalDurationMs;
      this.#status = 'completed';
      this.emit('progress');
      this.emit('statechange');
      this.emit('complete');
    }

    #startClock() {
      cancelAnimationFrame(this.#clockRaf);
      const tick = () => {
        if (this.#status !== 'playing') return;
        this.#syncElapsedClock();
        this.emit('progress');
        this.#clockRaf = requestAnimationFrame(tick);
      };
      this.#clockRaf = requestAnimationFrame(tick);
    }

    #syncElapsedClock() {
      const now = performance.now();
      const delta = Math.max(0, now - this.#lastTickAt);
      this.#lastTickAt = now;
      this.#elapsedMs = Math.min(this.totalDurationMs, this.#elapsedMs + delta);
    }

    #clearTimers() {
      clearTimeout(this.#stepTimer);
      this.#stepTimer = null;
      cancelAnimationFrame(this.#clockRaf);
      this.#clockRaf = null;
    }
  }

  /* ------------------------------------------------------------------------
     ProjectValidator: validates imported/loaded project JSON safely
     ------------------------------------------------------------------------ */
  class ProjectValidator {
    static validateProject(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: 'Project file must be a JSON object.' };
      }

      const size = CONFIG.GRID_SIZE;
      const expectedPixels = size * size;

      const width = raw.canvas?.width ?? raw.gridSize ?? size;
      const height = raw.canvas?.height ?? raw.gridSize ?? size;
      if (width !== size || height !== size) {
        return { ok: false, error: `Unsupported canvas size (${width}×${height}). Expected ${size}×${size}.` };
      }

      if (!Array.isArray(raw.pixels) || raw.pixels.length !== expectedPixels) {
        return { ok: false, error: `Invalid pixel array. Expected ${expectedPixels} pixels.` };
      }

      const pixels = [];
      for (const p of raw.pixels) {
        if (typeof p !== 'string' || !HEX_COLOR.test(p)) {
          return { ok: false, error: 'Project contains invalid pixel colour values.' };
        }
        pixels.push(snapToPalette(p));
      }

      const rawName = typeof raw.name === 'string' ? raw.name : (typeof raw.projectName === 'string' ? raw.projectName : '');
      const name = rawName.trim().replace(/\s+/g, ' ').slice(0, CONFIG.PROJECT_NAME_MAX) || CONFIG.DEFAULT_PROJECT_NAME;

      if (raw.events !== undefined) {
        const probe = new DrawingEventLog();
        if (!probe.load(raw.events)) {
          return { ok: false, error: 'Drawing event history is corrupted or invalid.' };
        }
      }

      const now = Date.now();
      const createdAt = Number.isFinite(Date.parse(raw.createdAt)) ? new Date(raw.createdAt).toISOString()
        : (typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? new Date(raw.createdAt).toISOString() : new Date(now).toISOString());
      const updatedAt = Number.isFinite(Date.parse(raw.updatedAt)) ? new Date(raw.updatedAt).toISOString()
        : (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? new Date(raw.updatedAt).toISOString() : new Date(now).toISOString());

      return {
        ok: true,
        project: {
          id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : makeProjectId(),
          name,
          pixels,
          history: raw.history ?? null,
          events: Array.isArray(raw.events) ? raw.events : [],
          createdAt,
          updatedAt,
        },
      };
    }
  }

  /* ------------------------------------------------------------------------
     Exporter: pixel array -> PNG or JSON. The canvas here is an offscreen
     helper for encoding only. The drawing surface itself stays DOM-based.
     ------------------------------------------------------------------------ */
  class Exporter {
    static toBlob(pixels, size, scale, transparent, bgColor = '#000000') {
      const canvas = document.createElement('canvas');
      canvas.width = size * scale;
      canvas.height = size * scale;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;

      if (!transparent) {
        ctx.fillStyle = bgColor || '#000000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      pixels.forEach((color, i) => {
        if (!color || color === EMPTY_COLOR) return; // empty background cell
        ctx.fillStyle = color;
        ctx.fillRect((i % size) * scale, Math.floor(i / size) * scale, scale, scale);
      });

      return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Export failed'))), 'image/png');
      });
    }

    static downloadJson(data, filename) {
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      Exporter.download(blob, filename);
    }

    static spriteSheetToBlob(frames, size, scale = 16, transparent = false, bgColor = '#000000') {
      const canvas = document.createElement('canvas');
      canvas.width = frames.length * size * scale;
      canvas.height = size * scale;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;

      if (!transparent) {
        ctx.fillStyle = bgColor || '#000000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }

      frames.forEach((frame, frameIdx) => {
        const offsetX = frameIdx * size * scale;
        frame.pixels.forEach((color, i) => {
          if (!color || color === EMPTY_COLOR) return;
          ctx.fillStyle = color;
          ctx.fillRect(offsetX + (i % size) * scale, Math.floor(i / size) * scale, scale, scale);
        });
      });

      return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Sprite sheet export failed'))), 'image/png');
      });
    }

    static slug(name) {
      return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'pixelreplay';
    }

    static download(blob, filename) {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  /* ------------------------------------------------------------------------
     GifEncoder: pure vanilla JS GIF89a + LZW encoder (zero dependencies)
     Uses a 32-entry (5-bit) Global Color Table matching PALETTE_HEXES.
     ------------------------------------------------------------------------ */
  class GifEncoder {
    static encode(frames, size, scale = 16, loop = true, bgColor = EMPTY_COLOR) {
      const width = size * scale;
      const height = size * scale;
      const bytes = [];
      const pushStr = (s) => { for (let i = 0; i < s.length; i += 1) bytes.push(s.charCodeAt(i)); };
      const push16 = (v) => { bytes.push(v & 0xFF, (v >> 8) & 0xFF); };

      // 1. Header
      pushStr('GIF89a');

      // 2. Logical Screen Descriptor (32-colour GCT => packed 0xF4)
      push16(width);
      push16(height);
      const bgTarget = snapToPalette(bgColor || EMPTY_COLOR);
      const bgIdx = Math.max(0, PALETTE_HEXES.indexOf(bgTarget));
      bytes.push(0xF4, bgIdx, 0x00);

      // 3. Global Color Table (32 * 3 bytes)
      for (let i = 0; i < 32; i += 1) {
        const hex = PALETTE_HEXES[i];
        if (hex) {
          const [r, g, b] = hexToRgb(hex);
          bytes.push(r, g, b);
        } else {
          bytes.push(0, 0, 0);
        }
      }

      // 4. Netscape 2.0 Application Extension for looping
      if (loop) {
        bytes.push(0x21, 0xFF, 0x0B);
        pushStr('NETSCAPE2.0');
        bytes.push(0x03, 0x01, 0x00, 0x00, 0x00);
      }

      // 5. Frames
      for (const frame of frames) {
        const delayCs = Math.max(2, Math.round((frame.durationMs || 125) / 10));
        bytes.push(0x21, 0xF9, 0x04, 0x04);
        push16(delayCs);
        bytes.push(0x00, 0x00);

        bytes.push(0x2C);
        push16(0);
        push16(0);
        push16(width);
        push16(height);
        bytes.push(0x00);

        // Expand 16x16 frame to (width x height) palette indices
        const indexed = new Uint8Array(width * height);
        for (let py = 0; py < size; py += 1) {
          for (let px = 0; px < size; px += 1) {
            const rawC = frame.pixels[py * size + px] ?? EMPTY_COLOR;
            const c = rawC === EMPTY_COLOR ? bgTarget : rawC;
            const idx = Math.max(0, PALETTE_HEXES.indexOf(snapToPalette(c)));
            for (let sy = 0; sy < scale; sy += 1) {
              const rowOff = (py * scale + sy) * width + px * scale;
              for (let sx = 0; sx < scale; sx += 1) {
                indexed[rowOff + sx] = idx;
              }
            }
          }
        }

        // LZW compress with minCodeSize = 5
        const lzw = GifEncoder.#lzwCompress(indexed, 5);
        bytes.push(5);
        for (let i = 0; i < lzw.length; i += 255) {
          const chunk = lzw.slice(i, i + 255);
          bytes.push(chunk.length);
          for (let j = 0; j < chunk.length; j += 1) bytes.push(chunk[j]);
        }
        bytes.push(0x00);
      }

      // 6. Trailer
      bytes.push(0x3B);
      return new Blob([new Uint8Array(bytes)], { type: 'image/gif' });
    }

    static #lzwCompress(pixels, minCodeSize) {
      const clearCode = 1 << minCodeSize;
      const eoiCode = clearCode + 1;
      let codeSize = minCodeSize + 1;
      let nextCode = eoiCode + 1;
      let dict = new Map();

      const resetDict = () => {
        dict = new Map();
        for (let i = 0; i < clearCode; i += 1) dict.set(String(i), i);
        codeSize = minCodeSize + 1;
        nextCode = eoiCode + 1;
      };

      const out = [];
      let bitBuf = 0;
      let bitCount = 0;
      const emit = (code) => {
        bitBuf |= code << bitCount;
        bitCount += codeSize;
        while (bitCount >= 8) {
          out.push(bitBuf & 0xFF);
          bitBuf >>= 8;
          bitCount -= 8;
        }
      };

      resetDict();
      emit(clearCode);

      let prefix = String(pixels[0] ?? 0);
      for (let i = 1; i < pixels.length; i += 1) {
        const k = pixels[i];
        const combined = `${prefix},${k}`;
        if (dict.has(combined)) {
          prefix = combined;
        } else {
          emit(dict.get(prefix));
          if (nextCode < 4096) {
            dict.set(combined, nextCode);
            nextCode += 1;
            if (nextCode > (1 << codeSize) && codeSize < 12) codeSize += 1;
          } else {
            emit(clearCode);
            resetDict();
          }
          prefix = String(k);
        }
      }

      emit(dict.get(prefix));
      emit(eoiCode);
      if (bitCount > 0) out.push(bitBuf & 0xFF);
      return out;
    }
  }

  /* ------------------------------------------------------------------------
     FrameManager: independent 16x16 animation frames + per-frame Undo/Redo
     Kept separate from the main TimeLapseEngine drawing history.
     ------------------------------------------------------------------------ */
  class FrameManager extends Emitter {
    #size;
    #limit;
    #frames = [];
    #activeIndex = 0;
    #nextId = 1;
    #defaultDurationMs = 125;

    constructor(size, historyLimit, defaultDurationMs = 125) {
      super();
      this.#size = size;
      this.#limit = historyLimit;
      this.#defaultDurationMs = defaultDurationMs;
      this.reset(emptyCanvas(size * size));
    }

    reset(initialPixels, initialDurationMs = this.#defaultDurationMs) {
      const pixels = [...initialPixels];
      this.#frames = [{
        id: this.#nextId++,
        pixels,
        durationMs: initialDurationMs,
        history: new HistoryManager(this.#limit, pixels),
      }];
      this.#activeIndex = 0;
      this.emit('change');
    }

    createFrame(pixels = null, durationMs = this.#defaultDurationMs) {
      const nextPixels = pixels ? [...pixels] : emptyCanvas(this.#size * this.#size);
      const frame = {
        id: this.#nextId++,
        pixels: nextPixels,
        durationMs,
        history: new HistoryManager(this.#limit, nextPixels),
      };
      this.#frames.splice(this.#activeIndex + 1, 0, frame);
      this.#activeIndex += 1;
      this.emit('change');
      return frame;
    }

    duplicateFrame() {
      const cur = this.activeFrame;
      return this.createFrame([...cur.pixels], cur.durationMs);
    }

    deleteFrame() {
      if (this.#frames.length <= 1) return false;
      this.#frames.splice(this.#activeIndex, 1);
      if (this.#activeIndex >= this.#frames.length) this.#activeIndex = this.#frames.length - 1;
      this.emit('change');
      return true;
    }

    moveFrame(fromIndex, toIndex) {
      if (fromIndex < 0 || fromIndex >= this.#frames.length) return false;
      if (toIndex < 0 || toIndex >= this.#frames.length || fromIndex === toIndex) return false;
      const [moved] = this.#frames.splice(fromIndex, 1);
      this.#frames.splice(toIndex, 0, moved);
      if (this.#activeIndex === fromIndex) this.#activeIndex = toIndex;
      this.emit('change');
      return true;
    }

    selectFrame(index) {
      if (index < 0 || index >= this.#frames.length || index === this.#activeIndex) return false;
      this.#activeIndex = index;
      this.emit('change');
      return true;
    }

    setFrameDuration(index, ms) {
      const frame = this.#frames[index];
      if (!frame) return false;
      frame.durationMs = Math.max(20, Math.min(5000, Math.round(Number(ms) || this.#defaultDurationMs)));
      this.emit('change');
      return true;
    }

    setDefaultFps(fps) {
      const ms = Math.max(20, Math.round(1000 / Math.max(1, fps)));
      this.#defaultDurationMs = ms;
      this.#frames.forEach((f) => { f.durationMs = ms; });
      this.emit('change');
      return ms;
    }

    updateActivePixels(pixels) {
      if (this.activeFrame) this.activeFrame.pixels = [...pixels];
    }

    get activeIndex() { return this.#activeIndex; }
    get count() { return this.#frames.length; }
    get defaultDurationMs() { return this.#defaultDurationMs; }
    get activeFrame() { return this.#frames[this.#activeIndex]; }
    get activeHistory() { return this.#frames[this.#activeIndex].history; }
    get previousFrame() { return this.#frames[this.#activeIndex - 1] ?? null; }
    get nextFrame() { return this.#frames[this.#activeIndex + 1] ?? null; }
    all() { return this.#frames; }

    serialize() {
      return {
        activeIndex: this.#activeIndex,
        defaultDurationMs: this.#defaultDurationMs,
        frames: this.#frames.map((f) => ({
          id: f.id,
          durationMs: f.durationMs,
          pixels: encodeSnapshot(f.pixels),
          history: f.history.serialize(),
        })),
      };
    }

    restore(data) {
      if (!data || !Array.isArray(data.frames) || data.frames.length === 0) return false;
      const len = this.#size * this.#size;
      const restored = [];
      for (const f of data.frames) {
        const pixels = typeof f.pixels === 'string'
          ? decodeSnapshot(f.pixels, len)
          : (Array.isArray(f.pixels) && f.pixels.length === len ? f.pixels.map(snapToPalette) : null);
        if (!pixels) return false;
        const hist = new HistoryManager(this.#limit, pixels);
        if (f.history) hist.restore(f.history, len);
        restored.push({
          id: Number.isInteger(f.id) ? f.id : this.#nextId++,
          pixels,
          durationMs: Number.isFinite(f.durationMs) ? f.durationMs : this.#defaultDurationMs,
          history: hist,
        });
      }
      this.#frames = restored;
      this.#activeIndex = Math.max(0, Math.min(restored.length - 1, Number(data.activeIndex) || 0));
      if (Number.isFinite(data.defaultDurationMs)) this.#defaultDurationMs = data.defaultDurationMs;
      this.#nextId = restored.reduce((max, f) => Math.max(max, f.id), 0) + 1;
      this.emit('change');
      return true;
    }
  }

  /* ------------------------------------------------------------------------
     LayerManager: multi-layer 16x16 pixel data with visibility, lock,
     opacity (0-100), reordering, renaming, and merge-down.
     ------------------------------------------------------------------------ */
  class LayerManager extends Emitter {
    #size;
    #layers = [];
    #activeIndex = 0;
    #nextId = 1;

    constructor(size) {
      super();
      this.#size = size;
      this.reset(emptyCanvas(size * size));
    }

    reset(initialPixels = null) {
      const len = this.#size * this.#size;
      const pixels = Array.isArray(initialPixels) && initialPixels.length === len
        ? [...initialPixels]
        : emptyCanvas(len);
      this.#layers = [{
        id: this.#nextId++,
        name: 'Layer 1',
        visible: true,
        locked: false,
        opacity: 100,
        pixels,
      }];
      this.#activeIndex = 0;
      this.emit('change');
    }

    createLayer(name = null, pixels = null) {
      const len = this.#size * this.#size;
      const layer = {
        id: this.#nextId++,
        name: (name && name.trim()) ? name.trim().slice(0, 24) : `Layer ${this.#layers.length + 1}`,
        visible: true,
        locked: false,
        opacity: 100,
        pixels: Array.isArray(pixels) && pixels.length === len ? [...pixels] : emptyCanvas(len),
      };
      this.#layers.splice(this.#activeIndex + 1, 0, layer);
      this.#activeIndex += 1;
      this.emit('change');
      return layer;
    }

    deleteLayer() {
      if (this.#layers.length <= 1) return false;
      this.#layers.splice(this.#activeIndex, 1);
      if (this.#activeIndex >= this.#layers.length) this.#activeIndex = this.#layers.length - 1;
      this.emit('change');
      return true;
    }

    renameLayer(index, name) {
      const layer = this.#layers[index];
      if (!layer) return false;
      const clean = String(name ?? '').trim().slice(0, 24);
      if (!clean || clean === layer.name) return false;
      layer.name = clean;
      this.emit('change');
      return true;
    }

    moveLayer(fromIndex, toIndex) {
      if (fromIndex < 0 || fromIndex >= this.#layers.length) return false;
      if (toIndex < 0 || toIndex >= this.#layers.length || fromIndex === toIndex) return false;
      const [moved] = this.#layers.splice(fromIndex, 1);
      this.#layers.splice(toIndex, 0, moved);
      if (this.#activeIndex === fromIndex) this.#activeIndex = toIndex;
      this.emit('change');
      return true;
    }

    selectLayer(index) {
      if (index < 0 || index >= this.#layers.length || index === this.#activeIndex) return false;
      this.#activeIndex = index;
      this.emit('change');
      return true;
    }

    toggleVisible(index) {
      const layer = this.#layers[index];
      if (!layer) return false;
      layer.visible = !layer.visible;
      this.emit('change');
      return true;
    }

    toggleLocked(index) {
      const layer = this.#layers[index];
      if (!layer) return false;
      layer.locked = !layer.locked;
      this.emit('change');
      return true;
    }

    setOpacity(index, opacity) {
      const layer = this.#layers[index];
      if (!layer) return false;
      layer.opacity = Math.max(0, Math.min(100, Math.round(Number(opacity) || 0)));
      this.emit('change');
      return true;
    }

    mergeDown() {
      if (this.#activeIndex <= 0 || this.#layers.length <= 1) return false;
      const upper = this.#layers[this.#activeIndex];
      const lower = this.#layers[this.#activeIndex - 1];
      const alpha = upper.visible ? upper.opacity / 100 : 0;

      if (alpha > 0) {
        for (let i = 0; i < lower.pixels.length; i += 1) {
          const top = upper.pixels[i];
          if (!top || top === EMPTY_COLOR) continue;
          if (alpha >= 0.99) {
            lower.pixels[i] = top;
          } else {
            const [tr, tg, tb] = hexToRgb(top);
            const [br, bg, bb] = hexToRgb(lower.pixels[i] ?? EMPTY_COLOR);
            const r = Math.round(br + (tr - br) * alpha);
            const g = Math.round(bg + (tg - bg) * alpha);
            const b = Math.round(bb + (tb - bb) * alpha);
            const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
            lower.pixels[i] = snapToPalette(hex);
          }
        }
      }

      this.#layers.splice(this.#activeIndex, 1);
      this.#activeIndex -= 1;
      this.emit('change');
      return true;
    }

    updateActivePixels(pixels) {
      if (this.activeLayer) this.activeLayer.pixels = [...pixels];
    }

    composite() {
      const len = this.#size * this.#size;
      const out = emptyCanvas(len);
      for (const layer of this.#layers) {
        if (!layer.visible || layer.opacity <= 0) continue;
        const alpha = layer.opacity / 100;
        for (let i = 0; i < len; i += 1) {
          const c = layer.pixels[i];
          if (!c || c === EMPTY_COLOR) continue;
          if (alpha >= 0.99) {
            out[i] = c;
          } else {
            const [tr, tg, tb] = hexToRgb(c);
            const [br, bg, bb] = hexToRgb(out[i]);
            const r = Math.round(br + (tr - br) * alpha);
            const g = Math.round(bg + (tg - bg) * alpha);
            const b = Math.round(bb + (tb - bb) * alpha);
            const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
            out[i] = snapToPalette(hex);
          }
        }
      }
      return out;
    }

    get count() { return this.#layers.length; }
    get activeIndex() { return this.#activeIndex; }
    get activeLayer() { return this.#layers[this.#activeIndex]; }
    all() { return this.#layers; }

    serialize() {
      return {
        activeIndex: this.#activeIndex,
        layers: this.#layers.map((l) => ({
          id: l.id,
          name: l.name,
          visible: l.visible,
          locked: l.locked,
          opacity: l.opacity,
          pixels: encodeSnapshot(l.pixels),
        })),
      };
    }

    restore(data) {
      if (!data || !Array.isArray(data.layers) || data.layers.length === 0) return false;
      const len = this.#size * this.#size;
      const list = [];
      for (const l of data.layers) {
        const pixels = typeof l.pixels === 'string'
          ? decodeSnapshot(l.pixels, len)
          : (Array.isArray(l.pixels) && l.pixels.length === len ? l.pixels.map(snapToPalette) : null);
        if (!pixels) return false;
        list.push({
          id: Number.isInteger(l.id) ? l.id : this.#nextId++,
          name: typeof l.name === 'string' && l.name.trim() ? l.name.trim().slice(0, 24) : `Layer ${list.length + 1}`,
          visible: typeof l.visible === 'boolean' ? l.visible : true,
          locked: typeof l.locked === 'boolean' ? l.locked : false,
          opacity: Number.isFinite(l.opacity) ? Math.max(0, Math.min(100, l.opacity)) : 100,
          pixels,
        });
      }
      this.#layers = list;
      this.#activeIndex = Math.max(0, Math.min(list.length - 1, Number(data.activeIndex) || 0));
      this.#nextId = list.reduce((max, l) => Math.max(max, l.id), 0) + 1;
      this.emit('change');
      return true;
    }
  }

  /* ------------------------------------------------------------------------
     ImageConverter: converts PNG/JPG images to a 16x16 palette pixel array
     using an offscreen HTMLCanvasElement (not used as drawing surface).
     ------------------------------------------------------------------------ */
  class ImageConverter {
    static readImageFile(file) {
      return new Promise((resolve, reject) => {
        if (!file || !/^image\/(png|jpeg)$/i.test(file.type || '')) {
          // Fallback to extension check if MIME type is empty
          if (!file || !/\.(png|jpe?g)$/i.test(file.name || '')) {
            reject(new Error('Please select a PNG or JPG image.'));
            return;
          }
        }
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not decode image.')); };
        img.src = url;
      });
    }

    static convert(img, size = 16, brightness = 0, threshold = 128) {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(img, 0, 0, size, size);

      const { data } = ctx.getImageData(0, 0, size, size);
      return ImageConverter.quantizeRgba(data, size, brightness, threshold);
    }

    static quantizeRgba(rgba, size = 16, brightness = 0, threshold = 128) {
      const out = [];
      const bShift = Number(brightness) || 0;
      const cutoff = Number(threshold) || 128;

      for (let i = 0; i < size * size; i += 1) {
        const off = i * 4;
        const a = rgba[off + 3];
        if (a < 64) {
          out.push(EMPTY_COLOR);
          continue;
        }
        const r = Math.max(0, Math.min(255, rgba[off] + bShift));
        const g = Math.max(0, Math.min(255, rgba[off + 1] + bShift));
        const b = Math.max(0, Math.min(255, rgba[off + 2] + bShift));
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;

        if (lum < cutoff * 0.45) {
          out.push(EMPTY_COLOR);
        } else if (g > r + 15 && g > b + 15) {
          const hex = `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
          out.push(snapToPalette(hex));
        } else if (lum >= cutoff) {
          const hex = `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
          out.push(snapToPalette(hex));
        } else {
          out.push(lum >= cutoff * 0.72 ? '#00993D' : '#0D2B18');
        }
      }
      return out;
    }
  }

  /* ------------------------------------------------------------------------
     SmartAssistant: local rule-based pixel art analyser (pure JS heuristics,
     no AI/ML). Analyses symmetry, isolated pixels, density, colour
     distribution, patterns, completeness, and actionable improvements.
     ------------------------------------------------------------------------ */
  class SmartAssistant {
    static analyze(pixels, size = 16) {
      const total = size * size;
      const paintedIndices = [];
      const colorCounts = new Map();

      for (let i = 0; i < total; i += 1) {
        const c = pixels[i] ?? EMPTY_COLOR;
        if (c !== EMPTY_COLOR) {
          paintedIndices.push(i);
          colorCounts.set(c, (colorCounts.get(c) ?? 0) + 1);
        }
      }

      const filled = paintedIndices.length;
      const densityPct = Math.round((filled / total) * 100);

      if (filled === 0) {
        return {
          filled: 0,
          densityPct: 0,
          symmetryLabel: 'Empty',
          hSymPct: 100,
          vSymPct: 100,
          isolated: [],
          colorDistribution: [],
          mostUsedColor: null,
          patterns: [],
          completenessPct: 0,
          tips: ['Draw on the 16×16 grid to see live rule-based analysis.'],
        };
      }

      // 1. Symmetry detection (over painted pixels and their mirror counterparts)
      let hMatches = 0;
      let vMatches = 0;
      let bothMatches = 0;
      for (const i of paintedIndices) {
        const x = i % size;
        const y = Math.floor(i / size);
        const hIdx = y * size + (size - 1 - x);
        const vIdx = (size - 1 - y) * size + x;
        const dIdx = (size - 1 - y) * size + (size - 1 - x);
        if (pixels[hIdx] === pixels[i]) hMatches += 1;
        if (pixels[vIdx] === pixels[i]) vMatches += 1;
        if (pixels[hIdx] === pixels[i] && pixels[vIdx] === pixels[i] && pixels[dIdx] === pixels[i]) bothMatches += 1;
      }
      const hSymPct = Math.round((hMatches / filled) * 100);
      const vSymPct = Math.round((vMatches / filled) * 100);
      const fourSymPct = Math.round((bothMatches / filled) * 100);

      let symmetryLabel = 'Asymmetric';
      if (fourSymPct === 100) symmetryLabel = '4-Way Symmetric';
      else if (hSymPct === 100) symmetryLabel = 'Horizontally Symmetric';
      else if (vSymPct === 100) symmetryLabel = 'Vertically Symmetric';
      else if (Math.max(hSymPct, vSymPct) >= 75) {
        symmetryLabel = hSymPct >= vSymPct ? `Near H-Sym (${hSymPct}%)` : `Near V-Sym (${vSymPct}%)`;
      }

      // 2. Isolated pixel detection (0 4-connected painted neighbours)
      const isolated = [];
      for (const i of paintedIndices) {
        const x = i % size;
        const y = Math.floor(i / size);
        const hasN =
          (x > 0 && pixels[i - 1] !== EMPTY_COLOR) ||
          (x < size - 1 && pixels[i + 1] !== EMPTY_COLOR) ||
          (y > 0 && pixels[i - size] !== EMPTY_COLOR) ||
          (y < size - 1 && pixels[i + size] !== EMPTY_COLOR);
        if (!hasN) isolated.push({ i, x, y });
      }

      // 3. Colour distribution
      const colorDistribution = [...colorCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([hex, count]) => ({
          hex,
          name: colorLabel(hex),
          count,
          pct: Math.round((count / filled) * 100),
        }));
      const mostUsedColor = colorDistribution[0] ?? null;

      // 4. Pattern detection (checkerboard pairs, diagonal stripes, straight runs)
      let checkerPairs = 0;
      let diagPairs = 0;
      let maxRun = 0;
      for (let y = 0; y < size; y += 1) {
        let run = 0;
        for (let x = 0; x < size; x += 1) {
          const i = y * size + x;
          const c = pixels[i];
          if (c !== EMPTY_COLOR) {
            run += 1;
            if (run > maxRun) maxRun = run;
            if (x < size - 1 && y < size - 1 && pixels[(y + 1) * size + (x + 1)] === c) diagPairs += 1;
            if (x < size - 1 && pixels[i + 1] === EMPTY_COLOR && y < size - 1 && pixels[(y + 1) * size + x] === EMPTY_COLOR && pixels[(y + 1) * size + (x + 1)] === c) {
              checkerPairs += 1;
            }
          } else {
            run = 0;
          }
        }
      }
      const patterns = [];
      if (checkerPairs >= 3) patterns.push('Checkerboard');
      if (diagPairs >= 4) patterns.push('Diagonal');
      if (maxRun >= 4) patterns.push(`Line (${maxRun}px)`);

      // 5. Completeness heuristic (coverage sweet spot + multi-shade + connected structure)
      const coverageScore = Math.min(50, Math.round((Math.min(filled, 110) / 110) * 50));
      const shadeScore = Math.min(25, colorDistribution.length * 10);
      const cleanScore = Math.round(25 * (1 - Math.min(1, isolated.length / Math.max(1, filled))));
      const completenessPct = Math.min(100, coverageScore + shadeScore + cleanScore);

      // 6. Rule-based improvement suggestions
      const tips = [];
      if (isolated.length > 0) {
        tips.push(`${isolated.length} isolated pixel${isolated.length === 1 ? '' : 's'} found — click "Clean Isolated" or connect them.`);
      }
      if (colorDistribution.length === 1 && filled >= 6) {
        tips.push('Only 1 shade used — add a lighter highlight (Mint Glow) or darker shadow (Emerald/Jade) for depth.');
      }
      if (hSymPct >= 70 && hSymPct < 100) {
        tips.push(`Almost horizontally symmetric (${hSymPct}%) — click "Mirror H" or toggle Symmetry (M).`);
      }
      if (filled < 16) {
        tips.push('Low pixel density — try expanding the silhouette or using Rectangle/Circle tools.');
      }
      if (tips.length === 0) {
        tips.push('Well-balanced sprite structure with clean pixel connections and shade contrast.');
      }

      return {
        filled,
        densityPct,
        symmetryLabel,
        hSymPct,
        vSymPct,
        isolated,
        colorDistribution,
        mostUsedColor,
        patterns,
        completenessPct,
        tips,
      };
    }
  }

  /* ------------------------------------------------------------------------
     CreativeAnalytics: tracks cumulative editing time, undo/redo counts,
     and live project metrics in LocalStorage.
     ------------------------------------------------------------------------ */
  class CreativeAnalytics {
    #key = 'pixelreplay:v1:analytics';
    #data = { editingSeconds: 0, undoCount: 0, redoCount: 0 };

    constructor() {
      this.#load();
    }

    #load() {
      try {
        const raw = localStorage.getItem(this.#key);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (Number.isFinite(parsed.editingSeconds)) this.#data.editingSeconds = Math.max(0, parsed.editingSeconds);
          if (Number.isFinite(parsed.undoCount)) this.#data.undoCount = Math.max(0, parsed.undoCount);
          if (Number.isFinite(parsed.redoCount)) this.#data.redoCount = Math.max(0, parsed.redoCount);
        }
      } catch {
        /* ignore corrupted analytics */
      }
    }

    #save() {
      try {
        localStorage.setItem(this.#key, JSON.stringify(this.#data));
      } catch {
        /* ignore quota errors */
      }
    }

    tickSecond() {
      this.#data.editingSeconds += 1;
      if (this.#data.editingSeconds % 5 === 0) this.#save();
    }

    recordUndo() { this.#data.undoCount += 1; this.#save(); }
    recordRedo() { this.#data.redoCount += 1; this.#save(); }

    get editingSeconds() { return this.#data.editingSeconds; }
    get undoCount() { return this.#data.undoCount; }
    get redoCount() { return this.#data.redoCount; }
  }

  /* ------------------------------------------------------------------------
     UTMTracker: captures utm_* query params for attribution & share links
     ------------------------------------------------------------------------ */
  class UTMTracker {
    #key = 'pixelreplay:v1:utm';
    #params = {};

    constructor() {
      this.#capture();
    }

    #capture() {
      const keys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
      try {
        const saved = localStorage.getItem(this.#key);
        if (saved) this.#params = JSON.parse(saved) || {};
      } catch {
        this.#params = {};
      }
      try {
        const qs = new URLSearchParams(window.location?.search || '');
        let updated = false;
        keys.forEach((k) => {
          const val = qs.get(k);
          if (val) { this.#params[k] = val; updated = true; }
        });
        if (updated) localStorage.setItem(this.#key, JSON.stringify(this.#params));
      } catch {
        /* ignore URLSearchParams errors */
      }
    }

    get params() { return { ...this.#params }; }
    get hasParams() { return Object.keys(this.#params).length > 0; }
    summary() {
      if (!this.hasParams) return '';
      return Object.entries(this.#params).map(([k, v]) => `${k.replace('utm_', '')}:${v}`).join(' · ');
    }
    appendToUrl(baseUrl) {
      try {
        const url = new URL(baseUrl);
        if (!url.searchParams.has('utm_source')) url.searchParams.set('utm_source', this.#params.utm_source || 'pixelreplay_app');
        if (!url.searchParams.has('utm_medium')) url.searchParams.set('utm_medium', this.#params.utm_medium || 'share_button');
        if (this.#params.utm_campaign && !url.searchParams.has('utm_campaign')) {
          url.searchParams.set('utm_campaign', this.#params.utm_campaign);
        }
        return url.toString();
      } catch {
        return baseUrl;
      }
    }
  }

  /* ------------------------------------------------------------------------
     Toast: short status messages
     ------------------------------------------------------------------------ */
  class Toast {
    #el;
    #timer = null;

    constructor(el) {
      this.#el = el;
    }

    show(message) {
      this.#el.textContent = message;
      this.#el.classList.add('is-visible');
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.#el.classList.remove('is-visible'), CONFIG.TOAST_MS);
    }
  }

  /* ------------------------------------------------------------------------
     PixelGrid: the 16x16 DOM pixel grid and drawing engine

     Structure
       - #root is a CSS Grid with 16 columns and 16 rows.
       - It holds exactly 256 <div class="pixel"> cells, created from JavaScript.
       - Every cell carries data-row, data-col, data-index and data-color.
       - #state is the internal 16 x 16 array: #state[row][col] is always a
         palette colour. Black (#000000) is the default and means "empty".
       - Input uses event delegation: ONE pointerdown listener on the grid serves
         all 256 cells, and drag painting reads the cell under the pointer.

     Tools: pencil, eraser (restores black), bucket (4-way flood fill), eyedropper.

     Events emitted:
       'strokestart'                         a tool action began
       'change'                              one or more pixels changed
       'strokeend' {changed, action, count, changes}  once per stroke; action: draw | erase | fill
       'pick' {index, color}                 eyedropper click
       'hover' {x, y} | null                 pixel under the cursor
     ------------------------------------------------------------------------ */
  class PixelGrid extends Emitter {
    #root;
    #size;
    #cells = [];  // flat list of DOM cells: #cells[row * size + col]
    #state;       // 2D pixel-state array: #state[row][col]
    #brush = { tool: CONFIG.DEFAULT_TOOL, color: CONFIG.DEFAULT_COLOR };

    #drawing = false;
    #erasing = false;
    #activePointer = null;
    #lastIndex = null;
    #strokeCount = 0;
    #strokeChanges = [];
    #strokeOriginMap = new Map();
    #shapeOrigin = null;
    #shapeBase = null;
    #symmetry = 'none';
    #readOnlyReason = null;
    #hoverIndex = null;

    constructor(root, size) {
      super();
      this.#root = root;
      this.#size = size;
      this.#state = Array.from({ length: size }, () => new Array(size).fill(EMPTY_COLOR));
      this.#build();
      this.#root.dataset.tool = this.#brush.tool;
      this.#root.dataset.grid = 'on';
      this.#root.dataset.symmetry = 'none';
      this.#bindEvents();
    }

    /* ---- Public API ---- */

    setBrush(partial) {
      this.#brush = { ...this.#brush, ...partial };
      if (partial.tool) this.#root.dataset.tool = partial.tool;
    }

    setSymmetry(mode) {
      if (!CONFIG.SYMMETRY_MODES.includes(mode)) return;
      this.#symmetry = mode;
      this.#root.dataset.symmetry = mode;
    }

    setReadOnly(reason = null) {
      this.#readOnlyReason = reason;
    }

    /** Display composited multi-layer pixels on DOM cells without mutating active layer #state. */
    setCompositeDisplay(compositePixels) {
      if (!Array.isArray(compositePixels) || compositePixels.length !== this.totalPixels) return;
      for (let i = 0; i < this.#cells.length; i += 1) {
        const c = compositePixels[i] ?? EMPTY_COLOR;
        const cell = this.#cells[i];
        cell.dataset.color = c;
        if (c === EMPTY_COLOR) {
          cell.style.removeProperty('--pixel-color');
          cell.classList.remove('is-filled');
        } else {
          cell.style.setProperty('--pixel-color', c);
          cell.classList.add('is-filled');
        }
      }
    }

    /** Non-destructive onion-skin overlay on empty cells only. Never mutates #state. */
    setOnionSkin(prevPixels, nextPixels) {
      for (let i = 0; i < this.#cells.length; i += 1) {
        const cell = this.#cells[i];
        const prevColor = prevPixels?.[i];
        const nextColor = nextPixels?.[i];
        if (this.#readPixel(i) !== EMPTY_COLOR) {
          delete cell.dataset.onion;
          cell.style.removeProperty('--onion-color');
          cell.style.removeProperty('--onion-opacity');
          continue;
        }
        if (prevColor && prevColor !== EMPTY_COLOR) {
          cell.dataset.onion = 'prev';
          cell.style.setProperty('--onion-color', prevColor);
          cell.style.setProperty('--onion-opacity', '0.26');
        } else if (nextColor && nextColor !== EMPTY_COLOR) {
          cell.dataset.onion = 'next';
          cell.style.setProperty('--onion-color', nextColor);
          cell.style.setProperty('--onion-opacity', '0.18');
        } else {
          delete cell.dataset.onion;
          cell.style.removeProperty('--onion-color');
          cell.style.removeProperty('--onion-opacity');
        }
      }
    }

    setGridVisible(visible) {
      this.#root.dataset.grid = visible ? 'on' : 'off';
    }

    /** The state as a flat list of 256 colours (row by row). History and storage use this shape. */
    getPixels() {
      return this.#state.flat();
    }

    /** Pixels that are not black. */
    countFilled() {
      return this.#state.flat().filter((c) => c !== EMPTY_COLOR).length;
    }

    get totalPixels() {
      return this.#size * this.#size;
    }

    /** True while a pencil or eraser stroke is in progress. */
    get isDrawing() {
      return this.#drawing;
    }

    /** Replace the whole canvas. Invalid data is ignored. Older saves are snapped to the palette. */
    loadPixels(pixels) {
      const valid =
        Array.isArray(pixels) &&
        pixels.length === this.totalPixels &&
        pixels.every((p) => p === null || (typeof p === 'string' && HEX_COLOR.test(p)));
      if (!valid) return false;

      pixels.forEach((color, index) => this.#setPixel(index, snapToPalette(color), false));
      this.emit('change');
      return true;
    }

    /** Turn every pixel black. Returns the list of cells that changed. */
    clear() {
      const changes = [];
      for (let index = 0; index < this.totalPixels; index += 1) {
        const prev = this.#readPixel(index);
        if (this.#setPixel(index, EMPTY_COLOR, false)) {
          changes.push({
            i: index,
            x: index % this.#size,
            y: Math.floor(index / this.#size),
            c: EMPTY_COLOR,
            prev,
          });
        }
      }
      this.emit('change');
      return changes;
    }

    /**
     * Verification: checks the live DOM, the CSS Grid and the state array.
     * Pass the list of allowed palette colours to also check the artwork uses only those.
     * Returns { ok, cells, rows, columns, checks[] }.
     */
    verify(allowedColors = null) {
      const size = this.#size;
      const expected = size * size;
      const cells = [...this.#root.querySelectorAll('.pixel')];
      const rows = new Set(cells.map((c) => c.dataset.row));
      const columns = new Set(cells.map((c) => c.dataset.col));
      const indexes = new Set(cells.map((c) => c.dataset.index));
      const style = getComputedStyle(this.#root);
      const tracks = (value) => (value && value !== 'none' ? value.trim().split(/\s+/).length : 0);

      const checks = [
        { name: `Exactly ${expected} cells`, pass: cells.length === expected, actual: cells.length },
        { name: `${size} rows`, pass: rows.size === size, actual: rows.size },
        { name: `${size} columns`, pass: columns.size === size, actual: columns.size },
        { name: 'Unique pixel indexes', pass: indexes.size === expected, actual: indexes.size },
        {
          name: 'Row, column and index agree',
          pass: cells.every((c, i) =>
            Number(c.dataset.index) === i &&
            Number(c.dataset.row) === Math.floor(i / size) &&
            Number(c.dataset.col) === i % size),
          actual: 'compared every cell',
        },
        {
          name: `State array is ${size} x ${size}`,
          pass: this.#state.length === size && this.#state.every((row) => row.length === size),
          actual: `${this.#state.length} x ${this.#state[0]?.length ?? 0}`,
        },
        {
          name: 'Cell colours match the state array',
          pass: cells.every((c, i) => c.dataset.color === this.#readPixel(i)),
          actual: 'compared every cell',
        },
        {
          name: 'Only palette colours are used',
          pass: !allowedColors || this.#state.flat().every((c) => allowedColors.includes(c)),
          actual: allowedColors ? [...new Set(this.#state.flat())].join(' ') : 'not checked',
        },
        {
          name: `CSS Grid has ${size} column tracks`,
          pass: tracks(style.gridTemplateColumns) === size,
          actual: tracks(style.gridTemplateColumns),
        },
        {
          name: `CSS Grid has ${size} row tracks`,
          pass: tracks(style.gridTemplateRows) === size,
          actual: tracks(style.gridTemplateRows),
        },
        {
          name: 'Cells are square',
          pass: cells.every((c) => Math.abs(c.offsetWidth - c.offsetHeight) <= 1),
          actual: 'compared every cell',
        },
      ];

      return {
        ok: checks.every((c) => c.pass),
        cells: cells.length,
        rows: rows.size,
        columns: columns.size,
        checks,
      };
    }

    /* ---- DOM construction ---- */

    #build() {
      const size = this.#size;
      const fragment = document.createDocumentFragment();

      for (let row = 0; row < size; row += 1) {
        for (let col = 0; col < size; col += 1) {
          const index = row * size + col;
          const cell = document.createElement('div');
          cell.className = 'pixel';
          cell.dataset.row = String(row);
          cell.dataset.col = String(col);
          cell.dataset.index = String(index);
          cell.dataset.color = EMPTY_COLOR;
          fragment.append(cell);
          this.#cells.push(cell);
        }
      }

      this.#root.style.setProperty('--grid-size', String(size));
      this.#root.replaceChildren(fragment);
    }

    /* ---- State helpers ---- */

    #readPixel(index) {
      return this.#state[Math.floor(index / this.#size)][index % this.#size];
    }

    #writePixel(index, color) {
      this.#state[Math.floor(index / this.#size)][index % this.#size] = color;
    }

    /* ---- Pointer input (mouse, pen and touch all use Pointer Events) ---- */

    #bindEvents() {
      const root = this.#root;

      // Event delegation: one listener on the grid handles all 256 cells.
      root.addEventListener('pointerdown', (e) => this.#onPointerDown(e));
      root.addEventListener('contextmenu', (e) => e.preventDefault());
      root.addEventListener('dragstart', (e) => e.preventDefault());
      root.addEventListener('lostpointercapture', (e) => this.#onPointerEnd(e));
      root.addEventListener('pointerleave', () => {
        if (!this.#drawing) this.#setHover(null);
      });

      // Move and release are heard on the window so a drag can leave the grid and finish cleanly.
      window.addEventListener('pointermove', (e) => this.#onPointerMove(e));
      window.addEventListener('pointerup', (e) => this.#onPointerEnd(e));
      window.addEventListener('pointercancel', (e) => this.#onPointerEnd(e));

      // Never leave a stroke stuck open if the window loses focus mid-drag.
      window.addEventListener('blur', () => this.#onPointerEnd({ pointerId: this.#activePointer }));

      // No accidental text selection while painting.
      window.addEventListener('selectstart', (e) => {
        if (this.#drawing) e.preventDefault();
      });
    }

    /**
     * Find the cell under a screen point. Touch pointers stay locked to the cell where
     * the touch began, so drag painting reads the element at the pointer position instead.
     */
    #indexFromPoint(x, y) {
      const cell = document.elementFromPoint(x, y)?.closest('.pixel');
      if (!cell || !this.#root.contains(cell)) return null;
      return Number(cell.dataset.index);
    }

    #onPointerDown(e) {
      if (this.#drawing) return; // a second finger or button must not restart the stroke

      const { tool } = this.#brush;
      if (tool === 'pan' || e.button === 1) return; // handled by viewport pan

      const paintsByDrag = tool === 'pencil' || tool === 'eraser' || PATTERN_TOOLS.has(tool);
      if (e.button !== 0 && !(e.button === 2 && paintsByDrag)) return;

      const index = this.#indexFromPoint(e.clientX, e.clientY);
      if (index === null) return;
      e.preventDefault();

      if (tool === 'eyedropper') {
        this.emit('pick', { index, color: this.#readPixel(index) });
        return;
      }
      if (this.#readOnlyReason) {
        this.emit('blocked', this.#readOnlyReason);
        return;
      }
      if (tool === 'bucket') {
        this.#fill(index);
        return;
      }

      this.#drawing = true;
      this.#activePointer = e.pointerId;
      this.#erasing = e.button === 2 || tool === 'eraser';
      this.#strokeCount = 0;
      this.#strokeChanges = [];
      this.#strokeOriginMap.clear();
      this.#lastIndex = null;
      this.#shapeOrigin = null;
      this.#shapeBase = null;
      document.documentElement.classList.add('is-drawing');

      // Capture keeps the drag alive even if the pointer leaves the grid or the window.
      try {
        this.#root.setPointerCapture(e.pointerId);
      } catch {
        /* unsupported: the window listeners still cover the drag */
      }

      this.emit('strokestart');

      if (SHAPE_TOOLS.has(tool) && !this.#erasing) {
        this.#shapeOrigin = index;
        this.#shapeBase = this.getPixels();
        this.#previewShape(index);
      } else {
        this.#applyAt(index);
      }
    }

    #onPointerMove(e) {
      if (this.#drawing && e.pointerId !== this.#activePointer) return;
      if (!this.#drawing && !this.#root.contains(e.target)) {
        this.#setHover(null);
        return;
      }

      const index = this.#indexFromPoint(e.clientX, e.clientY);
      this.#setHover(index);

      if (!this.#drawing || index === null || index === this.#lastIndex) return;
      if (this.#shapeBase) {
        this.#lastIndex = index;
        this.#previewShape(index);
      } else {
        this.#applyAt(index);
      }
    }

    /** Ends the stroke exactly once, whichever event (up, cancel, lost capture, blur) arrives first. */
    #onPointerEnd(e) {
      if (!this.#drawing || e.pointerId !== this.#activePointer) return;

      const pointerId = this.#activePointer;
      const tool = this.#brush.tool;
      const wasShape = Boolean(this.#shapeBase);
      let changes = this.#strokeChanges;
      let count = this.#strokeCount;

      if (wasShape) {
        changes = this.#collectDiff(this.#shapeBase);
        count = changes.length;
        this.#shapeBase = null;
        this.#shapeOrigin = null;
      } else if (this.#strokeOriginMap.size > 0) {
        changes = [];
        for (const [idx, prev] of this.#strokeOriginMap.entries()) {
          const c = this.#readPixel(idx);
          if (c !== prev) {
            changes.push({
              i: idx,
              x: idx % this.#size,
              y: Math.floor(idx / this.#size),
              c,
              prev,
            });
          }
        }
        count = changes.length;
        this.#strokeOriginMap.clear();
      }

      this.#drawing = false;
      this.#activePointer = null;
      this.#lastIndex = null;
      document.documentElement.classList.remove('is-drawing');

      try {
        if (this.#root.hasPointerCapture?.(pointerId)) this.#root.releasePointerCapture(pointerId);
      } catch {
        /* already released */
      }

      this.emit('strokeend', {
        changed: count > 0,
        action: this.#erasing ? 'erase' : 'draw',
        tool: this.#erasing ? 'eraser' : tool,
        count,
        changes,
      });
    }

    #setHover(index) {
      if (index === this.#hoverIndex) return;
      this.#hoverIndex = index;
      this.emit('hover', index === null ? null : { x: index % this.#size, y: Math.floor(index / this.#size) });
    }

    #mirrorIndices(index) {
      const size = this.#size;
      const x = index % size;
      const y = Math.floor(index / size);
      const out = [index];
      if (this.#symmetry === 'horizontal' || this.#symmetry === 'four-way') {
        out.push(y * size + (size - 1 - x));
      }
      if (this.#symmetry === 'vertical' || this.#symmetry === 'four-way') {
        out.push((size - 1 - y) * size + x);
      }
      if (this.#symmetry === 'four-way') {
        out.push((size - 1 - y) * size + (size - 1 - x));
      }
      return [...new Set(out)];
    }

    #footprint(index) {
      const size = this.#size;
      const cx = index % size;
      const cy = Math.floor(index / size);
      const list = [];
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx >= 0 && nx < size && ny >= 0 && ny < size) list.push(ny * size + nx);
        }
      }
      return list;
    }

    #patternColor(x, y, tool, baseColor) {
      if (tool === 'pattern') return (x - y + this.#size) % 3 === 0 ? baseColor : null;
      if (tool === 'checker') return (x + y) % 2 === 0 ? baseColor : EMPTY_COLOR;
      if (tool === 'dither') return BAYER_4X4[y % 4][x % 4] < 8 ? baseColor : EMPTY_COLOR;
      return baseColor;
    }

    /** Apply the brush at a cell, filling any cells skipped by a fast drag. */
    #applyAt(index) {
      const path = this.#lastIndex === null ? [index] : this.#lineBetween(this.#lastIndex, index);
      const tool = this.#erasing ? 'eraser' : this.#brush.tool;
      const baseColor = this.#erasing ? EMPTY_COLOR : this.#brush.color;
      let changed = 0;

      path.forEach((centerIdx) => {
        const rawCells = PATTERN_TOOLS.has(tool) ? this.#footprint(centerIdx) : [centerIdx];
        rawCells.forEach((cellIdx) => {
          this.#mirrorIndices(cellIdx).forEach((i) => {
            const x = i % this.#size;
            const y = Math.floor(i / this.#size);
            const targetColor = PATTERN_TOOLS.has(tool)
              ? this.#patternColor(x, y, tool, baseColor)
              : baseColor;
            if (targetColor === null) return;

            if (!this.#strokeOriginMap.has(i)) this.#strokeOriginMap.set(i, this.#readPixel(i));
            if (this.#setPixel(i, targetColor, true)) changed += 1;
          });
        });
      });

      this.#lastIndex = index;
      if (changed > 0) {
        this.#strokeCount += changed;
        this.emit('change');
      }
    }

    #previewShape(targetIndex) {
      const base = this.#shapeBase;
      const origin = this.#shapeOrigin;
      if (!base || origin === null) return;

      for (let i = 0; i < this.totalPixels; i += 1) {
        this.#setPixel(i, base[i], false);
      }

      const rawIndices = this.#computeShapeIndices(this.#brush.tool, origin, targetIndex);
      const color = this.#brush.color;
      rawIndices.forEach((idx) => {
        this.#mirrorIndices(idx).forEach((mIdx) => {
          this.#setPixel(mIdx, color, false);
        });
      });
      this.emit('change');
    }

    #collectDiff(basePixels) {
      const changes = [];
      for (let i = 0; i < this.totalPixels; i += 1) {
        const c = this.#readPixel(i);
        if (c !== basePixels[i]) {
          changes.push({
            i,
            x: i % this.#size,
            y: Math.floor(i / this.#size),
            c,
            prev: basePixels[i],
          });
        }
      }
      return changes;
    }

    #computeShapeIndices(tool, from, to) {
      const size = this.#size;
      const x0 = from % size;
      const y0 = Math.floor(from / size);
      const x1 = to % size;
      const y1 = Math.floor(to / size);

      if (tool === 'line') return this.#lineBetween(from, to);

      if (tool === 'rect' || tool === 'rect-fill') {
        const minX = Math.min(x0, x1);
        const maxX = Math.max(x0, x1);
        const minY = Math.min(y0, y1);
        const maxY = Math.max(y0, y1);
        const out = [];
        for (let y = minY; y <= maxY; y += 1) {
          for (let x = minX; x <= maxX; x += 1) {
            if (tool === 'rect-fill' || x === minX || x === maxX || y === minY || y === maxY) {
              out.push(y * size + x);
            }
          }
        }
        return out;
      }

      if (tool === 'circle' || tool === 'circle-fill') {
        const r = Math.round(Math.hypot(x1 - x0, y1 - y0));
        const out = new Set();
        const plot = (px, py) => {
          if (px >= 0 && px < size && py >= 0 && py < size) out.add(py * size + px);
        };

        if (tool === 'circle-fill') {
          const thresh = r * r + r * 0.25;
          for (let dy = -r; dy <= r; dy += 1) {
            for (let dx = -r; dx <= r; dx += 1) {
              if (dx * dx + dy * dy <= thresh) plot(x0 + dx, y0 + dy);
            }
          }
          return [...out];
        }

        // Midpoint circle outline
        let x = r;
        let y = 0;
        let err = 1 - x;
        while (x >= y) {
          plot(x0 + x, y0 + y);
          plot(x0 + y, y0 + x);
          plot(x0 - y, y0 + x);
          plot(x0 - x, y0 + y);
          plot(x0 - x, y0 - y);
          plot(x0 - y, y0 - x);
          plot(x0 + y, y0 - x);
          plot(x0 + x, y0 - y);
          y += 1;
          if (err < 0) err += 2 * y + 1;
          else { x -= 1; err += 2 * (y - x + 1); }
        }
        return [...out];
      }

      return [];
    }

    /**
     * Flood fill the connected area (4-directional: up, down, left, right).
     * Every cell is queued at most once (the `seen` set), so the loop always ends
     * after at most 256 steps, and a fill with the colour already there does nothing.
     */
    #fill(index) {
      const size = this.#size;
      const target = this.#readPixel(index);
      const color = this.#brush.color;
      let count = 0;
      const changes = [];

      this.emit('strokestart');

      if (target !== color) {
        const queue = [index];
        const seen = new Set(queue);

        while (queue.length > 0) {
          const i = queue.pop();
          const prev = this.#readPixel(i);
          this.#setPixel(i, color, true);
          changes.push({
            i,
            x: i % size,
            y: Math.floor(i / size),
            c: color,
            prev,
          });
          count += 1;

          const x = i % size;
          const y = Math.floor(i / size);
          const neighbours = [
            x > 0 ? i - 1 : -1,
            x < size - 1 ? i + 1 : -1,
            y > 0 ? i - size : -1,
            y < size - 1 ? i + size : -1,
          ];
          neighbours.forEach((n) => {
            if (n >= 0 && !seen.has(n) && this.#readPixel(n) === target) {
              seen.add(n);
              queue.push(n);
            }
          });
        }
      }

      if (count > 0) this.emit('change');
      this.emit('strokeend', { changed: count > 0, action: 'fill', count, changes });
    }

    /** Bresenham line between two cell indexes. */
    #lineBetween(from, to) {
      const size = this.#size;
      let x0 = from % size;
      let y0 = Math.floor(from / size);
      const x1 = to % size;
      const y1 = Math.floor(to / size);

      const dx = Math.abs(x1 - x0);
      const dy = -Math.abs(y1 - y0);
      const sx = x0 < x1 ? 1 : -1;
      const sy = y0 < y1 ? 1 : -1;
      let err = dx + dy;
      const path = [];

      while (true) {
        path.push(y0 * size + x0);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
      }
      return path;
    }

    /* ---- Rendering ---- */

    /** Update one pixel in the state array and its DOM cell. Returns true if the value changed. */
    #setPixel(index, color, animate) {
      if (this.#readPixel(index) === color) return false;
      this.#writePixel(index, color);

      const cell = this.#cells[index];
      cell.dataset.color = color;

      if (color === EMPTY_COLOR) {
        cell.style.removeProperty('--pixel-color');
        cell.classList.remove('is-filled', 'is-popping');
      } else {
        cell.style.setProperty('--pixel-color', color);
        cell.classList.add('is-filled');
        if (animate) this.#pop(cell);
      }
      return true;
    }

    #pop(cell) {
      cell.classList.remove('is-popping');
      void cell.offsetWidth; // restart the animation
      cell.classList.add('is-popping');
      cell.addEventListener('animationend', () => cell.classList.remove('is-popping'), { once: true });
    }
  }

  /* ------------------------------------------------------------------------
     App: connects the grid to the interface
     ------------------------------------------------------------------------ */
  class App {
    #grid;
    #storage;
    #history;
    #events;
    #replay;
    #frames;
    #layers;
    #layerSnapshots = [];
    #analytics;
    #utm;
    #lastIsolated = [];
    #converterImg = null;
    #converterPixels = null;
    #cmdSelectedIndex = 0;
    #cmdMatches = [];
    #tplState = {
      category: 'all',
      search: '',
      sort: 'default',
      previewing: null,
      favorites: new Set(),
      recent: [],
    };
    #toast;
    #els;

    #state = {
      projectId: makeProjectId(),
      tool: CONFIG.DEFAULT_TOOL,
      color: CONFIG.DEFAULT_COLOR,
      symmetry: 'none',
      projectName: CONFIG.DEFAULT_PROJECT_NAME,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastAction: 'No actions yet',
      saveState: 'saved',
    };
    #viewport = {
      zoom: CONFIG.DEFAULT_ZOOM,
      panX: 0,
      panY: 0,
      panning: false,
      pointerId: null,
      startX: 0,
      startY: 0,
      origX: 0,
      origY: 0,
    };
    #settings = { ...CONFIG.DEFAULT_SETTINGS };

    #clearArmed = false;
    #clearTimer = null;
    #demo = { active: false, step: 0, auto: false, timers: [] };
    #anim = {
      playing: false,
      loop: true,
      fps: 8,
      previewIndex: 0,
      timer: null,
      token: 0,
      onion: false,
      onionPrev: true,
      onionNext: true,
    };

    constructor() {
      const $ = (selector) => document.querySelector(selector);
      const $$ = (selector) => [...document.querySelectorAll(selector)];

      this.#els = {
        grid: $('#pixel-grid'),
        stageViewport: $('#stage-viewport'),
        stageHint: $('#stage-hint'),
        toolButtons: $$('[data-tool]'),
        symmetryBtn: $('#symmetry-btn'),
        symmetryButtons: $$('[data-symmetry]'),
        zoomOutBtn: $('#zoom-out-btn'),
        zoomSlider: $('#zoom-slider'),
        zoomInBtn: $('#zoom-in-btn'),
        zoomFitBtn: $('#zoom-fit-btn'),
        zoomReadout: $('#zoom-readout'),
        gridToggle: $('#grid-toggle'),
        clearBtn: $('#clear-btn'),
        undoBtn: $('#undo-btn'),
        redoBtn: $('#redo-btn'),
        templatesBtn: $('#templates-btn'),
        converterBtn: $('#converter-btn'),
        newProjectBtn: $('#new-project-btn'),
        projectsBtn: $('#projects-btn'),
        saveBtn: $('#save-btn'),
        exportBtn: $('#export-btn'),
        demoBtn: $('#demo-btn'),
        cmdBtn: $('#cmd-btn'),
        themeToggle: $('#theme-toggle'),
        mobileMenuBtn: $('#mobile-menu-btn'),
        mobileDrawer: $('#mobile-drawer'),
        mobileProjectsBtn: $('#mobile-projects-btn'),
        mobileExportBtn: $('#mobile-export-btn'),
        mobileContactBtn: $('#mobile-contact-btn'),
        siteSearch: $('#site-search'),
        siteSearchResults: $('#site-search-results'),
        scrollProgress: $('#scroll-progress'),
        appLoader: $('#app-loader'),
        backToTop: $('#back-to-top'),
        floatingContactBtn: $('#floating-contact-btn'),
        cookieBanner: $('#cookie-banner'),
        cookieAcceptBtn: $('#cookie-accept-btn'),
        cookieDeclineBtn: $('#cookie-decline-btn'),
        utmBadge: $('#utm-badge'),
        copyShareLinkBtn: $('#copy-share-link-btn'),
        footerPrintBtn: $('#footer-print-btn'),
        contactDialog: $('#contact-dialog'),
        contactForm: $('#contact-form'),
        contactName: $('#contact-name'),
        contactEmail: $('#contact-email'),
        contactPasscode: $('#contact-passcode'),
        contactPassToggle: $('#contact-pass-toggle'),
        contactMessage: $('#contact-message'),
        contactStatus: $('#contact-status'),
        settingsBtn: $('#settings-btn'),
        demoBar: $('#demo-bar'),
        demoStepNum: $('#demo-step-num'),
        demoStepTotal: $('#demo-step-total'),
        demoTitle: $('#demo-title'),
        demoDesc: $('#demo-desc'),
        demoPrevBtn: $('#demo-prev-btn'),
        demoNextBtn: $('#demo-next-btn'),
        demoAutoBtn: $('#demo-auto-btn'),
        demoExitBtn: $('#demo-exit-btn'),
        projectName: $('#project-name'),
        saveState: $('#save-state'),
        saveStateText: $('#save-state-text'),
        canvasSizeLabels: $$('[data-bind="canvas-size"]'),
        palette: $('#palette'),
        swatches: [],
        statPixels: $('#stat-pixels'),
        statCoverage: $('#stat-coverage'),
        statEmpty: $('#stat-empty'),
        statColors: $('#stat-colors'),
        statStrokes: $('#stat-strokes'),
        statHistory: $('#stat-history'),
        historyReadout: $('#history-readout'),
        meterFill: $('#meter-fill'),
        infoTotal: $('#info-total'),
        infoGrid: $('#info-grid'),
        infoVerify: $('#info-verify'),
        drawTool: $('#draw-tool'),
        drawChip: $('#draw-chip'),
        drawColor: $('#draw-color'),
        drawCursor: $('#draw-cursor'),
        drawLast: $('#draw-last'),
        activeChip: $('#active-chip'),
        activeName: $('#active-name'),
        activeHex: $('#active-hex'),
        canvasWell: $('#canvas-well'),
        replayGrid: $('#replay-grid'),
        replayBannerText: $('#replay-banner-text'),
        dockStatus: $('#dock-status'),
        replayPlayBtn: $('#replay-play-btn'),
        replayStopBtn: $('#replay-stop-btn'),
        replayRestartBtn: $('#replay-restart-btn'),
        replaySpeed: $('#replay-speed'),
        replayElapsed: $('#replay-elapsed'),
        replayDuration: $('#replay-duration'),
        replayScrubber: $('#replay-scrubber'),
        replayCurrent: $('#replay-current'),
        replayTotal: $('#replay-total'),
        replayActionNote: $('#replay-action-note'),
        dockStrokes: $('#dock-strokes'),
        exportDialog: $('#export-dialog'),
        exportRadios: $$('input[name="export-size"]'),
        exportTransparent: $('#export-transparent'),
        exportBg: $('#export-bg'),
        exportFps: $('#export-fps'),
        exportDims: $('#export-dims'),
        exportSummary: $('#export-summary'),
        exportCopySummary: $('#export-copy-summary'),
        exportProgressWrap: $('#export-progress-wrap'),
        exportProgressBar: $('#export-progress-bar'),
        exportProgressText: $('#export-progress-text'),
        exportDownload: $('#export-download'),
        exportGifBtn: $('#export-gif-btn'),
        exportSheetBtn: $('#export-sheet-btn'),
        exportTimelapseBtn: $('#export-timelapse-btn'),
        exportProjectJson: $('#export-project-json'),
        exportHistoryJson: $('#export-history-json'),
        projectsDialog: $('#projects-dialog'),
        projectsSearch: $('#projects-search'),
        projectsSort: $('#projects-sort'),
        projectsNewBtn: $('#projects-new-btn'),
        projectsList: $('#projects-list'),
        importJsonInput: $('#import-json-input'),
        importJsonBtn: $('#import-json-btn'),
        cmdDialog: $('#cmd-dialog'),
        cmdInput: $('#cmd-input'),
        cmdList: $('#cmd-list'),
        templatesDialog: $('#templates-dialog'),
        templateGrid: $('#template-grid'),
        tplCountBadge: $('#tpl-count-badge'),
        tplSearch: $('#tpl-search'),
        tplSort: $('#tpl-sort'),
        tplCategories: $('#tpl-categories'),
        tplPreviewDialog: $('#tpl-preview-dialog'),
        tplPreviewCanvas: $('#tpl-preview-canvas'),
        tplPreviewCat: $('#tpl-preview-cat'),
        tplPreviewName: $('#tpl-preview-name'),
        tplPreviewMeta: $('#tpl-preview-meta'),
        tplFavBtn: $('#tpl-fav-btn'),
        tplDupBtn: $('#tpl-dup-btn'),
        tplResetBtn: $('#tpl-reset-btn'),
        tplLoadBtn: $('#tpl-load-btn'),
        confirmDialog: $('#confirm-dialog'),
        confirmTitle: $('#confirm-title'),
        confirmMessage: $('#confirm-message'),
        confirmOk: $('#confirm-ok'),
        confirmCancel: $('#confirm-cancel'),
        confirmCancelX: $('#confirm-cancel-x'),
        settingsDialog: $('#settings-dialog'),
        setGrid: $('#set-grid'),
        setTilt: $('#set-tilt'),
        setAutosave: $('#set-autosave'),
        animFrameCount: $('#anim-frame-count'),
        animNewFrame: $('#anim-new-frame'),
        animDupFrame: $('#anim-dup-frame'),
        animDelFrame: $('#anim-del-frame'),
        animMoveLeft: $('#anim-move-left'),
        animMoveRight: $('#anim-move-right'),
        animPlayBtn: $('#anim-play-btn'),
        animStopBtn: $('#anim-stop-btn'),
        animLoopBtn: $('#anim-loop-btn'),
        animFps: $('#anim-fps'),
        animFrameDuration: $('#anim-frame-duration'),
        animOnionBtn: $('#anim-onion-btn'),
        animOnionPrev: $('#anim-onion-prev'),
        animOnionNext: $('#anim-onion-next'),
        animExportSheet: $('#anim-export-sheet'),
        animExportGif: $('#anim-export-gif'),
        animPreviewCanvas: $('#anim-preview-canvas'),
        animPreviewLabel: $('#anim-preview-label'),
        animTimeline: $('#anim-timeline'),
        layerAddBtn: $('#layer-add-btn'),
        layerUpBtn: $('#layer-up-btn'),
        layerDownBtn: $('#layer-down-btn'),
        layerMergeBtn: $('#layer-merge-btn'),
        layerDelBtn: $('#layer-del-btn'),
        layerOpacity: $('#layer-opacity'),
        layerOpacityVal: $('#layer-opacity-val'),
        layersList: $('#layers-list'),
        converterDialog: $('#converter-dialog'),
        converterFile: $('#converter-file'),
        converterPickBtn: $('#converter-pick-btn'),
        converterFilename: $('#converter-filename'),
        converterPreview: $('#converter-preview'),
        converterBrightness: $('#converter-brightness'),
        converterBrightnessVal: $('#converter-brightness-val'),
        converterThreshold: $('#converter-threshold'),
        converterThresholdVal: $('#converter-threshold-val'),
        converterApplyBtn: $('#converter-apply-btn'),
        assistSymmetry: $('#assist-symmetry'),
        assistIsolated: $('#assist-isolated'),
        assistDensity: $('#assist-density'),
        assistPatterns: $('#assist-patterns'),
        assistCompleteness: $('#assist-completeness'),
        assistColors: $('#assist-colors'),
        assistTips: $('#assist-tips'),
        assistCleanBtn: $('#assist-clean-btn'),
        assistMirrorBtn: $('#assist-mirror-btn'),
        assistCheckerBtn: $('#assist-checker-btn'),
        anProjects: $('#an-projects'),
        anStrokes: $('#an-strokes'),
        anPixels: $('#an-pixels'),
        anTime: $('#an-time'),
        anColorChip: $('#an-color-chip'),
        anColor: $('#an-color'),
        anUndoRedo: $('#an-undo-redo'),
        anFrames: $('#an-frames'),
        anAvgFrame: $('#an-avg-frame'),
        anReplayDur: $('#an-replay-dur'),
      };

      this.#grid = new PixelGrid(this.#els.grid, CONFIG.GRID_SIZE);
      this.#storage = new StorageService(CONFIG.STORAGE_KEY);
      this.#history = new HistoryManager(CONFIG.HISTORY_LIMIT, emptyCanvas(CONFIG.GRID_SIZE * CONFIG.GRID_SIZE));
      this.#events = new DrawingEventLog();
      this.#replay = new TimeLapseEngine(this.#els.replayGrid, CONFIG.GRID_SIZE);
      this.#frames = new FrameManager(CONFIG.GRID_SIZE, CONFIG.HISTORY_LIMIT, 125);
      this.#layers = new LayerManager(CONFIG.GRID_SIZE);
      this.#layerSnapshots = [this.#layers.serialize()];
      this.#analytics = new CreativeAnalytics();
      this.#utm = new UTMTracker();
      this.#toast = new Toast($('#toast'));
    }

    init() {
      this.#renderPalette();
      this.#restoreSession();

      this.#bindToolbar();
      this.#bindViewport();
      this.#bindHeader();
      this.#bindGrid();
      this.#bindReplay();
      this.#bindAnimation();
      this.#bindLayers();
      this.#bindConverter();
      this.#bindAssistant();
      this.#bindDemo();
      this.#bindTemplates();
      this.#bindDialogs();
      this.#bindCommandPalette();
      this.#bindSiteFeatures();
      this.#bindShortcuts();

      this.#grid.setBrush({ tool: this.#state.tool, color: this.#state.color });
      this.#applySettings();
      this.#syncReplayEvents();
      this.#syncAll();
      this.verifyGrid();

      this.#storage.initProjects().then(() => {
        this.#syncStats();
        if (this.#els.projectsDialog.open) this.#renderProjectsList();
      });
    }

    /** Runs the grid checks (256 cells, 16 rows, 16 columns and more) and reports the result. */
    verifyGrid() {
      const report = this.#grid.verify(PALETTE_HEXES);
      if (report.ok) {
        console.info(`[PixelReplay] Grid verification passed: ${report.cells} cells, ${report.rows} rows, ${report.columns} columns`);
      } else {
        console.error('[PixelReplay] Grid verification FAILED');
        console.table(report.checks);
      }
      this.#els.infoVerify.textContent = report.ok ? 'Passed' : 'Failed';
      return report;
    }

    /* ---- Palette ---- */

    #renderPalette() {
      const fragment = document.createDocumentFragment();

      CONFIG.PALETTE.forEach(({ name, hex, key }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'swatch';
        btn.dataset.color = hex;
        btn.style.setProperty('--swatch', hex);
        btn.setAttribute('aria-label', name);
        btn.setAttribute('aria-pressed', 'false');
        btn.dataset.tooltip = `${name} ${hex}${key ? ` (${key})` : ''}`;
        btn.dataset.tip = 'top';
        btn.addEventListener('click', () => this.#setColor(hex));
        fragment.append(btn);
      });

      this.#els.palette.append(fragment);
      this.#els.swatches = [...this.#els.palette.querySelectorAll('.swatch')];
    }

    /* ---- Persistence ---- */

    #restoreSession() {
      const saved = this.#storage.load();
      if (!saved) return;

      this.#grid.loadPixels(saved.pixels);
      this.#restoreHistory(saved);
      if (saved.layers && this.#layers.restore(saved.layers)) {
        this.#grid.loadPixels(this.#layers.activeLayer.pixels);
      } else {
        this.#layers.reset(this.#grid.getPixels());
      }
      this.#layerSnapshots = new Array(this.#history.total).fill(null);
      this.#layerSnapshots[this.#history.index] = this.#layers.serialize();
      if (!saved.frames || !this.#frames.restore(saved.frames)) {
        this.#frames.reset(this.#layers.composite());
      } else {
        this.#grid.loadPixels(this.#layers.activeLayer.pixels);
      }
      if (typeof saved.projectId === 'string' && saved.projectId.trim()) {
        this.#state.projectId = saved.projectId;
      }
      if (typeof saved.projectName === 'string' && saved.projectName.trim()) {
        this.#state.projectName = saved.projectName.slice(0, CONFIG.PROJECT_NAME_MAX);
      }
      if (typeof saved.createdAt === 'string') this.#state.createdAt = saved.createdAt;
      if (typeof saved.updatedAt === 'string') this.#state.updatedAt = saved.updatedAt;
      if (saved.settings && typeof saved.settings === 'object') {
        Object.keys(CONFIG.DEFAULT_SETTINGS).forEach((key) => {
          if (typeof saved.settings[key] === 'boolean') this.#settings[key] = saved.settings[key];
        });
      }
    }

    /** Bring back the saved timeline. Older saves (no history) become: blank canvas, then the saved artwork. */
    #restoreHistory(saved) {
      if (this.#history.restore(saved.history, this.#grid.totalPixels)) {
        this.#events.load(saved.events); // ignored if invalid, then padded below
        this.#alignEvents();
        this.#grid.loadPixels(this.#history.current()); // the timeline is the source of truth
        return;
      }
      if (this.#history.saveState(this.#grid.getPixels())) {
        this.#events.record({ action: 'restored', label: 'Restored saved artwork', tool: null, color: null, changes: [] });
      }
    }

    #persist(saveToLibrary = true) {
      this.#state.updatedAt = new Date().toISOString();
      this.#layers.updateActivePixels(this.#grid.getPixels());
      const composite = this.#layers.composite();
      const payload = {
        projectId: this.#state.projectId,
        pixels: composite,
        history: this.#history.serialize(),
        events: this.#events.serialize(),
        frames: this.#frames.serialize(),
        layers: this.#layers.serialize(),
        projectName: this.#state.projectName,
        createdAt: this.#state.createdAt,
        updatedAt: this.#state.updatedAt,
        settings: this.#settings,
      };
      const ok = this.#storage.save(payload);
      if (ok && saveToLibrary) {
        this.#storage.saveProjectEntry({
          id: this.#state.projectId,
          name: this.#state.projectName,
          pixels: payload.pixels,
          history: payload.history,
          events: payload.events,
          createdAt: this.#state.createdAt,
          updatedAt: this.#state.updatedAt,
          paintedCount: this.#grid.countFilled(),
          strokeCount: this.#events.countBy(['draw', 'erase', 'fill']),
        });
      }
      this.#setSaveState(ok ? 'saved' : 'error');
      return ok;
    }

    /** Called after any change: autosave when enabled, otherwise flag it as unsaved. */
    #markChanged() {
      this.#state.updatedAt = new Date().toISOString();
      if (this.#settings.autosave) this.#persist(true);
      else this.#setSaveState('dirty');
    }

    #setSaveState(state) {
      this.#state.saveState = state;
      this.#els.saveState.dataset.state = state;
      this.#els.saveStateText.textContent = CONFIG.SAVE_LABELS[state];
    }

    #save() {
      this.#commitProjectName();
      if (this.#persist(true)) this.#toast.show('Project saved');
      else this.#toast.show('Could not save. Browser storage may be blocked.');
    }

    #needsOverwriteConfirm() {
      return this.#state.saveState === 'dirty' || this.#grid.countFilled() > 0;
    }

    #confirm(title, message, okLabel = 'Continue') {
      const { confirmDialog, confirmTitle, confirmMessage, confirmOk, confirmCancel, confirmCancelX } = this.#els;
      confirmTitle.textContent = title;
      confirmMessage.textContent = message;
      confirmOk.textContent = okLabel;

      return new Promise((resolve) => {
        const cleanup = (result) => {
          confirmOk.removeEventListener('click', onOk);
          confirmCancel.removeEventListener('click', onCancel);
          confirmCancelX.removeEventListener('click', onCancel);
          confirmDialog.removeEventListener('cancel', onCancel);
          confirmDialog.removeEventListener('click', onBackdrop);
          if (confirmDialog.open) confirmDialog.close();
          resolve(result);
        };
        const onOk = () => cleanup(true);
        const onCancel = () => cleanup(false);
        const onBackdrop = (e) => { if (e.target === confirmDialog) cleanup(false); };

        confirmOk.addEventListener('click', onOk);
        confirmCancel.addEventListener('click', onCancel);
        confirmCancelX.addEventListener('click', onCancel);
        confirmDialog.addEventListener('cancel', onCancel);
        confirmDialog.addEventListener('click', onBackdrop);
        this.#openDialog(confirmDialog);
      });
    }

    async #newProject() {
      if (this.#needsOverwriteConfirm()) {
        const ok = await this.#confirm(
          'Create new project?',
          'Starting a new project will clear the current canvas. Make sure your current work is saved if you want to keep it.',
          'Create New'
        );
        if (!ok) return;
      }

      if (this.#replay.state !== 'idle') this.#replay.stop();
      const now = new Date().toISOString();
      this.#state.projectId = makeProjectId();
      this.#state.projectName = CONFIG.DEFAULT_PROJECT_NAME;
      this.#state.createdAt = now;
      this.#state.updatedAt = now;
      this.#state.lastAction = 'Created new project';

      const blank = emptyCanvas(this.#grid.totalPixels);
      this.#grid.loadPixels(blank);
      this.#history.resetHistory(blank);
      this.#events.truncate(0);
      this.#layers.reset(blank);
      this.#layerSnapshots = [this.#layers.serialize()];
      this.#frames.reset(blank);
      this.#stopAnim();
      this.#persist(false);
      this.#syncReplayEvents();
      this.#syncAll();
      this.#toast.show('Created new project');
    }

    #openProjects() {
      this.#renderProjectsList();
      this.#openDialog(this.#els.projectsDialog);
    }

    #renderProjectsList() {
      const listEl = this.#els.projectsList;
      const query = (this.#els.projectsSearch?.value ?? '').trim().toLowerCase();
      const sortBy = this.#els.projectsSort?.value ?? 'updated';
      let projects = this.#storage.loadProjects();

      if (query) {
        projects = projects.filter((p) => (p.name || CONFIG.DEFAULT_PROJECT_NAME).toLowerCase().includes(query));
      }

      projects.sort((a, b) => {
        if (sortBy === 'name') return (a.name || '').localeCompare(b.name || '');
        if (sortBy === 'strokes') return (b.strokeCount ?? 0) - (a.strokeCount ?? 0);
        if (sortBy === 'pixels') return (b.paintedCount ?? 0) - (a.paintedCount ?? 0);
        return Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0);
      });

      if (projects.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'projects-empty';
        empty.textContent = query
          ? `No projects matching "${query}".`
          : 'No saved projects yet. Click Save or import a Project JSON file.';
        listEl.replaceChildren(empty);
        return;
      }

      const size = CONFIG.GRID_SIZE;
      const fragment = document.createDocumentFragment();
      projects.forEach((proj) => {
        const item = document.createElement('div');
        item.className = 'project-item';
        if (proj.id === this.#state.projectId) item.classList.add('is-current');
        item.setAttribute('role', 'listitem');

        const thumb = document.createElement('canvas');
        thumb.className = 'project-thumb';
        thumb.width = size;
        thumb.height = size;
        const ctx = thumb.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        (proj.pixels || []).forEach((c, i) => {
          ctx.fillStyle = c || EMPTY_COLOR;
          ctx.fillRect(i % size, Math.floor(i / size), 1, 1);
        });

        const info = document.createElement('div');
        info.className = 'project-item-info';

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'project-rename-input';
        nameInput.value = proj.name || CONFIG.DEFAULT_PROJECT_NAME;
        nameInput.maxLength = CONFIG.PROJECT_NAME_MAX;
        nameInput.setAttribute('aria-label', `Rename ${nameInput.value}`);
        nameInput.addEventListener('blur', () => {
          const clean = nameInput.value.trim().slice(0, CONFIG.PROJECT_NAME_MAX) || CONFIG.DEFAULT_PROJECT_NAME;
          nameInput.value = clean;
          if (clean !== proj.name) {
            proj.name = clean;
            proj.updatedAt = new Date().toISOString();
            this.#storage.saveProjectEntry(proj);
            if (proj.id === this.#state.projectId) {
              this.#state.projectName = clean;
              this.#els.projectName.value = clean;
            }
            this.#toast.show(`Renamed to "${clean}"`);
          }
        });
        nameInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') nameInput.blur();
          else if (e.key === 'Escape') { nameInput.value = proj.name || CONFIG.DEFAULT_PROJECT_NAME; nameInput.blur(); }
        });

        const meta = document.createElement('span');
        meta.className = 'project-item-meta';
        const date = proj.updatedAt ? new Date(proj.updatedAt).toLocaleString() : 'Unknown date';
        const pixels = Number.isInteger(proj.paintedCount)
          ? proj.paintedCount
          : proj.pixels.filter((p) => p !== EMPTY_COLOR).length;
        const strokes = Number.isInteger(proj.strokeCount)
          ? proj.strokeCount
          : (Array.isArray(proj.events) ? proj.events.length : 0);
        meta.textContent = `${pixels}/256 px · ${plural(strokes, 'stroke')} · ${date}`;

        info.append(nameInput, meta);

        const actions = document.createElement('div');
        actions.className = 'project-item-actions';

        const loadBtn = document.createElement('button');
        loadBtn.type = 'button';
        loadBtn.className = 'btn btn-sm btn-primary';
        loadBtn.textContent = proj.id === this.#state.projectId ? 'Reload' : 'Load';
        loadBtn.addEventListener('click', () => this.#loadSavedProject(proj));

        const dupBtn = document.createElement('button');
        dupBtn.type = 'button';
        dupBtn.className = 'btn btn-sm';
        dupBtn.textContent = 'Duplicate';
        dupBtn.addEventListener('click', () => {
          const now = new Date().toISOString();
          const copy = {
            ...proj,
            id: makeProjectId(),
            name: `${proj.name || CONFIG.DEFAULT_PROJECT_NAME} (Copy)`.slice(0, CONFIG.PROJECT_NAME_MAX),
            createdAt: now,
            updatedAt: now,
          };
          this.#storage.saveProjectEntry(copy);
          this.#renderProjectsList();
          this.#syncStats();
          this.#toast.show(`Duplicated "${copy.name}"`);
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-sm';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', async () => {
          const ok = await this.#confirm(
            'Delete saved project?',
            `Remove "${nameInput.value}" from browser storage? This cannot be undone.`,
            'Delete'
          );
          if (!ok) return;
          this.#storage.deleteProjectEntry(proj.id);
          this.#renderProjectsList();
          this.#syncStats();
          this.#toast.show(`Deleted "${nameInput.value}"`);
        });

        actions.append(loadBtn, dupBtn, delBtn);
        item.append(thumb, info, actions);
        fragment.append(item);
      });

      listEl.replaceChildren(fragment);
    }

    async #loadSavedProject(rawProject, fromImport = false) {
      const check = ProjectValidator.validateProject(rawProject);
      if (!check.ok) {
        this.#toast.show(check.error);
        return;
      }

      const proj = check.project;
      if (this.#needsOverwriteConfirm()) {
        const ok = await this.#confirm(
          fromImport ? 'Import project?' : 'Load saved project?',
          `Replace the current canvas with "${proj.name}"? Unsaved changes will be lost.`,
          fromImport ? 'Import' : 'Load'
        );
        if (!ok) return;
      }

      if (this.#replay.state !== 'idle') this.#replay.stop();

      this.#state.projectId = proj.id;
      this.#state.projectName = proj.name;
      this.#state.createdAt = proj.createdAt;
      this.#state.updatedAt = proj.updatedAt;
      this.#state.lastAction = fromImport ? `Imported "${proj.name}"` : `Loaded "${proj.name}"`;

      this.#grid.loadPixels(proj.pixels);
      if (!this.#history.restore(proj.history, this.#grid.totalPixels)) {
        this.#history.resetHistory(emptyCanvas(this.#grid.totalPixels));
        this.#history.saveState(proj.pixels);
      }
      if (!this.#events.load(proj.events)) {
        this.#events.truncate(0);
      }
      this.#alignEvents();
      this.#grid.loadPixels(this.#history.current());

      this.#persist(true);
      this.#syncReplayEvents();
      this.#syncAll();
      if (this.#els.projectsDialog.open) this.#els.projectsDialog.close();
      this.#toast.show(fromImport ? `Imported "${proj.name}"` : `Loaded "${proj.name}"`);
    }

    async #importProjectFile(file) {
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        await this.#loadSavedProject(parsed, true);
      } catch {
        this.#toast.show('Could not import file: invalid or corrupted JSON.');
      } finally {
        this.#els.importJsonInput.value = '';
      }
    }

    /* ---- Tools and colour ---- */

    #bindToolbar() {
      this.#els.toolButtons.forEach((btn) =>
        btn.addEventListener('click', () => this.#setTool(btn.dataset.tool))
      );
      this.#els.symmetryBtn.addEventListener('click', () => this.#cycleSymmetry());
      this.#els.symmetryButtons.forEach((btn) =>
        btn.addEventListener('click', () => this.#setSymmetry(btn.dataset.symmetry))
      );
      this.#els.gridToggle.addEventListener('click', () =>
        this.#updateSetting('showGrid', !this.#settings.showGrid)
      );
      this.#els.clearBtn.addEventListener('click', () => this.#handleClear());
    }

    #setSymmetry(mode) {
      if (!CONFIG.SYMMETRY_MODES.includes(mode)) return;
      this.#state.symmetry = mode;
      this.#grid.setSymmetry(mode);
      this.#syncSymmetry();
    }

    #cycleSymmetry() {
      const idx = CONFIG.SYMMETRY_MODES.indexOf(this.#state.symmetry);
      const next = CONFIG.SYMMETRY_MODES[(idx + 1) % CONFIG.SYMMETRY_MODES.length];
      this.#setSymmetry(next);
      this.#toast.show(`Symmetry: ${CONFIG.SYMMETRY_LABELS[next]}`);
    }

    #syncSymmetry() {
      const mode = this.#state.symmetry;
      const label = CONFIG.SYMMETRY_LABELS[mode];
      this.#els.symmetryBtn.setAttribute('aria-pressed', String(mode !== 'none'));
      this.#els.symmetryBtn.setAttribute('aria-label', `Symmetry mode: ${label}`);
      this.#els.symmetryBtn.dataset.tooltip = `Symmetry: ${label} (M)`;
      this.#els.symmetryButtons.forEach((btn) =>
        btn.setAttribute('aria-pressed', String(btn.dataset.symmetry === mode))
      );
    }

    /* ---- Viewport: Zoom (25%-800%), Drag-to-Pan, Fit-to-Screen ---- */

    #bindViewport() {
      const { canvasWell, zoomInBtn, zoomOutBtn, zoomSlider, zoomFitBtn } = this.#els;

      zoomInBtn.addEventListener('click', () => this.#stepZoom(1));
      zoomOutBtn.addEventListener('click', () => this.#stepZoom(-1));
      zoomSlider.addEventListener('input', (e) => this.#setZoom(Number(e.target.value)));
      zoomFitBtn.addEventListener('click', () => this.#fitToScreen());

      // Only zoom with Ctrl/Cmd + Wheel so normal scrolling over the canvas scrolls the page
      canvasWell.addEventListener('wheel', (e) => {
        if (this.#replay.state !== 'idle') return;
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        this.#stepZoom(e.deltaY < 0 ? 1 : -1);
      }, { passive: false });

      canvasWell.addEventListener('pointerdown', (e) => {
        if (this.#replay.state !== 'idle') return;
        if (this.#state.tool !== 'pan' && e.button !== 1) return;
        e.preventDefault();
        this.#viewport.panning = true;
        this.#viewport.pointerId = e.pointerId;
        this.#viewport.startX = e.clientX;
        this.#viewport.startY = e.clientY;
        this.#viewport.origX = this.#viewport.panX;
        this.#viewport.origY = this.#viewport.panY;
        document.documentElement.classList.add('is-panning');
      });

      window.addEventListener('pointermove', (e) => {
        if (!this.#viewport.panning || e.pointerId !== this.#viewport.pointerId) return;
        this.#viewport.panX = this.#viewport.origX + (e.clientX - this.#viewport.startX);
        this.#viewport.panY = this.#viewport.origY + (e.clientY - this.#viewport.startY);
        this.#applyViewport();
      });

      const endPan = (e) => {
        if (!this.#viewport.panning || (e.pointerId !== undefined && e.pointerId !== this.#viewport.pointerId)) return;
        this.#viewport.panning = false;
        this.#viewport.pointerId = null;
        document.documentElement.classList.remove('is-panning');
      };
      window.addEventListener('pointerup', endPan);
      window.addEventListener('pointercancel', endPan);
    }

    #setZoom(percent) {
      const clamped = Math.max(CONFIG.MIN_ZOOM, Math.min(CONFIG.MAX_ZOOM, Math.round(percent)));
      this.#viewport.zoom = clamped;
      this.#applyViewport();
    }

    #stepZoom(direction) {
      const current = this.#viewport.zoom;
      if (direction > 0) {
        const next = CONFIG.ZOOM_STEPS.find((z) => z > current) ?? CONFIG.MAX_ZOOM;
        this.#setZoom(next);
      } else {
        const prev = [...CONFIG.ZOOM_STEPS].reverse().find((z) => z < current) ?? CONFIG.MIN_ZOOM;
        this.#setZoom(prev);
      }
    }

    #fitToScreen() {
      this.#viewport.zoom = CONFIG.DEFAULT_ZOOM;
      this.#viewport.panX = 0;
      this.#viewport.panY = 0;
      this.#applyViewport();
      this.#toast.show('Fit to screen (100%)');
    }

    #applyViewport() {
      const { zoom, panX, panY } = this.#viewport;
      const scale = zoom / 100;
      this.#els.stageViewport.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
      this.#els.zoomReadout.textContent = `${zoom}%`;
      this.#els.zoomSlider.value = String(zoom);
      this.#els.zoomSlider.style.setProperty('--progress', `${((zoom - CONFIG.MIN_ZOOM) / (CONFIG.MAX_ZOOM - CONFIG.MIN_ZOOM)) * 100}%`);
      this.#els.zoomOutBtn.disabled = zoom <= CONFIG.MIN_ZOOM;
      this.#els.zoomInBtn.disabled = zoom >= CONFIG.MAX_ZOOM;
      this.#els.canvasWell.dataset.pan = String(this.#state.tool === 'pan');
    }

    #setTool(tool) {
      if (!(tool in CONFIG.TOOLS)) return;
      if (this.#replay.state !== 'idle') this.#replay.stop();
      this.#state.tool = tool;
      this.#grid.setBrush({ tool });
      this.#syncTools();
      this.#syncDrawingInfo();
    }

    #setColor(color) {
      if (this.#replay.state !== 'idle') this.#replay.stop();
      this.#state.color = color;
      // Eraser and eyedropper do not paint, so choosing a colour returns to the pencil.
      if (this.#state.tool === 'eraser' || this.#state.tool === 'eyedropper') this.#state.tool = 'pencil';
      this.#grid.setBrush({ color, tool: this.#state.tool });
      this.#syncTools();
      this.#syncDrawingInfo();
    }

    /** Two-step clear so a stray click cannot wipe the artwork. Clearing can be undone. */
    #handleClear() {
      const btn = this.#els.clearBtn;

      if (!this.#clearArmed) {
        if (this.#grid.countFilled() === 0) {
          this.#toast.show('The canvas is already empty');
          return;
        }
        this.#clearArmed = true;
        btn.dataset.armed = 'true';
        btn.dataset.tooltip = 'Click again to clear';
        this.#clearTimer = setTimeout(() => this.#disarmClear(), CONFIG.CLEAR_CONFIRM_MS);
        return;
      }

      this.#disarmClear();
      if (this.#replay.state !== 'idle') this.#replay.stop();
      const changes = this.#grid.clear();
      this.#commit({ action: 'clear', label: 'Cleared the canvas', tool: 'clear', color: null, changes });
      this.#toast.show('Canvas cleared. Undo brings it back.');
    }

    #disarmClear() {
      clearTimeout(this.#clearTimer);
      this.#clearArmed = false;
      const btn = this.#els.clearBtn;
      delete btn.dataset.armed;
      btn.dataset.tooltip = 'Clear canvas';
    }

    /* ---- Header: history, save, export, settings, project name ---- */

    #bindHeader() {
      const { undoBtn, redoBtn, templatesBtn, newProjectBtn, projectsBtn, saveBtn, exportBtn, settingsBtn, projectName } = this.#els;

      undoBtn.addEventListener('click', () => this.#undo());
      redoBtn.addEventListener('click', () => this.#redo());
      templatesBtn.addEventListener('click', () => this.#openTemplates());
      this.#els.converterBtn.addEventListener('click', () => this.#openConverter());
      newProjectBtn.addEventListener('click', () => this.#newProject());
      projectsBtn.addEventListener('click', () => this.#openProjects());
      saveBtn.addEventListener('click', () => this.#save());
      exportBtn.addEventListener('click', () => this.#openExport());
      this.#els.demoBtn.addEventListener('click', () => {
        if (this.#demo.active) this.exitDemo(); else this.startDemo();
      });
      this.#els.cmdBtn.addEventListener('click', () => this.#openCommandPalette());
      settingsBtn.addEventListener('click', () => this.#openDialog(this.#els.settingsDialog));

      projectName.addEventListener('blur', () => this.#commitProjectName());
      projectName.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          projectName.blur();
        } else if (e.key === 'Escape') {
          projectName.value = this.#state.projectName;
          projectName.blur();
        }
      });
    }

    #commitProjectName() {
      const input = this.#els.projectName;
      const name = input.value.trim().replace(/\s+/g, ' ').slice(0, CONFIG.PROJECT_NAME_MAX) || CONFIG.DEFAULT_PROJECT_NAME;
      input.value = name;
      if (name !== this.#state.projectName) {
        this.#state.projectName = name;
        this.#markChanged();
      }
    }

    /* ---- History ---- */

    #undo() {
      if (this.#grid.isDrawing) return; // never rewind in the middle of a stroke
      if (this.#replay.state !== 'idle') this.#replay.stop();

      // Multi-frame animation mode: undo within active frame's independent history
      if (this.#frames.count > 1 || this.#frames.activeIndex > 0) {
        const frameHist = this.#frames.activeHistory;
        if (!frameHist.canUndo()) {
          this.#toast.show('Nothing to undo on this frame');
          return;
        }
        const prevPixels = frameHist.undo();
        this.#grid.loadPixels(prevPixels);
        this.#frames.updateActivePixels(prevPixels);
        this.#analytics.recordUndo();
        this.#state.lastAction = `Undid change on Frame ${this.#frames.activeIndex + 1}`;
        this.#markChanged();
        this.#syncAll();
        return;
      }

      if (!this.#history.canUndo()) {
        this.#toast.show('Nothing to undo');
        return;
      }
      const prevPixels = this.#history.undo();
      const layerSnap = this.#layerSnapshots[this.#history.index];
      if (layerSnap && this.#layers.restore(layerSnap)) {
        this.#grid.loadPixels(this.#layers.activeLayer.pixels);
      } else {
        this.#layers.reset(prevPixels);
        this.#grid.loadPixels(prevPixels);
      }
      this.#frames.activeHistory.undo();
      this.#frames.updateActivePixels(this.#layers.composite());
      this.#analytics.recordUndo();
      const undone = this.#events.at(this.#history.index);
      this.#state.lastAction = `Undid: ${undone?.label ?? 'last change'}`;
      this.#markChanged();
      this.#syncReplayEvents();
      this.#syncAll();
    }

    #redo() {
      if (this.#grid.isDrawing) return;
      if (this.#replay.state !== 'idle') this.#replay.stop();

      if (this.#frames.count > 1 || this.#frames.activeIndex > 0) {
        const frameHist = this.#frames.activeHistory;
        if (!frameHist.canRedo()) {
          this.#toast.show('Nothing to redo on this frame');
          return;
        }
        const nextPixels = frameHist.redo();
        this.#grid.loadPixels(nextPixels);
        this.#frames.updateActivePixels(nextPixels);
        this.#analytics.recordRedo();
        this.#state.lastAction = `Redid change on Frame ${this.#frames.activeIndex + 1}`;
        this.#markChanged();
        this.#syncAll();
        return;
      }

      if (!this.#history.canRedo()) {
        this.#toast.show('Nothing to redo');
        return;
      }
      const nextPixels = this.#history.redo();
      const layerSnap = this.#layerSnapshots[this.#history.index];
      if (layerSnap && this.#layers.restore(layerSnap)) {
        this.#grid.loadPixels(this.#layers.activeLayer.pixels);
      } else {
        this.#layers.reset(nextPixels);
        this.#grid.loadPixels(nextPixels);
      }
      this.#frames.activeHistory.redo();
      this.#frames.updateActivePixels(this.#layers.composite());
      this.#analytics.recordRedo();
      const redone = this.#events.at(this.#history.index - 1);
      this.#state.lastAction = `Redid: ${redone?.label ?? 'change'}`;
      this.#markChanged();
      this.#syncReplayEvents();
      this.#syncAll();
    }

    /**
     * One finished action = one history entry. Returns false, and records nothing,
     * when the artwork is identical to the current entry.
     */
    #commit(event, forceRecord = false) {
      const activePixels = this.#grid.getPixels();
      this.#layers.updateActivePixels(activePixels);
      const composite = this.#layers.composite();
      const savedFrame = this.#frames.activeHistory.saveState(composite);
      this.#frames.updateActivePixels(composite);

      if (this.#frames.activeIndex === 0 && this.#frames.count === 1) {
        const keep = this.#history.index;
        const savedHist = this.#history.saveState(composite);
        if (!savedHist && !forceRecord) return false;
        this.#layerSnapshots.length = this.#history.index + 1;
        this.#layerSnapshots[this.#history.index] = this.#layers.serialize();
        if (this.#layerSnapshots.length > this.#history.limit) {
          this.#layerSnapshots.splice(0, this.#layerSnapshots.length - this.#history.limit);
        }
        if (savedHist) {
          this.#events.truncate(keep);
          this.#events.record(event);
          this.#events.trimOldest(this.#history.total - 1);
        }
      } else if (!savedFrame && !forceRecord) {
        return false;
      }

      this.#state.lastAction = event.label;
      this.#markChanged();
      this.#syncReplayEvents();
      this.#syncAll();
      return true;
    }

    /** Keep the event log the same length as the history (one event per entry after the first). */
    #alignEvents() {
      const wanted = this.#history.total - 1;
      this.#events.trimOldest(wanted);
      while (this.#events.length < wanted) {
        this.#events.record({ action: 'restored', label: 'Earlier change', tool: null, color: null, changes: [] });
      }
    }

    /* ---- Grid events ---- */

    #bindGrid() {
      this.#grid.on('change', () => this.#syncStats());

      this.#grid.on('hover', (cell) => this.#syncCursor(cell));

      this.#grid.on('strokeend', ({ changed, action, tool, count, changes }) => {
        if (!changed) {
          if (action === 'fill') this.#toast.show('That area is already this colour');
          return;
        }
        const usedTool = tool ?? (action === 'erase' ? 'eraser' : action === 'fill' ? 'bucket' : 'pencil');
        const toolName = CONFIG.TOOLS[usedTool]?.name ?? 'Draw';
        const label = action === 'erase'
          ? `Erased ${plural(count, 'pixel')}`
          : action === 'fill'
            ? `Filled ${plural(count, 'pixel')}`
            : `${toolName}: ${plural(count, 'pixel')}`;
        this.#commit({
          action,
          label,
          tool: usedTool,
          color: action === 'erase' ? EMPTY_COLOR : this.#state.color,
          changes,
        });
      });

      this.#grid.on('pick', ({ color }) => {
        this.#setColor(color);
        this.#state.lastAction = `Picked ${colorLabel(color)}`;
        this.#syncDrawingInfo();
      });

      this.#grid.on('blocked', (reason) => {
        this.#toast.show(reason || 'Active layer cannot be edited');
      });
    }

    /* ---- Layers ---- */

    #bindLayers() {
      const { layerAddBtn, layerUpBtn, layerDownBtn, layerMergeBtn, layerDelBtn, layerOpacity } = this.#els;

      layerAddBtn.addEventListener('click', () => this.#createLayer());
      layerUpBtn.addEventListener('click', () => this.#moveLayer(1));
      layerDownBtn.addEventListener('click', () => this.#moveLayer(-1));
      layerMergeBtn.addEventListener('click', () => this.#mergeLayerDown());
      layerDelBtn.addEventListener('click', () => this.#deleteLayer());

      layerOpacity.addEventListener('input', (e) => {
        const val = Number(e.target.value);
        this.#layers.setOpacity(this.#layers.activeIndex, val);
        this.#els.layerOpacityVal.textContent = `${val}%`;
        this.#syncGridComposite();
        this.#syncStats();
      });
      layerOpacity.addEventListener('change', () => {
        this.#commit({ action: 'layer', label: 'Adjusted layer opacity', tool: 'layer', color: null, changes: [] }, true);
      });
    }

    #createLayer(name = null, pixels = null) {
      this.#layers.updateActivePixels(this.#grid.getPixels());
      const layer = this.#layers.createLayer(name, pixels);
      this.#grid.loadPixels(layer.pixels);
      this.#layerSnapshots[this.#history.index] = this.#layers.serialize();
      this.#syncAll();
      this.#markChanged();
      this.#toast.show(`Created ${layer.name}`);
    }

    #selectLayer(index) {
      this.#layers.updateActivePixels(this.#grid.getPixels());
      if (!this.#layers.selectLayer(index)) return;
      this.#grid.loadPixels(this.#layers.activeLayer.pixels);
      this.#syncAll();
    }

    #moveLayer(delta) {
      this.#layers.updateActivePixels(this.#grid.getPixels());
      const idx = this.#layers.activeIndex;
      if (!this.#layers.moveLayer(idx, idx + delta)) return;
      this.#syncAll();
      this.#markChanged();
    }

    #deleteLayer() {
      if (!this.#layers.deleteLayer()) return;
      this.#grid.loadPixels(this.#layers.activeLayer.pixels);
      this.#syncAll();
      this.#markChanged();
      this.#toast.show('Deleted layer');
    }

    #mergeLayerDown() {
      this.#layers.updateActivePixels(this.#grid.getPixels());
      if (!this.#layers.mergeDown()) return;
      this.#grid.loadPixels(this.#layers.activeLayer.pixels);
      this.#commit({ action: 'layer', label: 'Merged layer down', tool: 'layer', color: null, changes: [] }, true);
      this.#toast.show('Merged layer down');
    }

    #syncGridComposite() {
      const active = this.#layers.activeLayer;
      const reason = active.locked
        ? `"${active.name}" is locked`
        : (!active.visible ? `"${active.name}" is hidden` : null);
      this.#grid.setReadOnly(reason);

      if (this.#layers.count > 1 || active.opacity < 100 || !active.visible) {
        this.#grid.setCompositeDisplay(this.#layers.composite());
      }
    }

    #syncLayersUI() {
      const {
        layerUpBtn, layerDownBtn, layerMergeBtn, layerDelBtn,
        layerOpacity, layerOpacityVal, layersList,
      } = this.#els;

      const count = this.#layers.count;
      const activeIdx = this.#layers.activeIndex;
      const active = this.#layers.activeLayer;

      layerUpBtn.disabled = activeIdx >= count - 1;
      layerDownBtn.disabled = activeIdx <= 0;
      layerMergeBtn.disabled = activeIdx <= 0 || count <= 1;
      layerDelBtn.disabled = count <= 1;

      layerOpacity.value = String(active.opacity);
      layerOpacityVal.textContent = `${active.opacity}%`;
      layerOpacity.style.setProperty('--progress', `${active.opacity}%`);

      const fragment = document.createDocumentFragment();
      // Display top layer first in the stack UI
      for (let i = count - 1; i >= 0; i -= 1) {
        const layer = this.#layers.all()[i];
        const row = document.createElement('div');
        row.className = 'layer-item';
        if (i === activeIdx) row.classList.add('is-active');
        if (!layer.visible) row.classList.add('is-hidden');
        row.setAttribute('role', 'listitem');

        const visBtn = document.createElement('button');
        visBtn.type = 'button';
        visBtn.className = 'icon-btn icon-btn-sm';
        visBtn.setAttribute('aria-label', layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`);
        visBtn.innerHTML = `<svg class="icon icon-sm" aria-hidden="true"><use href="#${layer.visible ? 'i-eye' : 'i-eye-off'}"/></svg>`;
        visBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.#layers.updateActivePixels(this.#grid.getPixels());
          this.#layers.toggleVisible(i);
          this.#syncAll();
          this.#markChanged();
        });

        const lockBtn = document.createElement('button');
        lockBtn.type = 'button';
        lockBtn.className = 'icon-btn icon-btn-sm';
        lockBtn.setAttribute('aria-label', layer.locked ? `Unlock ${layer.name}` : `Lock ${layer.name}`);
        lockBtn.innerHTML = `<svg class="icon icon-sm" aria-hidden="true"><use href="#${layer.locked ? 'i-lock' : 'i-unlock'}"/></svg>`;
        lockBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.#layers.toggleLocked(i);
          this.#syncAll();
          this.#markChanged();
        });

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'layer-name-input';
        nameInput.value = layer.name;
        nameInput.maxLength = 24;
        nameInput.setAttribute('aria-label', `Rename ${layer.name}`);
        nameInput.addEventListener('click', (e) => e.stopPropagation());
        nameInput.addEventListener('blur', () => {
          if (this.#layers.renameLayer(i, nameInput.value)) this.#markChanged();
          nameInput.value = layer.name;
        });
        nameInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') nameInput.blur();
          else if (e.key === 'Escape') { nameInput.value = layer.name; nameInput.blur(); }
        });

        const meta = document.createElement('span');
        meta.className = 'layer-meta';
        meta.textContent = `${layer.opacity}%`;

        row.append(visBtn, lockBtn, nameInput, meta);
        row.addEventListener('click', () => this.#selectLayer(i));
        fragment.append(row);
      }

      layersList.replaceChildren(fragment);
      this.#syncGridComposite();
    }

    /* ---- Image-to-Pixel Converter ---- */

    #bindConverter() {
      const {
        converterFile, converterPickBtn, converterBrightness, converterThreshold, converterApplyBtn,
      } = this.#els;

      converterPickBtn.addEventListener('click', () => converterFile.click());
      converterFile.addEventListener('change', (e) => this.#onConverterFile(e.target.files?.[0]));
      converterBrightness.addEventListener('input', () => this.#updateConverterPreview());
      converterThreshold.addEventListener('input', () => this.#updateConverterPreview());
      converterApplyBtn.addEventListener('click', () => this.#applyConvertedImage());
    }

    #openConverter() {
      this.#openDialog(this.#els.converterDialog);
    }

    async #onConverterFile(file) {
      if (!file) return;
      try {
        const img = await ImageConverter.readImageFile(file);
        this.#converterImg = img;
        this.#els.converterFilename.textContent = file.name;
        this.#els.converterApplyBtn.disabled = false;
        this.#updateConverterPreview();
      } catch (err) {
        this.#toast.show(err?.message || 'Could not load image');
      } finally {
        this.#els.converterFile.value = '';
      }
    }

    #updateConverterPreview() {
      const { converterBrightness, converterThreshold, converterBrightnessVal, converterThresholdVal, converterPreview } = this.#els;
      const brightness = Number(converterBrightness.value);
      const threshold = Number(converterThreshold.value);
      converterBrightnessVal.textContent = String(brightness);
      converterThresholdVal.textContent = String(threshold);
      converterBrightness.style.setProperty('--progress', `${((brightness + 100) / 200) * 100}%`);
      converterThreshold.style.setProperty('--progress', `${((threshold - 16) / (240 - 16)) * 100}%`);

      if (!this.#converterImg) return;
      const pixels = ImageConverter.convert(this.#converterImg, CONFIG.GRID_SIZE, brightness, threshold);
      this.#converterPixels = pixels;

      const ctx = converterPreview.getContext('2d');
      const size = CONFIG.GRID_SIZE;
      const scale = Math.max(1, Math.floor(converterPreview.width / size));
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, converterPreview.width, converterPreview.height);
      pixels.forEach((c, i) => {
        if (!c || c === EMPTY_COLOR) return;
        ctx.fillStyle = c;
        ctx.fillRect((i % size) * scale, Math.floor(i / size) * scale, scale, scale);
      });
    }

    #applyConvertedImage() {
      if (!this.#converterPixels) return;
      if (this.#replay.state !== 'idle') this.#replay.stop();

      const before = this.#layers.composite();
      this.#layers.updateActivePixels(this.#grid.getPixels());
      const labelName = (this.#els.converterFilename.textContent || 'Image').replace(/\.[^.]+$/, '').slice(0, 18);
      const layer = this.#layers.createLayer(`Img: ${labelName}`, this.#converterPixels);
      this.#grid.loadPixels(layer.pixels);

      const after = this.#layers.composite();
      const size = CONFIG.GRID_SIZE;
      const changes = [];
      for (let i = 0; i < after.length; i += 1) {
        if (before[i] !== after[i]) {
          changes.push({ i, x: i % size, y: Math.floor(i / size), c: after[i], prev: before[i] });
        }
      }

      this.#commit({
        action: 'draw',
        label: `Imported image to ${layer.name}`,
        tool: 'converter',
        color: null,
        changes,
      }, true);

      this.#els.converterDialog.close();
      this.#toast.show(`Applied image to new layer "${layer.name}"`);
    }

    /* ---- Dialogs and settings ---- */

    #bindDialogs() {
      const {
        exportDialog, settingsDialog, projectsDialog, templatesDialog, converterDialog, cmdDialog,
        exportRadios, exportDownload, exportGifBtn, exportSheetBtn, exportTimelapseBtn,
        exportProjectJson, exportHistoryJson, exportCopySummary,
        projectsSearch, projectsSort, projectsNewBtn,
        importJsonBtn, importJsonInput,
      } = this.#els;

      [exportDialog, settingsDialog, projectsDialog, templatesDialog, this.#els.tplPreviewDialog, converterDialog, cmdDialog, this.#els.contactDialog].forEach((dialog) => {
        // Clicking the dim backdrop closes the dialog
        dialog.addEventListener('click', (e) => {
          if (e.target === dialog) dialog.close();
        });
        dialog.querySelectorAll('[data-close-dialog]').forEach((btn) =>
          btn.addEventListener('click', () => dialog.close())
        );
      });

      exportRadios.forEach((radio) => radio.addEventListener('change', () => this.#syncExportDims()));
      exportDownload.addEventListener('click', () => this.#runExport());
      exportGifBtn.addEventListener('click', () => this.#exportCenterGif());
      exportSheetBtn.addEventListener('click', () => this.#exportCenterSpriteSheet());
      exportTimelapseBtn.addEventListener('click', () => this.#exportTimeLapseGif());
      exportProjectJson.addEventListener('click', () => this.#exportProjectJson());
      exportHistoryJson.addEventListener('click', () => this.#exportHistoryJson());
      exportCopySummary.addEventListener('click', () => this.#copyProjectSummary());

      projectsSearch.addEventListener('input', () => this.#renderProjectsList());
      projectsSort.addEventListener('change', () => this.#renderProjectsList());
      projectsNewBtn.addEventListener('click', async () => {
        projectsDialog.close();
        await this.#newProject();
      });

      importJsonBtn.addEventListener('click', () => importJsonInput.click());
      importJsonInput.addEventListener('change', (e) => this.#importProjectFile(e.target.files?.[0]));

      this.#els.setGrid.addEventListener('change', (e) => this.#updateSetting('showGrid', e.target.checked));
      this.#els.setTilt.addEventListener('change', (e) => this.#updateSetting('tilt', e.target.checked));
      this.#els.setAutosave.addEventListener('change', (e) => this.#updateSetting('autosave', e.target.checked));
    }

    #openDialog(dialog) {
      if (!dialog.open) dialog.showModal();
    }

    #updateSetting(key, value) {
      this.#settings[key] = value;
      this.#applySettings();

      if (key === 'autosave') {
        this.#persist(); // keep the preference itself, and the current work, in sync
        this.#toast.show(value ? 'Autosave on' : 'Autosave off. Use Save to keep your work.');
      } else {
        this.#markChanged();
      }
    }

    #applySettings() {
      const { showGrid, tilt, autosave } = this.#settings;

      this.#grid.setGridVisible(showGrid);
      this.#replay.setGridVisible(showGrid);
      document.documentElement.dataset.tilt = tilt ? 'on' : 'off';

      this.#els.gridToggle.setAttribute('aria-pressed', String(showGrid));
      this.#els.setGrid.checked = showGrid;
      this.#els.setTilt.checked = tilt;
      this.#els.setAutosave.checked = autosave;
      this.#els.infoGrid.textContent = showGrid ? 'On' : 'Off';
    }

    /* ---- Time-lapse replay ---- */

    #bindReplay() {
      const { replayPlayBtn, replayStopBtn, replayRestartBtn, replaySpeed, replayScrubber } = this.#els;

      replayPlayBtn.addEventListener('click', () => {
        if (this.#replay.state === 'playing') this.#replay.pause();
        else this.#replay.play();
      });

      replayStopBtn.addEventListener('click', () => this.#replay.stop());
      replayRestartBtn.addEventListener('click', () => this.#replay.restart());
      replaySpeed.addEventListener('change', (e) => this.#replay.setSpeed(Number(e.target.value)));
      replayScrubber.addEventListener('input', (e) => this.#replay.seekToStroke(Number(e.target.value)));

      this.#replay.on('statechange', () => this.#syncReplayUI());
      this.#replay.on('progress', () => this.#syncReplayProgress());
      this.#replay.on('empty', () => this.#toast.show('Draw some strokes first to replay'));
    }

    /** Feed only the valid (non-undone) drawing events up to history.index into TimeLapseEngine. */
    #syncReplayEvents() {
      const activeEvents = this.#events.all().slice(0, this.#history.index);
      this.#replay.setEvents(activeEvents, this.#history.baseSnapshot());
      this.#syncReplayUI();
      this.#syncReplayProgress();
    }

    #syncReplayUI() {
      const {
        canvasWell, replayBannerText, dockStatus,
        replayPlayBtn, replayStopBtn, replayRestartBtn, replaySpeed, replayScrubber,
      } = this.#els;

      const state = this.#replay.state;
      const total = this.#replay.totalStrokes;
      const hasEvents = total > 0;
      const replaying = state !== 'idle';

      canvasWell.dataset.replaying = String(replaying);
      canvasWell.dataset.replayState = state;

      replayPlayBtn.disabled = !hasEvents;
      replayStopBtn.disabled = !replaying;
      replayRestartBtn.disabled = !hasEvents;
      replaySpeed.disabled = !hasEvents;
      replayScrubber.disabled = !hasEvents;
      replayScrubber.max = String(total);
      replaySpeed.value = String(this.#replay.speed);

      const isPlaying = state === 'playing';
      replayPlayBtn.dataset.playing = String(isPlaying);
      replayPlayBtn.querySelector('use')?.setAttribute('href', isPlaying ? '#i-pause' : '#i-play');
      replayPlayBtn.setAttribute('aria-label', isPlaying ? 'Pause time-lapse' : 'Play time-lapse');
      replayPlayBtn.dataset.tooltip = isPlaying ? 'Pause' : state === 'paused' ? 'Resume' : 'Play time-lapse';

      if (!hasEvents) {
        dockStatus.textContent = 'No strokes yet';
        replayBannerText.textContent = 'Time-lapse replay';
      } else if (state === 'playing') {
        dockStatus.textContent = `Playing · ${this.#replay.speed}×`;
        replayBannerText.textContent = `Replaying · ${this.#replay.speed}×`;
      } else if (state === 'paused') {
        dockStatus.textContent = 'Paused';
        replayBannerText.textContent = 'Replay paused';
      } else if (state === 'completed') {
        dockStatus.textContent = 'Complete';
        replayBannerText.textContent = 'Replay complete';
      } else {
        dockStatus.textContent = 'Ready';
        replayBannerText.textContent = 'Time-lapse replay';
      }
    }

    #syncReplayProgress() {
      const { replayElapsed, replayDuration, replayScrubber, replayCurrent, replayTotal, replayActionNote } = this.#els;
      const current = this.#replay.currentStroke;
      const total = this.#replay.totalStrokes;
      const pct = Math.round(this.#replay.progress * 1000) / 10;

      replayElapsed.textContent = formatTime(this.#replay.elapsedMs);
      replayDuration.textContent = formatTime(this.#replay.totalDurationMs);
      replayScrubber.value = String(current);
      replayScrubber.style.setProperty('--progress', `${pct}%`);

      replayCurrent.textContent = String(current);
      replayTotal.textContent = String(total);

      const active = this.#replay.activeEvent;
      if (total === 0) {
        replayActionNote.textContent = 'Draw on the canvas to record strokes';
      } else if (this.#replay.state === 'idle') {
        replayActionNote.textContent = 'Press Play to watch your drawing';
      } else if (this.#replay.state === 'completed') {
        replayActionNote.textContent = 'Finished — matches final artwork';
      } else if (active) {
        replayActionNote.textContent = active.label;
      }
    }

    /* ---- Template gallery (60+ templates, categories, search, preview modal) ---- */

    #bindTemplates() {
      const { tplSearch, tplSort, tplFavBtn, tplDupBtn, tplResetBtn, tplLoadBtn } = this.#els;

      try {
        const favs = JSON.parse(localStorage.getItem('pixelreplay:v1:tpl-favs') || '[]');
        if (Array.isArray(favs)) this.#tplState.favorites = new Set(favs);
        const rec = JSON.parse(localStorage.getItem('pixelreplay:v1:tpl-recent') || '[]');
        if (Array.isArray(rec)) this.#tplState.recent = rec;
      } catch {
        /* ignore corrupted storage */
      }

      tplSearch.addEventListener('input', () => {
        this.#tplState.search = tplSearch.value.trim().toLowerCase();
        this.#renderTemplates();
      });
      tplSort.addEventListener('change', () => {
        this.#tplState.sort = tplSort.value;
        this.#renderTemplates();
      });
      tplFavBtn.addEventListener('click', () => {
        const tpl = this.#tplState.previewing;
        if (!tpl) return;
        this.#toggleTemplateFav(tpl.id);
        this.#syncPreviewModal(tpl);
      });
      tplDupBtn.addEventListener('click', () => {
        const tpl = this.#tplState.previewing;
        if (tpl) this.#duplicateTemplateAsProject(tpl);
      });
      tplResetBtn.addEventListener('click', () => {
        const tpl = this.#tplState.previewing;
        if (tpl) this.#loadTemplate(tpl, false);
      });
      tplLoadBtn.addEventListener('click', () => {
        const tpl = this.#tplState.previewing;
        if (tpl) this.#loadTemplate(tpl, true);
      });
    }

    #saveTemplatePrefs() {
      try {
        localStorage.setItem('pixelreplay:v1:tpl-favs', JSON.stringify([...this.#tplState.favorites]));
        localStorage.setItem('pixelreplay:v1:tpl-recent', JSON.stringify(this.#tplState.recent.slice(0, 12)));
      } catch {
        /* ignore storage errors */
      }
    }

    #toggleTemplateFav(id) {
      if (this.#tplState.favorites.has(id)) this.#tplState.favorites.delete(id);
      else this.#tplState.favorites.add(id);
      this.#saveTemplatePrefs();
      this.#renderTemplates();
    }

    #drawPixelsToCanvas(canvas, pixels) {
      const size = CONFIG.GRID_SIZE;
      const scale = Math.max(1, Math.floor(canvas.width / size));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = EMPTY_COLOR;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      pixels.forEach((color, idx) => {
        if (!color || color === EMPTY_COLOR) return;
        ctx.fillStyle = color;
        ctx.fillRect((idx % size) * scale, Math.floor(idx / size) * scale, scale, scale);
      });
    }

    #openTemplates() {
      this.#renderTemplateCategories();
      this.#renderTemplates();
      this.#openDialog(this.#els.templatesDialog);
    }

    #renderTemplateCategories() {
      const tabs = [
        { id: 'all', label: `All (${TEMPLATES.length})` },
        { id: 'favorites', label: `★ Favourites (${this.#tplState.favorites.size})` },
        { id: 'recent', label: `Recent (${this.#tplState.recent.length})` },
        ...TEMPLATE_CATEGORIES.map((cat) => ({
          id: cat,
          label: `${cat} (${TEMPLATES.filter((t) => t.category === cat).length})`,
        })),
      ];

      const frag = document.createDocumentFragment();
      tabs.forEach((tab) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tpl-cat-btn';
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(this.#tplState.category === tab.id));
        btn.textContent = tab.label;
        btn.addEventListener('click', () => {
          this.#tplState.category = tab.id;
          this.#renderTemplateCategories();
          this.#renderTemplates();
        });
        frag.append(btn);
      });
      this.#els.tplCategories.replaceChildren(frag);
    }

    #filteredTemplates() {
      const { category, search, sort, favorites, recent } = this.#tplState;
      let list = [...TEMPLATES];

      if (category === 'favorites') {
        list = list.filter((t) => favorites.has(t.id));
      } else if (category === 'recent') {
        const order = new Map(recent.map((id, i) => [id, i]));
        list = list.filter((t) => order.has(t.id)).sort((a, b) => order.get(a.id) - order.get(b.id));
      } else if (category !== 'all') {
        list = list.filter((t) => t.category === category);
      }

      if (search) {
        list = list.filter((t) =>
          t.name.toLowerCase().includes(search) || t.category.toLowerCase().includes(search)
        );
      }

      if (sort === 'az') list.sort((a, b) => a.name.localeCompare(b.name));
      else if (sort === 'za') list.sort((a, b) => b.name.localeCompare(a.name));
      else if (sort === 'pixels') {
        const countPx = (t) => t.pixels.filter((p) => p !== EMPTY_COLOR).length;
        list.sort((a, b) => countPx(b) - countPx(a));
      }

      return list;
    }

    #renderTemplates() {
      const gridEl = this.#els.templateGrid;
      const list = this.#filteredTemplates();
      this.#els.tplCountBadge.textContent = `${list.length} of ${TEMPLATES.length}`;

      if (list.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'projects-empty';
        empty.textContent = 'No templates match your current filter.';
        gridEl.replaceChildren(empty);
        return;
      }

      const fragment = document.createDocumentFragment();
      const size = CONFIG.GRID_SIZE;

      list.forEach((tpl) => {
        const card = document.createElement('div');
        card.className = 'template-card';
        card.setAttribute('role', 'listitem');
        card.tabIndex = 0;

        const favBtn = document.createElement('button');
        favBtn.type = 'button';
        favBtn.className = 'tpl-fav-pill';
        const isFav = this.#tplState.favorites.has(tpl.id);
        favBtn.setAttribute('aria-pressed', String(isFav));
        favBtn.setAttribute('aria-label', isFav ? `Unfavourite ${tpl.name}` : `Favourite ${tpl.name}`);
        favBtn.textContent = isFav ? '★' : '☆';
        favBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.#toggleTemplateFav(tpl.id);
          this.#renderTemplateCategories();
        });

        const canvas = document.createElement('canvas');
        canvas.className = 'template-preview';
        canvas.width = size;
        canvas.height = size;
        this.#drawPixelsToCanvas(canvas, tpl.pixels);

        const title = document.createElement('span');
        title.className = 'template-name';
        title.textContent = tpl.name;

        const cat = document.createElement('span');
        cat.className = 'template-cat';
        cat.textContent = tpl.category;

        const meta = document.createElement('span');
        meta.className = 'template-meta';
        const painted = tpl.pixels.filter((p) => p !== EMPTY_COLOR).length;
        meta.textContent = `${painted} px`;

        card.append(favBtn, canvas, title, cat, meta);
        card.addEventListener('click', () => this.#openTemplatePreview(tpl));
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            this.#openTemplatePreview(tpl);
          }
        });
        fragment.append(card);
      });

      gridEl.replaceChildren(fragment);
    }

    #openTemplatePreview(tpl) {
      this.#tplState.previewing = tpl;
      this.#syncPreviewModal(tpl);
      this.#openDialog(this.#els.tplPreviewDialog);
    }

    #syncPreviewModal(tpl) {
      const painted = tpl.pixels.filter((p) => p !== EMPTY_COLOR).length;
      const isFav = this.#tplState.favorites.has(tpl.id);
      this.#drawPixelsToCanvas(this.#els.tplPreviewCanvas, tpl.pixels);
      this.#els.tplPreviewCat.textContent = tpl.category;
      this.#els.tplPreviewName.textContent = tpl.name;
      this.#els.tplPreviewMeta.textContent = `16 × 16 · ${painted} painted pixels`;
      this.#els.tplFavBtn.setAttribute('aria-pressed', String(isFav));
      this.#els.tplFavBtn.textContent = isFav ? '★ Favourited' : '☆ Favourite';
    }

    async #duplicateTemplateAsProject(tpl) {
      if (this.#needsOverwriteConfirm()) {
        const ok = await this.#confirm(
          'Duplicate template as new project?',
          `Create a new project from "${tpl.name}"? Unsaved changes on the current canvas will be replaced.`,
          'Duplicate'
        );
        if (!ok) return;
      }
      if (this.#replay.state !== 'idle') this.#replay.stop();

      const now = new Date().toISOString();
      this.#state.projectId = makeProjectId();
      this.#state.projectName = tpl.name;
      this.#state.createdAt = now;
      this.#state.updatedAt = now;

      const blank = emptyCanvas(this.#grid.totalPixels);
      this.#history.resetHistory(blank);
      this.#events.truncate(0);
      this.#layers.reset(blank);
      this.#layerSnapshots = [this.#layers.serialize()];
      this.#frames.reset(blank);

      await this.#loadTemplate(tpl, false);
      this.#toast.show(`Created new project from "${tpl.name}"`);
    }

    async #loadTemplate(template, askConfirm = true) {
      if (askConfirm && this.#grid.countFilled() > 0) {
        const ok = await this.#confirm(
          'Load template?',
          `Apply "${template.name}" to the active canvas? You can undo this with Ctrl+Z.`,
          'Load Template'
        );
        if (!ok) return;
      }

      if (this.#replay.state !== 'idle') this.#replay.stop();

      const before = this.#grid.getPixels();
      const size = CONFIG.GRID_SIZE;
      const changes = [];

      for (let i = 0; i < template.pixels.length; i += 1) {
        if (before[i] !== template.pixels[i]) {
          changes.push({
            i,
            x: i % size,
            y: Math.floor(i / size),
            c: template.pixels[i],
            prev: before[i],
          });
        }
      }

      this.#tplState.recent = [template.id, ...this.#tplState.recent.filter((id) => id !== template.id)].slice(0, 12);
      this.#saveTemplatePrefs();

      if (changes.length === 0) {
        if (this.#els.tplPreviewDialog.open) this.#els.tplPreviewDialog.close();
        if (this.#els.templatesDialog.open) this.#els.templatesDialog.close();
        this.#toast.show(`"${template.name}" is already on the canvas`);
        return;
      }

      this.#grid.loadPixels(template.pixels);
      this.#commit({
        action: 'template',
        label: `Loaded template: ${template.name}`,
        tool: 'template',
        color: null,
        changes,
      });

      if (this.#els.tplPreviewDialog.open) this.#els.tplPreviewDialog.close();
      if (this.#els.templatesDialog.open) this.#els.templatesDialog.close();
      this.#toast.show(`Loaded "${template.name}"`);
    }

    /* ---- Export ---- */

    #selectedScale() {
      const checked = this.#els.exportRadios.find((radio) => radio.checked);
      return Number(checked?.value ?? 32);
    }

    #syncExportDims() {
      const px = CONFIG.GRID_SIZE * this.#selectedScale();
      this.#els.exportDims.textContent = `${px} × ${px} px`;
    }

    #openExport() {
      this.#syncExportDims();
      this.#setExportProgress(null);
      this.#els.exportSummary.textContent = this.#buildProjectSummary();
      this.#openDialog(this.#els.exportDialog);
    }

    #buildProjectSummary() {
      this.#layers.updateActivePixels(this.#grid.getPixels());
      const pixels = this.#layers.composite();
      const painted = pixels.filter((p) => p !== EMPTY_COLOR);
      const activeEvents = this.#events.all().slice(0, this.#history.index);
      const colors = [...new Set(painted)].map((c) => colorLabel(c));
      return [
        `Project: ${this.#state.projectName}`,
        `Canvas: ${CONFIG.GRID_SIZE}×${CONFIG.GRID_SIZE} (${painted.length}/256 px painted)`,
        `Layers: ${this.#layers.count} · Frames: ${this.#frames.count} · Strokes: ${activeEvents.length}`,
        `Colours: ${colors.length > 0 ? colors.join(', ') : 'None'}`,
        `Updated: ${new Date(this.#state.updatedAt).toLocaleString()}`,
      ].join('\n');
    }

    async #copyProjectSummary() {
      const text = this.#buildProjectSummary();
      try {
        await navigator.clipboard?.writeText(text);
        this.#toast.show('Project summary copied');
      } catch {
        this.#toast.show('Summary ready in Export Center');
      }
    }

    #setExportProgress(pct, text = '') {
      const { exportProgressWrap, exportProgressBar, exportProgressText } = this.#els;
      if (pct === null) {
        exportProgressWrap.hidden = true;
        exportProgressBar.style.width = '0%';
        return;
      }
      exportProgressWrap.hidden = false;
      exportProgressBar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      exportProgressText.textContent = text;
    }

    async #runExport() {
      const scale = this.#selectedScale();
      const transparent = this.#els.exportTransparent.checked;
      const bgColor = this.#els.exportBg.value;
      const px = CONFIG.GRID_SIZE * scale;

      try {
        this.#setExportProgress(35, `Rendering ${px}×${px} PNG...`);
        this.#layers.updateActivePixels(this.#grid.getPixels());
        const blob = await Exporter.toBlob(this.#layers.composite(), CONFIG.GRID_SIZE, scale, transparent, bgColor);
        this.#setExportProgress(100, 'Download ready');
        Exporter.download(blob, `${Exporter.slug(this.#state.projectName)}-${px}px.png`);
        this.#toast.show(`Exported ${px} × ${px} PNG`);
      } catch {
        this.#setExportProgress(null);
        this.#toast.show('PNG export failed. Please try again.');
      }
    }

    async #exportCenterGif() {
      const scale = Math.min(32, this.#selectedScale());
      const bgColor = this.#els.exportBg.value;
      const fps = Number(this.#els.exportFps.value) || 8;
      const delayMs = Math.max(20, Math.round(1000 / fps));

      try {
        this.#setExportProgress(30, `Encoding ${this.#frames.count}-frame GIF...`);
        this.#frames.updateActivePixels(this.#layers.composite());
        const frames = this.#frames.all().map((f) => ({ ...f, durationMs: delayMs }));
        const blob = GifEncoder.encode(frames, CONFIG.GRID_SIZE, scale, this.#anim.loop, bgColor);
        this.#setExportProgress(100, 'Animated GIF exported');
        Exporter.download(blob, `${Exporter.slug(this.#state.projectName)}.gif`);
        this.#toast.show(`Exported ${this.#frames.count}-frame animated GIF (${fps} FPS)`);
      } catch {
        this.#setExportProgress(null);
        this.#toast.show('Animated GIF export failed.');
      }
    }

    async #exportCenterSpriteSheet() {
      const scale = Math.min(32, this.#selectedScale());
      const transparent = this.#els.exportTransparent.checked;
      const bgColor = this.#els.exportBg.value;

      try {
        this.#setExportProgress(40, `Rendering ${this.#frames.count}-frame sprite sheet...`);
        this.#frames.updateActivePixels(this.#layers.composite());
        const blob = await Exporter.spriteSheetToBlob(this.#frames.all(), CONFIG.GRID_SIZE, scale, transparent, bgColor);
        this.#setExportProgress(100, 'Sprite sheet exported');
        Exporter.download(blob, `${Exporter.slug(this.#state.projectName)}-spritesheet.png`);
        this.#toast.show(`Exported ${this.#frames.count}-frame sprite sheet`);
      } catch {
        this.#setExportProgress(null);
        this.#toast.show('Sprite sheet export failed.');
      }
    }

    async #exportTimeLapseGif() {
      const activeEvents = this.#events.all().slice(0, this.#history.index);
      if (activeEvents.length === 0) {
        this.#toast.show('Draw some strokes first to export a Time-Lapse');
        return;
      }

      const scale = Math.min(32, this.#selectedScale());
      const bgColor = this.#els.exportBg.value;
      const fps = Number(this.#els.exportFps.value) || 8;
      const delayMs = Math.max(40, Math.round(1000 / fps));

      try {
        this.#setExportProgress(25, `Reconstructing ${activeEvents.length} strokes...`);
        const canvas = this.#history.baseSnapshot();
        const frames = [{ pixels: [...canvas], durationMs: delayMs }];

        activeEvents.forEach((ev) => {
          (ev.changes || []).forEach((ch) => { canvas[ch.i] = ch.c; });
          frames.push({ pixels: [...canvas], durationMs: delayMs });
        });
        // Hold final frame slightly longer
        frames[frames.length - 1].durationMs = Math.max(600, delayMs * 4);

        this.#setExportProgress(75, 'Encoding Time-Lapse GIF...');
        const blob = GifEncoder.encode(frames, CONFIG.GRID_SIZE, scale, true, bgColor);
        this.#setExportProgress(100, 'Time-Lapse GIF exported');
        Exporter.download(blob, `${Exporter.slug(this.#state.projectName)}-timelapse.gif`);
        this.#toast.show(`Exported ${activeEvents.length}-stroke Time-Lapse GIF`);
      } catch {
        this.#setExportProgress(null);
        this.#toast.show('Time-Lapse export failed.');
      }
    }

    #exportProjectJson() {
      this.#commitProjectName();
      this.#layers.updateActivePixels(this.#grid.getPixels());
      const pixels = this.#layers.composite();
      const activeEvents = this.#events.all().slice(0, this.#history.index);
      const colorsUsed = [...new Set(pixels.filter((p) => p !== EMPTY_COLOR))];

      const payload = {
        app: 'PixelReplay',
        format: 'pixelreplay-project',
        version: CONFIG.STORAGE_VERSION,
        id: this.#state.projectId,
        name: this.#state.projectName,
        canvas: {
          width: CONFIG.GRID_SIZE,
          height: CONFIG.GRID_SIZE,
          totalPixels: this.#grid.totalPixels,
        },
        pixels,
        layers: this.#layers.serialize(),
        frames: this.#frames.serialize(),
        events: activeEvents,
        history: this.#history.serialize(),
        createdAt: this.#state.createdAt,
        updatedAt: this.#state.updatedAt,
        exportedAt: new Date().toISOString(),
        metadata: {
          strokeCount: activeEvents.length,
          layerCount: this.#layers.count,
          frameCount: this.#frames.count,
          pixelsPainted: pixels.filter((p) => p !== EMPTY_COLOR).length,
          colorsUsed,
          palette: CONFIG.PALETTE,
        },
      };

      this.#setExportProgress(100, 'Project JSON exported');
      Exporter.downloadJson(payload, `${Exporter.slug(this.#state.projectName)}-project.json`);
      this.#toast.show('Exported project JSON');
    }

    #exportHistoryJson() {
      this.#commitProjectName();
      const activeEvents = this.#events.all().slice(0, this.#history.index);

      const payload = {
        app: 'PixelReplay',
        format: 'pixelreplay-history',
        version: CONFIG.STORAGE_VERSION,
        projectId: this.#state.projectId,
        projectName: this.#state.projectName,
        canvas: {
          width: CONFIG.GRID_SIZE,
          height: CONFIG.GRID_SIZE,
        },
        createdAt: this.#state.createdAt,
        updatedAt: this.#state.updatedAt,
        exportedAt: new Date().toISOString(),
        strokeCount: activeEvents.length,
        events: activeEvents,
      };

      this.#setExportProgress(100, 'History JSON exported');
      Exporter.downloadJson(payload, `${Exporter.slug(this.#state.projectName)}-history.json`);
      this.#toast.show('Exported drawing history JSON');
    }

    /* ---- Ctrl+K Command Palette ---- */

    #commandCatalog() {
      return [
        { label: 'Tool: Pencil', hint: 'P', run: () => this.#setTool('pencil') },
        { label: 'Tool: Eraser', hint: 'E', run: () => this.#setTool('eraser') },
        { label: 'Tool: Bucket Fill', hint: 'B', run: () => this.#setTool('bucket') },
        { label: 'Tool: Eyedropper', hint: 'I', run: () => this.#setTool('eyedropper') },
        { label: 'Tool: Straight Line', hint: 'L', run: () => this.#setTool('line') },
        { label: 'Tool: Rectangle', hint: 'R', run: () => this.#setTool('rect') },
        { label: 'Tool: Filled Rectangle', hint: 'Shift+R', run: () => this.#setTool('rect-fill') },
        { label: 'Tool: Circle', hint: 'C', run: () => this.#setTool('circle') },
        { label: 'Tool: Filled Circle', hint: 'Shift+C', run: () => this.#setTool('circle-fill') },
        { label: 'Tool: Pattern Brush', hint: 'T', run: () => this.#setTool('pattern') },
        { label: 'Tool: Checkerboard Brush', hint: 'K', run: () => this.#setTool('checker') },
        { label: 'Tool: Pixel Dithering', hint: 'D', run: () => this.#setTool('dither') },
        { label: 'Tool: Pan Canvas', hint: 'H', run: () => this.#setTool('pan') },
        { label: 'Cycle Symmetry Mode', hint: 'M', run: () => this.#cycleSymmetry() },
        { label: 'Toggle Pixel Grid', hint: 'G', run: () => this.#updateSetting('showGrid', !this.#settings.showGrid) },
        { label: 'Zoom: Fit to Screen (100%)', hint: '0', run: () => this.#fitToScreen() },
        { label: 'Time-Lapse: Play / Pause', hint: 'Space', run: () => { if (this.#replay.state === 'playing') this.#replay.pause(); else this.#replay.play(); } },
        { label: 'Project: Save Now', hint: 'Ctrl+S', run: () => this.#save() },
        { label: 'Project: New Project', hint: 'Gallery', run: () => this.#newProject() },
        { label: 'Open Project Gallery', hint: 'Projects', run: () => this.#openProjects() },
        { label: 'Open Export Center', hint: 'PNG / GIF / JSON', run: () => this.#openExport() },
        { label: 'Open Template Gallery', hint: '60 Starters', run: () => this.#openTemplates() },
        { label: 'Open Image-to-Pixel Converter', hint: 'PNG / JPG', run: () => this.#openConverter() },
        { label: 'Layers: Create New Layer', hint: 'Layer', run: () => this.#createLayer() },
        { label: 'Animation: Add New Frame', hint: 'Frame', run: () => this.#newAnimFrame() },
        { label: 'Assistant: Clean Isolated Pixels', hint: 'Rule-based', run: () => this.#cleanIsolatedPixels() },
        { label: 'Assistant: Mirror Horizontally', hint: 'Rule-based', run: () => this.#mirrorHorizontally() },
        { label: 'Launch Hackathon Demo Mode', hint: 'Tour', run: () => this.startDemo() },
        { label: 'Open Settings', hint: 'Prefs', run: () => this.#openDialog(this.#els.settingsDialog) },
      ];
    }

    #bindCommandPalette() {
      const { cmdInput } = this.#els;
      cmdInput.addEventListener('input', () => {
        this.#cmdSelectedIndex = 0;
        this.#renderCommandList();
      });
      cmdInput.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (this.#cmdMatches.length > 0) {
            this.#cmdSelectedIndex = (this.#cmdSelectedIndex + 1) % this.#cmdMatches.length;
            this.#renderCommandList();
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (this.#cmdMatches.length > 0) {
            this.#cmdSelectedIndex = (this.#cmdSelectedIndex - 1 + this.#cmdMatches.length) % this.#cmdMatches.length;
            this.#renderCommandList();
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const chosen = this.#cmdMatches[this.#cmdSelectedIndex];
          if (chosen) this.#runCommand(chosen);
        }
      });
    }

    #openCommandPalette() {
      this.#els.cmdInput.value = '';
      this.#cmdSelectedIndex = 0;
      this.#renderCommandList();
      this.#openDialog(this.#els.cmdDialog);
      this.#els.cmdInput.focus?.();
    }

    #renderCommandList() {
      const query = (this.#els.cmdInput.value || '').trim().toLowerCase();
      const all = this.#commandCatalog();
      this.#cmdMatches = query
        ? all.filter((c) => c.label.toLowerCase().includes(query) || c.hint.toLowerCase().includes(query))
        : all;

      if (this.#cmdSelectedIndex >= this.#cmdMatches.length) this.#cmdSelectedIndex = 0;

      const frag = document.createDocumentFragment();
      if (this.#cmdMatches.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'projects-empty';
        empty.textContent = 'No matching commands.';
        this.#els.cmdList.replaceChildren(empty);
        return;
      }

      this.#cmdMatches.forEach((cmd, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cmd-item';
        if (idx === this.#cmdSelectedIndex) btn.classList.add('is-selected');
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', String(idx === this.#cmdSelectedIndex));

        const label = document.createElement('span');
        label.textContent = cmd.label;
        const hint = document.createElement('small');
        hint.textContent = cmd.hint;

        btn.append(label, hint);
        btn.addEventListener('click', () => this.#runCommand(cmd));
        frag.append(btn);
      });

      this.#els.cmdList.replaceChildren(frag);
    }

    #runCommand(cmd) {
      if (this.#els.cmdDialog.open) this.#els.cmdDialog.close();
      cmd.run();
    }

    /* ---- Site UX Features (Theme, Cookie, Search, Mobile Menu, Scroll, Contact, UTM) ---- */

    #bindSiteFeatures() {
      const {
        themeToggle, mobileMenuBtn, mobileDrawer, mobileProjectsBtn, mobileExportBtn, mobileContactBtn,
        siteSearch, siteSearchResults, scrollProgress, appLoader, backToTop,
        floatingContactBtn, cookieBanner, cookieAcceptBtn, cookieDeclineBtn,
        utmBadge, copyShareLinkBtn, footerPrintBtn,
        contactDialog, contactForm, contactName, contactEmail, contactPasscode,
        contactPassToggle, contactMessage, contactStatus,
      } = this.#els;

      // 1. Loading animation fade-out
      if (appLoader) {
        requestAnimationFrame(() => appLoader.classList.add('is-done'));
      }

      // 2. Dark / Light theme toggle
      const themeKey = 'pixelreplay:v1:theme';
      const applyTheme = (mode) => {
        document.documentElement.dataset.theme = mode;
        const isDark = mode !== 'light';
        themeToggle.setAttribute('aria-pressed', String(isDark));
        themeToggle.querySelector('use')?.setAttribute('href', isDark ? '#i-moon' : '#i-sun');
        themeToggle.dataset.tooltip = isDark ? 'Switch to light mode' : 'Switch to dark mode';
      };
      let savedTheme = 'dark';
      try { savedTheme = localStorage.getItem(themeKey) === 'light' ? 'light' : 'dark'; } catch {}
      applyTheme(savedTheme);
      themeToggle.addEventListener('click', () => {
        const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
        applyTheme(next);
        try { localStorage.setItem(themeKey, next); } catch {}
        this.#toast.show(next === 'light' ? 'Light mode enabled' : 'Dark mode enabled');
      });

      // 3. Simple cookie banner
      const cookieKey = 'pixelreplay:v1:cookie-consent';
      let consent = null;
      try { consent = localStorage.getItem(cookieKey); } catch {}
      if (!consent && cookieBanner) cookieBanner.hidden = false;
      const setConsent = (choice) => {
        try { localStorage.setItem(cookieKey, choice); } catch {}
        cookieBanner.hidden = true;
        this.#toast.show(choice === 'accepted' ? 'Storage preferences saved' : 'Essential storage only');
      };
      cookieAcceptBtn.addEventListener('click', () => setConsent('accepted'));
      cookieDeclineBtn.addEventListener('click', () => setConsent('declined'));

      // 4. Mobile menu drawer
      mobileMenuBtn.addEventListener('click', () => {
        const open = !mobileDrawer.hidden;
        mobileDrawer.hidden = open;
        mobileMenuBtn.setAttribute('aria-expanded', String(!open));
      });
      mobileProjectsBtn.addEventListener('click', () => {
        mobileDrawer.hidden = true;
        mobileMenuBtn.setAttribute('aria-expanded', 'false');
        this.#openProjects();
      });
      mobileExportBtn.addEventListener('click', () => {
        mobileDrawer.hidden = true;
        mobileMenuBtn.setAttribute('aria-expanded', 'false');
        this.#openExport();
      });
      mobileContactBtn.addEventListener('click', () => {
        mobileDrawer.hidden = true;
        mobileMenuBtn.setAttribute('aria-expanded', 'false');
        this.#openDialog(contactDialog);
      });

      // 5. Site search (searches studio commands + FAQ)
      const renderSearch = () => {
        const q = (siteSearch.value || '').trim().toLowerCase();
        if (!q) {
          siteSearchResults.hidden = true;
          return;
        }
        const matches = this.#commandCatalog().filter(
          (c) => c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q)
        ).slice(0, 6);

        const frag = document.createDocumentFragment();
        if (matches.length === 0) {
          const empty = document.createElement('p');
          empty.className = 'projects-empty';
          empty.textContent = 'No matching features';
          frag.append(empty);
        } else {
          matches.forEach((m) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'cmd-item';
            btn.setAttribute('role', 'option');
            const labelSpan = document.createElement('span');
            labelSpan.textContent = m.label;
            const hintSmall = document.createElement('small');
            hintSmall.textContent = m.hint;
            btn.append(labelSpan, hintSmall);
            btn.addEventListener('click', () => {
              siteSearch.value = '';
              siteSearchResults.hidden = true;
              m.run();
            });
            frag.append(btn);
          });
        }
        siteSearchResults.replaceChildren(frag);
        siteSearchResults.hidden = false;
      };
      siteSearch.addEventListener('input', renderSearch);
      document.addEventListener('click', (e) => {
        if (!siteSearch.contains(e.target) && !siteSearchResults.contains(e.target)) {
          siteSearchResults.hidden = true;
        }
      });

      // 6. Scroll progress bar & Back to top button
      const updateScroll = () => {
        const doc = document.documentElement;
        const max = Math.max(0, (doc.scrollHeight || 0) - (window.innerHeight || 0));
        const y = window.scrollY || 0;
        const pct = max > 0 ? Math.min(100, Math.round((y / max) * 100)) : 0;
        if (scrollProgress) scrollProgress.style.width = `${pct}%`;
        if (backToTop) backToTop.hidden = y < 180;
      };
      window.addEventListener('scroll', updateScroll, { passive: true });
      backToTop.addEventListener('click', () => {
        window.scrollTo?.({ top: 0, behavior: 'smooth' });
      });

      // 7. UTM badge, Copy Share Link & Print
      if (this.#utm.hasParams && utmBadge) {
        utmBadge.textContent = `UTM: ${this.#utm.summary()}`;
        utmBadge.hidden = false;
      }
      copyShareLinkBtn.addEventListener('click', async () => {
        const shareUrl = this.#utm.appendToUrl(window.location?.href || 'https://pixelreplay.local/');
        try {
          await navigator.clipboard?.writeText(shareUrl);
        } catch {
          /* clipboard fallback */
        }
        copyShareLinkBtn.textContent = 'Copied!';
        setTimeout(() => { copyShareLinkBtn.textContent = 'Copy Share Link'; }, 1600);
        this.#toast.show('Share link copied with UTM params');
      });
      footerPrintBtn.addEventListener('click', () => window.print?.());

      // 8. Floating Contact button, Password visibility toggle & Form success/error states
      floatingContactBtn.addEventListener('click', () => {
        contactStatus.hidden = true;
        this.#openDialog(contactDialog);
      });
      contactPassToggle.addEventListener('click', () => {
        const hidden = contactPasscode.type === 'password';
        contactPasscode.type = hidden ? 'text' : 'password';
        contactPassToggle.setAttribute('aria-pressed', String(hidden));
        contactPassToggle.setAttribute('aria-label', hidden ? 'Hide passcode' : 'Show passcode');
        contactPassToggle.querySelector('use')?.setAttribute('href', hidden ? '#i-eye-off' : '#i-eye');
      });
      contactForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = (contactName.value || '').trim();
        const email = (contactEmail.value || '').trim();
        const msg = (contactMessage.value || '').trim();
        const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

        if (!name || !emailOk || msg.length < 5) {
          contactStatus.className = 'form-status is-error';
          contactStatus.textContent = !name
            ? 'Please enter your name.'
            : !emailOk
              ? 'Please enter a valid email address.'
              : 'Please enter a message of at least 5 characters.';
          contactStatus.hidden = false;
          return;
        }

        const utmText = this.#utm.hasParams ? ` (${this.#utm.summary()})` : '';
        contactStatus.className = 'form-status is-success';
        contactStatus.textContent = `Message sent! Thank you, ${name}.${utmText}`;
        contactStatus.hidden = false;
        contactForm.reset();
        contactPasscode.type = 'password';
        contactPassToggle.setAttribute('aria-pressed', 'false');
        contactPassToggle.querySelector('use')?.setAttribute('href', '#i-eye');
        this.#toast.show('Feedback submitted');
      });
    }

    /* ---- Keyboard shortcuts ---- */

    #bindShortcuts() {
      document.addEventListener('keydown', (e) => {
        const t = e.target;
        const typing =
          (t instanceof HTMLInputElement && t.type !== 'checkbox' && t.type !== 'radio' && t.type !== 'range') ||
          t instanceof HTMLSelectElement ||
          t instanceof HTMLTextAreaElement ||
          t?.isContentEditable;

        if (e.ctrlKey || e.metaKey) {
          const key = e.key.toLowerCase();
          if (key === 'k') {
            e.preventDefault();
            if (this.#els.cmdDialog.open) this.#els.cmdDialog.close();
            else this.#openCommandPalette();
          } else if (key === 's') {
            e.preventDefault();
            this.#save();
          } else if (key === 'z' && !typing) {
            e.preventDefault();
            if (e.shiftKey) this.#redo(); else this.#undo();
          } else if (key === 'y' && !typing) {
            e.preventDefault();
            this.#redo();
          }
          return;
        }

        if (typing || e.altKey || e.repeat || document.querySelector('dialog[open]')) return;

        if (e.code === 'Space') {
          e.preventDefault();
          if (this.#replay.state === 'playing') this.#replay.pause();
          else this.#replay.play();
          return;
        }

        if (e.key === 'Escape' && this.#replay.state !== 'idle') {
          this.#replay.stop();
          return;
        }

        switch (e.key.toLowerCase()) {
          case 'p': this.#setTool('pencil'); break;
          case 'e': this.#setTool('eraser'); break;
          case 'b': this.#setTool('bucket'); break;
          case 'i': this.#setTool('eyedropper'); break;
          case 'l': this.#setTool('line'); break;
          case 'r': this.#setTool(e.shiftKey ? 'rect-fill' : 'rect'); break;
          case 'c': this.#setTool(e.shiftKey ? 'circle-fill' : 'circle'); break;
          case 't': this.#setTool('pattern'); break;
          case 'k': this.#setTool('checker'); break;
          case 'd': this.#setTool('dither'); break;
          case 'h': this.#setTool('pan'); break;
          case 'm': this.#cycleSymmetry(); break;
          case 'g': this.#updateSetting('showGrid', !this.#settings.showGrid); break;
          case '+':
          case '=': this.#stepZoom(1); break;
          case '-':
          case '_': this.#stepZoom(-1); break;
          case '0': this.#fitToScreen(); break;
          default: {
            const swatch = CONFIG.PALETTE.find((c) => c.key === e.key);
            if (swatch) this.#setColor(swatch.hex);
          }
        }
      });
    }

    /* ---- Interface sync ---- */

    #syncAll() {
      this.#els.canvasSizeLabels.forEach((el) => {
        el.textContent = `${CONFIG.GRID_SIZE} × ${CONFIG.GRID_SIZE}`;
      });
      this.#els.projectName.value = this.#state.projectName;
      this.#els.infoTotal.textContent = String(this.#grid.totalPixels);

      this.#syncTools();
      this.#syncSymmetry();
      this.#applyViewport();
      this.#syncLayersUI();
      this.#syncStats();
      this.#syncHistory();
      this.#syncDrawingInfo();
      this.#syncAnimationUI();
      this.#syncOnionSkin();
    }

    #syncTools() {
      const { tool, color } = this.#state;

      this.#els.toolButtons.forEach((btn) =>
        btn.setAttribute('aria-pressed', String(btn.dataset.tool === tool))
      );
      this.#els.swatches.forEach((btn) =>
        btn.setAttribute('aria-pressed', String(btn.dataset.color === color))
      );
      this.#els.stageHint.textContent = CONFIG.TOOLS[tool].hint;
    }

    #syncHistory() {
      const { undoBtn, redoBtn, historyReadout, statHistory } = this.#els;
      const hist = (this.#frames.count > 1 || this.#frames.activeIndex > 0)
        ? this.#frames.activeHistory
        : this.#history;
      const canUndo = hist.canUndo();
      const canRedo = hist.canRedo();
      const { position, total } = hist;

      undoBtn.disabled = !canUndo;
      redoBtn.disabled = !canRedo;
      undoBtn.dataset.tooltip = canUndo ? 'Undo (Ctrl+Z)' : 'Nothing to undo';
      redoBtn.dataset.tooltip = canRedo ? 'Redo (Ctrl+Y)' : 'Nothing to redo';

      historyReadout.textContent = `${position} / ${total}`;
      historyReadout.setAttribute('aria-label', `History entry ${position} of ${total}`);
      statHistory.textContent = `${position} of ${total}`;
    }

    /* ---- Animation Studio ---- */

    #bindAnimation() {
      const {
        animNewFrame, animDupFrame, animDelFrame, animMoveLeft, animMoveRight,
        animPlayBtn, animStopBtn, animLoopBtn, animFps, animFrameDuration,
        animOnionBtn, animOnionPrev, animOnionNext, animExportSheet, animExportGif,
      } = this.#els;

      animNewFrame.addEventListener('click', () => this.#newAnimFrame());
      animDupFrame.addEventListener('click', () => this.#dupAnimFrame());
      animDelFrame.addEventListener('click', () => this.#delAnimFrame());
      animMoveLeft.addEventListener('click', () => this.#moveAnimFrame(-1));
      animMoveRight.addEventListener('click', () => this.#moveAnimFrame(1));

      animPlayBtn.addEventListener('click', () => this.#toggleAnimPlay());
      animStopBtn.addEventListener('click', () => this.#stopAnim());
      animLoopBtn.addEventListener('click', () => {
        this.#anim.loop = !this.#anim.loop;
        animLoopBtn.setAttribute('aria-pressed', String(this.#anim.loop));
      });
      animFps.addEventListener('change', (e) => {
        this.#anim.fps = Number(e.target.value) || 8;
        this.#frames.setDefaultFps(this.#anim.fps);
        this.#syncAnimationUI();
      });
      animFrameDuration.addEventListener('change', (e) => {
        this.#frames.setFrameDuration(this.#frames.activeIndex, e.target.value);
        this.#syncAnimationUI();
      });

      animOnionBtn.addEventListener('click', () => {
        this.#anim.onion = !this.#anim.onion;
        this.#syncOnionSkin();
        this.#syncAnimationUI();
      });
      animOnionPrev.addEventListener('click', () => {
        this.#anim.onionPrev = !this.#anim.onionPrev;
        this.#syncOnionSkin();
        this.#syncAnimationUI();
      });
      animOnionNext.addEventListener('click', () => {
        this.#anim.onionNext = !this.#anim.onionNext;
        this.#syncOnionSkin();
        this.#syncAnimationUI();
      });

      animExportSheet.addEventListener('click', () => this.#exportSpriteSheet());
      animExportGif.addEventListener('click', () => this.#exportGif());
    }

    #selectAnimFrame(index) {
      this.#frames.updateActivePixels(this.#grid.getPixels());
      if (!this.#frames.selectFrame(index)) return;
      this.#grid.loadPixels(this.#frames.activeFrame.pixels);
      this.#syncAll();
    }

    #newAnimFrame() {
      this.#frames.updateActivePixels(this.#grid.getPixels());
      this.#frames.createFrame();
      this.#grid.loadPixels(this.#frames.activeFrame.pixels);
      this.#markChanged();
      this.#syncAll();
      this.#toast.show(`Added Frame ${this.#frames.activeIndex + 1}`);
    }

    #dupAnimFrame() {
      this.#frames.updateActivePixels(this.#grid.getPixels());
      this.#frames.duplicateFrame();
      this.#grid.loadPixels(this.#frames.activeFrame.pixels);
      this.#markChanged();
      this.#syncAll();
      this.#toast.show(`Duplicated to Frame ${this.#frames.activeIndex + 1}`);
    }

    #delAnimFrame() {
      if (!this.#frames.deleteFrame()) return;
      this.#grid.loadPixels(this.#frames.activeFrame.pixels);
      this.#markChanged();
      this.#syncAll();
      this.#toast.show('Deleted frame');
    }

    #moveAnimFrame(delta) {
      const idx = this.#frames.activeIndex;
      if (!this.#frames.moveFrame(idx, idx + delta)) return;
      this.#markChanged();
      this.#syncAll();
    }

    #toggleAnimPlay() {
      if (this.#anim.playing) {
        clearTimeout(this.#anim.timer);
        this.#anim.timer = null;
        this.#anim.token += 1;
        this.#anim.playing = false;
        this.#syncAnimationUI();
        return;
      }

      this.#frames.updateActivePixels(this.#grid.getPixels());
      this.#anim.playing = true;
      this.#anim.token += 1;
      if (this.#anim.previewIndex >= this.#frames.count) this.#anim.previewIndex = 0;
      this.#syncAnimationUI();
      this.#stepAnim(this.#anim.token);
    }

    #stepAnim(token) {
      if (!this.#anim.playing || token !== this.#anim.token) return;
      const frames = this.#frames.all();
      const idx = this.#anim.previewIndex;
      const frame = frames[idx];
      if (!frame) return;

      this.#drawAnimPreview(frame.pixels, idx);

      const next = idx + 1;
      if (next >= frames.length) {
        if (!this.#anim.loop) {
          this.#anim.playing = false;
          this.#anim.previewIndex = 0;
          this.#syncAnimationUI();
          return;
        }
        this.#anim.previewIndex = 0;
      } else {
        this.#anim.previewIndex = next;
      }

      this.#anim.timer = setTimeout(() => this.#stepAnim(token), frame.durationMs || 125);
    }

    #stopAnim() {
      clearTimeout(this.#anim.timer);
      this.#anim.timer = null;
      this.#anim.token += 1;
      this.#anim.playing = false;
      this.#anim.previewIndex = this.#frames.activeIndex;
      this.#syncAnimationUI();
    }

    #syncOnionSkin() {
      if (!this.#anim.onion) {
        this.#grid.setOnionSkin(null, null);
        return;
      }
      const prev = this.#anim.onionPrev ? this.#frames.previousFrame?.pixels ?? null : null;
      const next = this.#anim.onionNext ? this.#frames.nextFrame?.pixels ?? null : null;
      this.#grid.setOnionSkin(prev, next);
    }

    #syncAnimationUI() {
      const {
        animFrameCount, animDelFrame, animMoveLeft, animMoveRight,
        animPlayBtn, animStopBtn, animLoopBtn, animFrameDuration,
        animOnionBtn, animOnionPrev, animOnionNext,
      } = this.#els;

      const count = this.#frames.count;
      const activeIdx = this.#frames.activeIndex;
      const activeFrame = this.#frames.activeFrame;

      animFrameCount.textContent = plural(count, 'frame');
      animDelFrame.disabled = count <= 1;
      animMoveLeft.disabled = activeIdx <= 0;
      animMoveRight.disabled = activeIdx >= count - 1;
      animStopBtn.disabled = !this.#anim.playing && this.#anim.previewIndex === activeIdx;
      animLoopBtn.setAttribute('aria-pressed', String(this.#anim.loop));
      animFrameDuration.value = String(activeFrame.durationMs);

      animOnionBtn.setAttribute('aria-pressed', String(this.#anim.onion));
      animOnionPrev.setAttribute('aria-pressed', String(this.#anim.onionPrev));
      animOnionNext.setAttribute('aria-pressed', String(this.#anim.onionNext));
      animOnionPrev.disabled = !this.#anim.onion;
      animOnionNext.disabled = !this.#anim.onion;

      animPlayBtn.querySelector('use')?.setAttribute('href', this.#anim.playing ? '#i-pause' : '#i-play');
      animPlayBtn.setAttribute('aria-label', this.#anim.playing ? 'Pause animation' : 'Play animation');

      if (!this.#anim.playing) {
        this.#drawAnimPreview(this.#grid.getPixels(), activeIdx);
      }
      this.#renderAnimTimeline();
    }

    #drawAnimPreview(pixels, frameIdx) {
      const canvas = this.#els.animPreviewCanvas;
      const ctx = canvas.getContext('2d');
      const size = CONFIG.GRID_SIZE;
      const scale = Math.max(1, Math.floor(canvas.width / size));
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      pixels.forEach((color, i) => {
        if (!color || color === EMPTY_COLOR) return;
        ctx.fillStyle = color;
        ctx.fillRect((i % size) * scale, Math.floor(i / size) * scale, scale, scale);
      });
      this.#els.animPreviewLabel.textContent = `Frame ${frameIdx + 1} / ${this.#frames.count}`;
    }

    #renderAnimTimeline() {
      const timeline = this.#els.animTimeline;
      const fragment = document.createDocumentFragment();
      const size = CONFIG.GRID_SIZE;
      const activeIdx = this.#frames.activeIndex;

      this.#frames.all().forEach((frame, idx) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'frame-card';
        card.setAttribute('role', 'listitem');
        card.setAttribute('aria-current', String(idx === activeIdx));

        const thumb = document.createElement('canvas');
        thumb.className = 'frame-thumb';
        thumb.width = size;
        thumb.height = size;
        const ctx = thumb.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        const pixels = idx === activeIdx ? this.#grid.getPixels() : frame.pixels;
        pixels.forEach((c, i) => {
          ctx.fillStyle = c;
          ctx.fillRect(i % size, Math.floor(i / size), 1, 1);
        });

        const meta = document.createElement('span');
        meta.className = 'frame-meta';
        meta.textContent = `#${idx + 1} · ${frame.durationMs}ms`;

        card.append(thumb, meta);
        card.addEventListener('click', () => this.#selectAnimFrame(idx));
        fragment.append(card);
      });

      timeline.replaceChildren(fragment);
    }

    async #exportSpriteSheet() {
      this.#frames.updateActivePixels(this.#grid.getPixels());
      try {
        const blob = await Exporter.spriteSheetToBlob(
          this.#frames.all(),
          CONFIG.GRID_SIZE,
          16,
          this.#els.exportTransparent.checked
        );
        Exporter.download(blob, `${Exporter.slug(this.#state.projectName)}-spritesheet.png`);
        this.#toast.show(`Exported ${this.#frames.count}-frame sprite sheet PNG`);
      } catch {
        this.#toast.show('Sprite sheet export failed');
      }
    }

    #exportGif() {
      this.#frames.updateActivePixels(this.#grid.getPixels());
      try {
        const blob = GifEncoder.encode(this.#frames.all(), CONFIG.GRID_SIZE, 16, this.#anim.loop);
        Exporter.download(blob, `${Exporter.slug(this.#state.projectName)}.gif`);
        this.#toast.show(`Exported ${this.#frames.count}-frame animated GIF`);
      } catch {
        this.#toast.show('GIF export failed');
      }
    }

    #syncStats() {
      this.#layers.updateActivePixels(this.#grid.getPixels());
      const pixels = this.#layers.composite();
      const total = pixels.length;
      const painted = pixels.filter((p) => p !== EMPTY_COLOR);
      const filled = painted.length;
      const activeEvents = this.#events.all().slice(0, this.#history.index);
      const strokes = activeEvents.filter((e) => ['draw', 'erase', 'fill', 'template'].includes(e.action)).length;

      this.#els.statPixels.textContent = `${filled} / ${total}`;
      this.#els.statCoverage.textContent = `${Math.round((filled / total) * 100)}%`;
      this.#els.statEmpty.textContent = String(total - filled);
      this.#els.statColors.textContent = String(new Set(painted).size);
      this.#els.statStrokes.textContent = String(strokes);
      this.#els.meterFill.style.width = `${(filled / total) * 100}%`;

      this.#syncAssistantAndAnalytics(pixels, strokes);
    }

    /* ---- Smart Pixel Assistant & Creative Analytics ---- */

    #bindAssistant() {
      const { assistCleanBtn, assistMirrorBtn, assistCheckerBtn } = this.#els;

      assistCleanBtn.addEventListener('click', () => this.#cleanIsolatedPixels());
      assistMirrorBtn.addEventListener('click', () => this.#mirrorHorizontally());
      assistCheckerBtn.addEventListener('click', () => {
        this.#setTool('checker');
        this.#toast.show('Checkerboard brush selected');
      });

      // Live editing time counter (ticks once per second)
      setInterval(() => {
        this.#analytics.tickSecond();
        this.#els.anTime.textContent = formatTime(this.#analytics.editingSeconds * 1000);
      }, 1000);
    }

    #cleanIsolatedPixels() {
      if (this.#lastIsolated.length === 0) return;
      const active = this.#layers.activeLayer;
      if (active.locked || !active.visible) {
        this.#toast.show('Unlock and show the active layer first');
        return;
      }
      const pixels = this.#grid.getPixels();
      const changes = [];
      for (const { i, x, y } of this.#lastIsolated) {
        if (pixels[i] !== EMPTY_COLOR) {
          changes.push({ i, x, y, c: EMPTY_COLOR, prev: pixels[i] });
          pixels[i] = EMPTY_COLOR;
        }
      }
      if (changes.length === 0) return;
      this.#grid.loadPixels(pixels);
      this.#commit({
        action: 'erase',
        label: `Assistant cleaned ${plural(changes.length, 'isolated pixel')}`,
        tool: 'assistant',
        color: EMPTY_COLOR,
        changes,
      });
      this.#toast.show(`Cleaned ${plural(changes.length, 'isolated pixel')}`);
    }

    #mirrorHorizontally() {
      const active = this.#layers.activeLayer;
      if (active.locked || !active.visible) {
        this.#toast.show('Unlock and show the active layer first');
        return;
      }
      const size = CONFIG.GRID_SIZE;
      const pixels = this.#grid.getPixels();
      const changes = [];
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size / 2; x += 1) {
          const left = y * size + x;
          const right = y * size + (size - 1 - x);
          if (pixels[left] !== EMPTY_COLOR && pixels[right] === EMPTY_COLOR) {
            changes.push({ i: right, x: size - 1 - x, y, c: pixels[left], prev: EMPTY_COLOR });
            pixels[right] = pixels[left];
          } else if (pixels[right] !== EMPTY_COLOR && pixels[left] === EMPTY_COLOR) {
            changes.push({ i: left, x, y, c: pixels[right], prev: EMPTY_COLOR });
            pixels[left] = pixels[right];
          }
        }
      }
      if (changes.length === 0) {
        this.#toast.show('Canvas is already horizontally mirrored');
        return;
      }
      this.#grid.loadPixels(pixels);
      this.#commit({
        action: 'draw',
        label: `Assistant mirrored ${plural(changes.length, 'pixel')}`,
        tool: 'assistant',
        color: null,
        changes,
      });
      this.#toast.show('Mirrored artwork horizontally');
    }

    #syncAssistantAndAnalytics(pixels, strokes) {
      const report = SmartAssistant.analyze(pixels, CONFIG.GRID_SIZE);
      this.#lastIsolated = report.isolated;

      this.#els.assistSymmetry.textContent = report.symmetryLabel;
      this.#els.assistIsolated.textContent = String(report.isolated.length);
      this.#els.assistDensity.textContent = `${report.densityPct}%`;
      this.#els.assistPatterns.textContent = report.patterns.length > 0 ? report.patterns.join(', ') : 'None yet';
      this.#els.assistCompleteness.textContent = `${report.completenessPct}%`;

      this.#els.assistCleanBtn.disabled = report.isolated.length === 0;
      this.#els.assistMirrorBtn.disabled = report.filled === 0 || report.hSymPct === 100;

      // Colour distribution pills
      if (report.colorDistribution.length === 0) {
        this.#els.assistColors.textContent = 'No painted pixels yet';
      } else {
        const frag = document.createDocumentFragment();
        report.colorDistribution.slice(0, 6).forEach((entry) => {
          const pill = document.createElement('span');
          pill.className = 'assist-color-pill';
          const dot = document.createElement('span');
          dot.className = 'colour-chip';
          dot.style.setProperty('--chip', entry.hex);
          const txt = document.createElement('span');
          txt.textContent = `${entry.name} ${entry.pct}%`;
          pill.append(dot, txt);
          frag.append(pill);
        });
        this.#els.assistColors.replaceChildren(frag);
      }

      // Improvement tips
      const tipFrag = document.createDocumentFragment();
      report.tips.forEach((tip) => {
        const li = document.createElement('li');
        li.textContent = tip;
        tipFrag.append(li);
      });
      this.#els.assistTips.replaceChildren(tipFrag);

      // Creative Analytics dashboard
      const savedCount = Math.max(1, this.#storage.loadProjects().length);
      const frames = this.#frames.all();
      const avgFrameMs = Math.round(frames.reduce((s, f) => s + (f.durationMs || 125), 0) / Math.max(1, frames.length));

      this.#els.anProjects.textContent = String(savedCount);
      this.#els.anStrokes.textContent = String(strokes);
      this.#els.anPixels.textContent = String(report.filled);
      this.#els.anTime.textContent = formatTime(this.#analytics.editingSeconds * 1000);
      if (report.mostUsedColor) {
        this.#els.anColor.textContent = `${report.mostUsedColor.name} (${report.mostUsedColor.count})`;
        this.#els.anColorChip.style.setProperty('--chip', report.mostUsedColor.hex);
      } else {
        this.#els.anColor.textContent = '–';
        this.#els.anColorChip.style.setProperty('--chip', EMPTY_COLOR);
      }
      this.#els.anUndoRedo.textContent = `${this.#analytics.undoCount} / ${this.#analytics.redoCount}`;
      this.#els.anFrames.textContent = String(frames.length);
      this.#els.anAvgFrame.textContent = `${avgFrameMs} ms`;
      this.#els.anReplayDur.textContent = formatTime(this.#replay.totalDurationMs);
    }

    /* ---- Hackathon Demo Mode ---- */

    #bindDemo() {
      const { demoPrevBtn, demoNextBtn, demoAutoBtn, demoExitBtn } = this.#els;
      demoPrevBtn.addEventListener('click', () => this.#goToDemoStep(this.#demo.step - 1));
      demoNextBtn.addEventListener('click', () => this.#goToDemoStep(this.#demo.step + 1));
      demoAutoBtn.addEventListener('click', () => this.#toggleDemoAuto());
      demoExitBtn.addEventListener('click', () => this.exitDemo());
    }

    #clearDemoTimers() {
      this.#demo.timers.forEach((id) => clearTimeout(id));
      this.#demo.timers = [];
    }

    #demoDelay(fn, ms) {
      const id = setTimeout(() => {
        if (!this.#demo.active) return;
        fn();
      }, ms);
      this.#demo.timers.push(id);
    }

    startDemo() {
      if (this.#replay.state !== 'idle') this.#replay.stop();
      this.#clearDemoTimers();
      this.#demo.active = true;
      this.#demo.auto = false;
      this.#els.demoBar.hidden = false;
      this.#els.demoAutoBtn.textContent = 'Auto-Play';
      this.#goToDemoStep(0);
      this.#toast.show('Hackathon Demo Mode started');
    }

    exitDemo() {
      if (!this.#demo.active) return;
      this.#clearDemoTimers();
      this.#demo.active = false;
      this.#demo.auto = false;
      this.#els.demoBar.hidden = true;
      if (this.#els.exportDialog.open) this.#els.exportDialog.close();
      if (this.#replay.state !== 'idle') this.#replay.stop();
      this.#toast.show('Exited Demo Mode — editor ready');
    }

    #toggleDemoAuto() {
      if (!this.#demo.active) return;
      this.#demo.auto = !this.#demo.auto;
      this.#els.demoAutoBtn.textContent = this.#demo.auto ? 'Pause Tour' : 'Auto-Play';
      if (this.#demo.auto) {
        this.#scheduleAutoAdvance();
      } else {
        this.#clearDemoTimers();
      }
    }

    #scheduleAutoAdvance() {
      if (!this.#demo.active || !this.#demo.auto) return;
      const delays = [2400, 3200, 3600, 4800, 3200, 2500];
      const wait = delays[this.#demo.step] ?? 3000;
      this.#demoDelay(() => {
        if (!this.#demo.auto) return;
        if (this.#demo.step < 5) {
          this.#goToDemoStep(this.#demo.step + 1);
          this.#scheduleAutoAdvance();
        } else {
          this.#demo.auto = false;
          this.#els.demoAutoBtn.textContent = 'Auto-Play';
          this.#toast.show('Demo tour complete! Click Exit Demo to edit freely.');
        }
      }, wait);
    }

    #goToDemoStep(index) {
      const steps = [
        {
          title: 'Welcome to PixelReplay',
          desc: 'A 16×16 pixel art studio where every stroke is recorded separately from undo snapshots for real-time replay.',
          run: () => this.#demoStepIntro(),
        },
        {
          title: 'Sample Pixel-Art Heart & Live Painting',
          desc: 'Painting a 16×16 green heart stroke-by-stroke on the DOM grid while updating coverage and stroke telemetry.',
          run: () => this.#demoStepPaintHeart(),
        },
        {
          title: 'Branching Undo & Redo',
          desc: 'Demonstrating Undo, Redo, and branching: undoing the last stroke and painting a new white sparkle branch.',
          run: () => this.#demoStepBranching(),
        },
        {
          title: 'Time-Lapse Replay Engine',
          desc: 'Reconstructing the artwork from an empty 16×16 state on a separate replay grid at 2× speed.',
          run: () => this.#demoStepReplay(),
        },
        {
          title: 'Crisp PNG & JSON Export',
          desc: 'Exporting sharp scaled PNGs (no smoothing, no UI) plus full Project JSON and Drawing History JSON.',
          run: () => this.#demoStepExport(),
        },
        {
          title: 'Ready for Judges',
          desc: 'Click Exit Demo at any time to draw, load templates, test shortcuts (P/E/B/I/G/Space), or export.',
          run: () => this.#demoStepFinish(),
        },
      ];

      const clamped = Math.max(0, Math.min(steps.length - 1, index));
      this.#clearDemoTimers();
      this.#demo.step = clamped;

      const s = steps[clamped];
      this.#els.demoStepNum.textContent = String(clamped + 1);
      this.#els.demoStepTotal.textContent = String(steps.length);
      this.#els.demoTitle.textContent = s.title;
      this.#els.demoDesc.textContent = s.desc;
      this.#els.demoPrevBtn.disabled = clamped === 0;
      this.#els.demoNextBtn.disabled = clamped === steps.length - 1;

      s.run();
      if (this.#demo.auto) this.#scheduleAutoAdvance();
    }

    #resetCanvasForDemo() {
      if (this.#els.exportDialog.open) this.#els.exportDialog.close();
      if (this.#replay.state !== 'idle') this.#replay.stop();
      const blank = emptyCanvas(this.#grid.totalPixels);
      this.#state.projectId = makeProjectId();
      this.#state.projectName = 'Hackathon Heart Demo';
      this.#state.createdAt = new Date().toISOString();
      this.#state.updatedAt = this.#state.createdAt;
      this.#grid.loadPixels(blank);
      this.#history.resetHistory(blank);
      this.#events.truncate(0);
      this.#syncReplayEvents();
      this.#syncAll();
    }

    #applyDemoStroke(indices, color, label) {
      const size = CONFIG.GRID_SIZE;
      const pixels = this.#grid.getPixels();
      const changes = [];
      indices.forEach((i) => {
        if (pixels[i] !== color) {
          changes.push({ i, x: i % size, y: Math.floor(i / size), c: color, prev: pixels[i] });
          pixels[i] = color;
        }
      });
      if (changes.length === 0) return;
      this.#setColor(color);
      this.#grid.loadPixels(pixels);
      this.#commit({ action: 'draw', label, tool: 'pencil', color, changes });
    }

    #demoHeartStrokes() {
      const tpl = TEMPLATES[0].pixels; // Green Heart (16x16)
      const outline = [];
      const highlights = [];
      const shades = [];
      tpl.forEach((c, i) => {
        if (c === '#00FF66') outline.push(i);
        else if (c === '#FFFFFF' || c === '#CCFFE0') highlights.push(i);
        else if (c === '#00993D') shades.push(i);
      });
      return { outline, highlights, shades };
    }

    #demoStepIntro() {
      this.#resetCanvasForDemo();
      this.#state.lastAction = 'Demo initialized';
      this.#syncDrawingInfo();
    }

    #demoStepPaintHeart() {
      this.#resetCanvasForDemo();
      const { outline, highlights, shades } = this.#demoHeartStrokes();
      this.#applyDemoStroke(outline, '#00FF66', 'Demo: Painted heart body');
      this.#demoDelay(() => this.#applyDemoStroke(highlights, '#CCFFE0', 'Demo: Added mint highlight'), 650);
      this.#demoDelay(() => this.#applyDemoStroke(shades, '#00993D', 'Demo: Added emerald shading'), 1300);
    }

    #demoStepBranching() {
      this.#resetCanvasForDemo();
      const { outline, highlights, shades } = this.#demoHeartStrokes();
      this.#applyDemoStroke(outline, '#00FF66', 'Demo: Painted heart body');
      this.#applyDemoStroke(highlights, '#CCFFE0', 'Demo: Added mint highlight');
      this.#applyDemoStroke(shades, '#00993D', 'Demo: Added emerald shading');

      this.#demoDelay(() => {
        this.#undo();
        this.#toast.show('Demo: Undid shading stroke');
      }, 650);
      this.#demoDelay(() => {
        this.#redo();
        this.#toast.show('Demo: Redid shading stroke');
      }, 1450);
      this.#demoDelay(() => {
        this.#undo();
        // Branch: paint white sparkle pixels instead of emerald shading
        this.#applyDemoStroke([52, 53, 68], '#FFFFFF', 'Demo: Branched with white sparkle');
        this.#toast.show('Demo: Created new branch (old redo discarded)');
      }, 2250);
    }

    #demoStepReplay() {
      if (this.#events.length === 0 || this.#history.index === 0) {
        const { outline, highlights } = this.#demoHeartStrokes();
        this.#applyDemoStroke(outline, '#00FF66', 'Demo: Painted heart body');
        this.#applyDemoStroke(highlights, '#CCFFE0', 'Demo: Added mint highlight');
        this.#applyDemoStroke([52, 53, 68], '#FFFFFF', 'Demo: Branched with white sparkle');
      }
      this.#replay.setSpeed(2);
      this.#replay.restart();
    }

    #demoStepExport() {
      if (this.#replay.state !== 'idle') this.#replay.stop();
      this.#openExport();
      this.#toast.show('Demo: Ready to export crisp 512×512 PNG or JSON');
    }

    #demoStepFinish() {
      if (this.#els.exportDialog.open) this.#els.exportDialog.close();
      if (this.#replay.state !== 'idle') this.#replay.stop();
      this.#toast.show('Demo ready — click Exit Demo to edit freely');
    }

    #syncDrawingInfo() {
      const { tool, color, lastAction } = this.#state;
      this.#els.drawTool.textContent = CONFIG.TOOLS[tool].name;
      this.#els.drawColor.textContent = colorLabel(color);
      this.#els.drawChip.style.setProperty('--chip', color);
      this.#els.activeChip.style.setProperty('--chip', color);
      this.#els.activeName.textContent = colorLabel(color);
      this.#els.activeHex.textContent = color;
      this.#els.drawLast.textContent = lastAction;
    }

    #syncCursor(cell) {
      this.#els.drawCursor.textContent = cell ? `${cell.x + 1}, ${cell.y + 1}` : '–';
    }
  }

  /* ------------------------------------------------------------------------
     Boot (script is loaded with `defer`, so the DOM is ready)
     ------------------------------------------------------------------------ */
  const app = new App();
  app.init();

  // The only global: a console hook. Run  PixelReplay.verifyGrid()  to re-check the grid.
  window.PixelReplay = Object.freeze({
    verifyGrid: () => app.verifyGrid(),
    startDemo: () => app.startDemo(),
    exitDemo: () => app.exitDemo(),
  });

})();
