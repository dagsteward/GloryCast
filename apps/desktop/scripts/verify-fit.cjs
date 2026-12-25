const { fitTextureRect } = require('D:/PROJECTS/GloryCast/packages/media-engine/dist/Compositor.js');

const NO_REFRAME = { x: 0, y: 0, zoom: 1 };
let fail = 0;
const ok = (name, cond, got) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `  -> ${JSON.stringify(got)}`}`);
  if (!cond) fail++;
};

// The case the user raised: a 9:16 phone clip (540x960) on a 16:9 frame.
const W = 1920, H = 1080, sw = 540, sh = 960;
const area = r => Math.abs(r.width * r.height);

const cover   = fitTextureRect('cover',   sw, sh, W, H, NO_REFRAME);
const contain = fitTextureRect('contain', sw, sh, W, H, NO_REFRAME);
const stretch = fitTextureRect('stretch', sw, sh, W, H, NO_REFRAME);

// 'cover' samples a slice of the source: how much of the tall clip survives.
ok('cover keeps only a slice of a tall clip on a wide frame',
   area(cover) < 0.35, { kept: +area(cover).toFixed(4) });
console.log(`      cover keeps ${(area(cover) * 100).toFixed(1)}% of the clip`);

// 'contain' samples PAST the texture edges — the overspill is the bars, and
// the whole source lies inside what is sampled, so nothing is cropped.
const whole = r => r.x <= 1e-9 && r.y <= 1e-9 &&
                   r.x + r.width >= 1 - 1e-9 && r.y + r.height >= 1 - 1e-9;
ok('contain crops nothing off the clip', whole(contain), contain);
console.log(`      contain fills ${(100 / area(contain)).toFixed(1)}% of the frame; the rest is bars`);

// 'stretch' keeps everything too, by distorting instead of adding bars.
ok('stretch crops nothing either', whole(stretch), stretch);
ok('stretch leaves no bars', Math.abs(area(stretch) - 1) < 1e-6, stretch);

// 'cover' is the opposite: it samples strictly inside the texture, which is
// exactly what "lost detail" means.
ok('cover does crop the clip', !whole(cover), cover);

// And the mirror case, which is the vertical feed.
const wideOnTall = fitTextureRect('cover', 1920, 1080, 1080, 1920, NO_REFRAME);
console.log(`      a 16:9 camera on a 9:16 feed keeps ${(area(wideOnTall) * 100).toFixed(1)}% of it`);
ok('cover on the vertical feed keeps under a third of a wide camera',
   area(wideOnTall) < 0.34, { kept: +area(wideOnTall).toFixed(4) });

// ── The transform maths the UI drives ────────────────────────────────────
const rectFor = t => (t.scale !== 1 || t.x !== 0 || t.y !== 0)
  ? { x: (1 - t.scale) / 2 + t.x, y: (1 - t.scale) / 2 + t.y, width: t.scale, height: t.scale }
  : undefined;

ok('no transform leaves the layer alone', rectFor({ x: 0, y: 0, scale: 1 }) === undefined);

const half = rectFor({ x: 0, y: 0, scale: 0.5 });
ok('scaling to half stays centred',
   half.x === 0.25 && half.y === 0.25 && half.width === 0.5, half);

const moved = rectFor({ x: 0.25, y: -0.1, scale: 0.5 });
ok('an offset moves it from that centred position',
   Math.abs(moved.x - 0.5) < 1e-9 && Math.abs(moved.y - 0.15) < 1e-9, moved);

// Scaling about the centre is the point: the centre must not drift.
const c1 = rectFor({ x: 0, y: 0, scale: 0.8 });
const c2 = rectFor({ x: 0, y: 0, scale: 0.3 });
ok('the centre holds as it is resized',
   Math.abs((c1.x + c1.width / 2) - 0.5) < 1e-9 &&
   Math.abs((c2.x + c2.width / 2) - 0.5) < 1e-9, [c1, c2]);

// ── The store's clamps ───────────────────────────────────────────────────
const clampT = (cur, t) => ({
  scale: Math.max(0.1, Math.min(4, t.scale ?? cur.scale)),
  x: Math.max(-2, Math.min(2, t.x ?? cur.x)),
  y: Math.max(-2, Math.min(2, t.y ?? cur.y)),
});
const C = { x: 0, y: 0, scale: 1 };
ok('a source cannot be shrunk to an ungrabbable speck', clampT(C, { scale: 0.001 }).scale === 0.1);
ok('nor blown up past four frames',                     clampT(C, { scale: 99 }).scale === 4);
ok('but it may be pushed part-way out of frame',        clampT(C, { x: 1.5 }).x === 1.5);
ok('and not sent somewhere unreachable',                clampT(C, { x: 50 }).x === 2);

console.log(fail === 0 ? '\nAll checks passed.' : `\n${fail} failed.`);
process.exit(fail ? 1 : 0);
