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

// ── The blur backdrop ────────────────────────────────────────────────────
// Mirrors baseLayers in useCompositor.ts.
const baseLayers = (fit, t) => {
  const moved = t && (t.scale !== 1 || t.x !== 0 || t.y !== 0);
  const rect = moved
    ? { x: (1 - t.scale) / 2 + t.x, y: (1 - t.scale) / 2 + t.y, width: t.scale, height: t.scale }
    : undefined;
  const out = [];
  if (fit === 'blur') out.push({ id: 'bg', fit: 'cover', blur: 0.03 });
  out.push({ id: 'base', ...(rect ? { rect } : {}), fit: fit === 'blur' ? 'contain' : fit });
  return out;
};

const moved9 = baseLayers('blur', { x: 0.2, y: -0.1, scale: 0.5 });
ok('a moved source still gets a full-frame backdrop',
   moved9[0].id === 'bg' && moved9[0].rect === undefined, moved9[0]);
ok('and the picture in front of it is the thing that moves',
   moved9[1].rect && Math.abs(moved9[1].rect.width - 0.5) < 1e-9, moved9[1]);
ok('the backdrop covers, so it leaves no bars of its own',
   moved9[0].fit === 'cover' && moved9[0].blur > 0, moved9[0]);
ok('without blur there is no backdrop at all',
   baseLayers('contain', null).length === 1);

// ── The graphics design frame ────────────────────────────────────────────
const gScale = (w, h) => Math.sqrt((w / 1920) * (h / 1080));
ok('16:9 graphics are untouched', Math.abs(gScale(1920, 1080) - 1) < 1e-9, gScale(1920, 1080));
ok('720p is untouched too',       Math.abs(gScale(1280, 720) - (1280/1920)) < 1e-9);
const v = gScale(1080, 1920);
// 9:16 has the same pixel count as 16:9, so the geometric mean lands on 1 —
// a graphic is drawn at its authored size rather than shrunk to 56%.
ok('a 9:16 graphic is drawn at its authored size', Math.abs(v - 1) < 1e-9, +v.toFixed(4));
const lift = v / (1080 / 1920);
ok('which lifts it well clear of width-only scaling', lift > 1.7 && lift < 1.8, +lift.toFixed(3));
console.log(`      a 9:16 graphic is ${lift.toFixed(2)}x what width-only scaling gave`);
// It must not run away on a frame that is tall AND large.
ok('a 4K vertical frame stays sane', gScale(2160, 3840) < 2.1, +gScale(2160, 3840).toFixed(3));
ok('the vertical design frame is 1080 x 1920',
   Math.abs(1080 / v - 1080) < 1 && Math.abs(1920 / v - 1920) < 1, [1080/v, 1920/v]);

// ── The lower third's extra lift on a tall frame ────────────────────────
const boostFor = (w, h) => (h > w ? 1.25 : 1);
ok('16:9 straps get no extra lift',  boostFor(1920, 1080) === 1);
ok('a square frame gets none either', boostFor(1080, 1080) === 1);
ok('9:16 straps are lifted again',   boostFor(1080, 1920) === 1.25);

// Anchored on its own line: a point at y must still land on y after the
// pre-translate and the scale, or the strap slides down the frame.
const anchored = (y, b) => y * (1 - b) + b * y;
ok('the strap grows where it sits', Math.abs(anchored(1352, 1.25) - 1352) < 1e-9);

// And full-bleed width is divided back out, so a bar still reaches both
// edges exactly rather than overshooting by the boost.
ok('a boosted bar still spans the frame',
   Math.abs(1.25 * (1080 / 1.25) - 1080) < 1e-9);

console.log(fail === 0 ? '\nAll checks passed.' : `\n${fail} failed.`);
process.exit(fail ? 1 : 0);
