// Floating barber tools on a canvas. They drift, scatter from the pointer and spin away when tapped.
import { reduced } from './ui.js';

const TAU = Math.PI * 2;

const draw = {
  scissors(g) {
    g.beginPath(); g.arc(-8, 13, 6, 0, TAU); g.moveTo(14, 13); g.arc(8, 13, 6, 0, TAU); g.stroke();
    g.beginPath(); g.moveTo(-4, 8); g.quadraticCurveTo(2, -6, 7, -24); g.lineTo(3, -22); g.quadraticCurveTo(-1, -6, -6, 7);
    g.moveTo(4, 8); g.quadraticCurveTo(-2, -6, -7, -24); g.lineTo(-3, -22); g.quadraticCurveTo(1, -6, 6, 7); g.stroke();
    g.beginPath(); g.arc(0, 0, 1.6, 0, TAU); g.fill();
  },
  comb(g) {
    g.beginPath(); g.roundRect(-22, -9, 44, 7, 3); g.stroke();
    g.beginPath(); for (let x = -19; x <= 19; x += 3.8) { g.moveTo(x, -2); g.lineTo(x, x > 0 ? 9 : 12); } g.stroke();
  },
  razor(g) {
    g.beginPath(); g.roundRect(-3.5, 0, 7, 26, 3.5); g.stroke();
    g.beginPath(); g.moveTo(-3.5, 1); g.lineTo(-5, -22); g.quadraticCurveTo(4, -25, 7, -18); g.lineTo(3.5, 1); g.closePath(); g.stroke();
    g.beginPath(); g.arc(0, 2, 1.5, 0, TAU); g.fill();
  },
  brush(g) {
    g.beginPath(); g.moveTo(-6, 4); g.lineTo(-4, 22); g.lineTo(4, 22); g.lineTo(6, 4); g.closePath(); g.stroke();
    g.beginPath(); g.moveTo(-6, 4); g.bezierCurveTo(-14, -10, -6, -24, 0, -22); g.bezierCurveTo(6, -24, 14, -10, 6, 4); g.closePath(); g.stroke();
  },
  stache(g) {
    g.beginPath(); g.moveTo(0, -2);
    g.bezierCurveTo(-6, -8, -14, -6, -18, 0); g.bezierCurveTo(-21, 4, -24, 3, -25, -1); g.bezierCurveTo(-24, 8, -14, 10, -6, 4); g.lineTo(0, 2);
    g.lineTo(6, 4); g.bezierCurveTo(14, 10, 24, 8, 25, -1); g.bezierCurveTo(24, 3, 21, 4, 18, 0); g.bezierCurveTo(14, -6, 6, -8, 0, -2); g.fill();
  },
  pole(g) {
    g.save(); g.beginPath(); g.roundRect(-6, -20, 12, 40, 6); g.clip();
    for (let y = -40; y < 40; y += 10) { g.beginPath(); g.moveTo(-8, y); g.lineTo(8, y - 8); g.lineTo(8, y - 3); g.lineTo(-8, y + 5); g.fill(); }
    g.restore(); g.beginPath(); g.roundRect(-6, -20, 12, 40, 6); g.stroke();
  },
};
const KINDS = Object.keys(draw);

export function floatField(canvas, { count = 26, colors = ['#f4ead8', '#4fc3cf', '#e2382f'], alpha = 0.55, size = [0.8, 1.7] } = {}) {
  const g = canvas.getContext('2d');
  let W = 0, H = 0, dpr = 1, items = [], running = true;
  const ptr = { x: -9999, y: -9999, px: 0, py: 0, active: false };

  function resize() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(2, devicePixelRatio || 1); W = r.width; H = r.height;
    canvas.width = W * dpr; canvas.height = H * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!items.length) items = Array.from({ length: count }, (_, i) => make(i));
  }
  function make(i) {
    const depth = 0.4 + Math.random() * 0.9;
    return {
      kind: KINDS[i % KINDS.length], x: Math.random() * W, y: Math.random() * H, hx: 0, hy: 0,
      vx: (Math.random() - 0.5) * 0.3, vy: (Math.random() - 0.5) * 0.3, a: Math.random() * TAU, va: (Math.random() - 0.5) * 0.006,
      s: (size[0] + Math.random() * (size[1] - size[0])) * depth, depth, c: colors[i % colors.length], t: Math.random() * 1000,
    };
  }

  const toLocal = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const host = canvas.parentElement;
  host.addEventListener('pointermove', (e) => { const p = toLocal(e); ptr.x = p.x; ptr.y = p.y; ptr.active = true; }, { passive: true });
  host.addEventListener('pointerleave', () => { ptr.active = false; ptr.x = ptr.y = -9999; });
  host.addEventListener('pointerdown', (e) => {
    if (e.target.closest('a, button, input')) return;
    const p = toLocal(e);
    for (const it of items) {
      const dx = it.x - p.x, dy = it.y - p.y, d = Math.hypot(dx, dy) || 1;
      if (d < 320) { const f = (320 - d) / 320 * 14; it.vx += dx / d * f; it.vy += dy / d * f; it.va += (Math.random() - 0.5) * 0.35 * f / 14; }
    }
  });

  function frame() {
    if (!running) return;
    g.clearRect(0, 0, W, H);
    // Smoothed pointer offset for the parallax drift.
    ptr.px += ((ptr.active ? ptr.x / W - 0.5 : 0) - ptr.px) * 0.05;
    ptr.py += ((ptr.active ? ptr.y / H - 0.5 : 0) - ptr.py) * 0.05;
    for (const it of items) {
      it.t += 0.01;
      it.vx += Math.cos(it.t * 0.7 + it.depth * 5) * 0.004;
      it.vy += Math.sin(it.t * 0.9 + it.depth * 3) * 0.004;
      const dx = it.x - ptr.x, dy = it.y - ptr.y, d = Math.hypot(dx, dy);
      if (d < 150 && d > 0) { const f = (150 - d) / 150 * 0.9; it.vx += dx / d * f; it.vy += dy / d * f; it.va += (dx > 0 ? 1 : -1) * 0.0015; }
      it.vx *= 0.955; it.vy *= 0.955; it.va *= 0.985;
      it.vx += (Math.random() - 0.5) * 0.02; it.vy += (Math.random() - 0.5) * 0.02;
      it.a += it.va + 0.002 * (it.depth - 0.8);
      it.x += it.vx + 0.12 * it.depth; it.y += it.vy;
      const m = 40;
      if (it.x > W + m) it.x = -m; if (it.x < -m) it.x = W + m;
      if (it.y > H + m) it.y = -m; if (it.y < -m) it.y = H + m;
      const px = it.x - ptr.px * 60 * it.depth, py = it.y - ptr.py * 40 * it.depth;
      g.save();
      g.translate(px, py); g.rotate(it.a); g.scale(it.s, it.s);
      g.globalAlpha = alpha * (0.45 + it.depth * 0.5);
      g.strokeStyle = g.fillStyle = it.c; g.lineWidth = 1.8; g.lineCap = g.lineJoin = 'round';
      draw[it.kind](g);
      g.restore();
    }
    requestAnimationFrame(frame);
  }

  resize();
  new ResizeObserver(resize).observe(canvas);
  if (reduced) { frame(); running = false; return; }
  // Pause when off screen to save battery.
  new IntersectionObserver(([x]) => { const was = running; running = x.isIntersecting; if (running && !was) frame(); }).observe(canvas);
  frame();
}
