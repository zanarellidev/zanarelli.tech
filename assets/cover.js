// Cover art drawn in the page: the same story gets the same drawing.
// No third-party images, and nothing for the Content Security Policy to allow.
const coverArt = (() => {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const PALETTES = {
    software: { bg: '#2536ff', a: '#7b86ff', b: '#4a57ff', d: '#101c9e', fg: '#ffffff', hot: '#d6ff3d' },
    cloud: { bg: '#1d1d21', a: '#6d6d74', b: '#45454b', d: '#2a2a2f', fg: '#f4f2ec', hot: '#ff4d23' },
    tech: { bg: '#ff4d23', a: '#2a0b03', b: '#a82c0e', d: '#6e1b07', fg: '#fff4ec', hot: '#0f0f10' },
  };

  function svg(tag, attributes, parent) {
    const node = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    parent?.append(node);
    return node;
  }

  // Seeded generator (mulberry32 over an FNV-style hash of the seed text).
  // Decorative only: never use it where randomness matters for security.
  function generator(seed) {
    let state = 0x811c9dc5;
    for (const character of seed) state = Math.imul(state ^ character.codePointAt(0), 16777619);
    return () => {
      state = Math.trunc(state + 0x6D2B79F5);
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pick = (random, list) => list[Math.floor(random() * list.length)];

  const TILES = [
    (group, ink) => svg('path', { d: 'M0 0H160A160 160 0 0 1 0 160Z', fill: ink }, group),
    (group, ink) => svg('path', { d: 'M0 160A80 80 0 0 1 160 160Z', fill: ink }, group),
    (group, ink) => {
      for (let r = 36; r <= 144; r += 36) {
        svg('path', { d: `M${r} 0A${r} ${r} 0 0 1 0 ${r}`, fill: 'none', stroke: ink, 'stroke-width': 13 }, group);
      }
    },
    (group, ink) => svg('circle', { cx: 80, cy: 80, r: 46, fill: ink }, group),
    () => {},
  ];

  function tiles(canvas, random, color) {
    const inks = [color.a, color.fg, color.hot, color.b];
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 5; column++) {
        const turn = Math.floor(random() * 4) * 90;
        const group = svg('g', { transform: `translate(${column * 160} ${row * 160 - 15}) rotate(${turn} 80 80)` }, canvas);
        const ink = pick(random, inks);
        pick(random, TILES)(group, ink);
      }
    }
  }

  function block(canvas, random, color, x, base) {
    const distance = Math.hypot(x - 560, base - 210);
    if (random() > 0.92 - Math.min(distance, 600) / 900) return;
    const height = 8 + Math.max(0, 1 - distance / 430) * 120 * random();
    const y = base - height;
    const hot = random() > 0.9;
    svg('path', { d: `M${x} ${y}l31 -16 31 16 -31 16z`, fill: hot ? color.hot : color.a }, canvas);
    svg('path', { d: `M${x} ${y}l31 16v${height}l-31 -16z`, fill: hot ? color.hot : color.b, opacity: hot ? 0.7 : 1 }, canvas);
    svg('path', { d: `M${x + 62} ${y}l-31 16v${height}l31 -16z`, fill: hot ? color.hot : color.d, opacity: hot ? 0.45 : 1 }, canvas);
  }

  function blocks(canvas, random, color) {
    for (let row = -1; row < 14; row++) {
      for (let column = -1; column < 15; column++) {
        block(canvas, random, color, column * 62 + (row % 2 ? 31 : 0), row * 46.5 + 20);
      }
    }
  }

  function halftone(canvas, random, color) {
    const cx = 250 + random() * 300;
    const cy = 140 + random() * 170;
    const radius = 230 + random() * 80;
    for (let y = 12; y < 450; y += 24) {
      for (let x = 12; x < 800; x += 24) {
        const edge = Math.hypot(x - cx, y - cy) / radius;
        const light = Math.hypot(x - cx + 90, y - cy + 90) / radius;
        const size = edge < 1 ? 2 + 11 * Math.max(0.08, 1 - light * 0.75) : 1.6;
        let fill = edge < 1 ? color.fg : color.a;
        if (edge < 0.34) fill = color.hot;
        svg('circle', { cx: x, cy: y, r: size.toFixed(1), fill }, canvas);
      }
    }
  }

  function orbits(canvas, random, color) {
    const cx = 430 + random() * 220;
    const cy = 150 + random() * 150;
    const nodes = [];
    for (let ring = 1; ring <= 15; ring++) {
      const radius = ring * 38;
      const strong = ring % 4 === 0;
      svg('circle', { cx, cy, r: radius, fill: 'none', stroke: strong ? color.fg : color.a, 'stroke-width': strong ? 2 : 1.2, opacity: 1 - ring / 19 }, canvas);
      if (random() > 0.35) {
        const angle = random() * Math.PI * 2;
        nodes.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]);
      }
    }
    nodes.forEach(([x, y], index) => {
      if (index) {
        const [fromX, fromY] = nodes[index - 1];
        svg('path', { d: `M${fromX} ${fromY}L${x} ${y}`, stroke: color.fg, opacity: 0.28 }, canvas);
      }
      svg('circle', { cx: x, cy: y, r: 4 + random() * 7, fill: index % 3 === 0 ? color.hot : color.fg }, canvas);
    });
    svg('circle', { cx, cy, r: 30, fill: color.hot }, canvas);
  }

  function strata(canvas, random, color) {
    const phase = random() * 6;
    const frequency = 0.004 + random() * 0.006;
    const marked = 6 + Math.floor(phase);
    for (let line = 0; line < 22; line++) {
      const points = [];
      for (let x = -20; x <= 820; x += 20) {
        const swell = (18 + line * 3.4) * Math.sin(x / 260 + phase);
        const y = 40 + line * 21 + Math.sin(x * frequency + phase + line * 0.17) * swell;
        points.push(`${x} ${y.toFixed(1)}`);
      }
      const hot = line === marked;
      let stroke = line % 3 ? color.a : color.fg;
      if (hot) stroke = color.hot;
      svg('path', { d: `M${points.join('L')}`, fill: 'none', stroke, 'stroke-width': hot ? 6 : 1.6, opacity: hot ? 1 : 0.35 + line / 40 }, canvas);
    }
  }

  const STYLES = [tiles, blocks, halftone, orbits, strata];

  const ROTATION = Object.values(PALETTES);

  // position keeps neighbouring covers in different styles; it also picks
  // the colours of a story whose section is unknown.
  return (seed, section, position) => {
    const color = PALETTES[section] || ROTATION[position % ROTATION.length];
    const canvas = svg('svg', { viewBox: '0 0 800 450', preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': 'true', focusable: 'false' });
    svg('rect', { width: 800, height: 450, fill: color.bg }, canvas);
    STYLES[position % STYLES.length](canvas, generator(seed), color);
    return canvas;
  };
})();
