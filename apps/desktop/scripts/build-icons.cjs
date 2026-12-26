/**
 * Rasterise resources/icon.svg into the files electron-builder ships.
 *
 * The drawing lives outside build/ because build/ is generated and ignored;
 * everything this writes there is reproducible from the one SVG.
 *
 * The SVG is the source of truth; everything here is generated, so the icon
 * is edited in one place rather than in five exported bitmaps that drift.
 *
 *   node scripts/build-icons.cjs
 *
 * Produces:
 *   build/icon.png   1024x1024, used for macOS (.icns is derived by
 *                    electron-builder) and for Linux AppImage.
 *   build/icon.ico   16/24/32/48/64/128/256, used for Windows and the NSIS
 *                    installer. Windows picks a size per context, so every
 *                    one of them has to be legible on its own.
 */
const sharp = require('sharp')
const toIco = require('png-to-ico').default
const { writeFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')

const BUILD = join(__dirname, '..', 'build')
const PUBLIC = join(__dirname, '..', 'public')
const SRC = join(__dirname, '..', 'resources', 'icon.svg')
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

async function main() {
  // A high density first, then a downscale: rasterising straight to 16px
  // loses the gap between the two screens to rounding.
  const render = (size) =>
    sharp(SRC, { density: 384 }).resize(size, size).png({ compressionLevel: 9 }).toBuffer()

  // build/ is generated and gitignored, so on a clean checkout — a CI
  // runner, or anyone's first clone — it does not exist yet. PUBLIC below
  // was already created this way; BUILD was not, and only worked because
  // a developer's working copy happens to have one lying about.
  mkdirSync(BUILD, { recursive: true })
  writeFileSync(join(BUILD, 'icon.png'), await render(1024))

  // The running window's own icon. Vite copies public/ into the renderer
  // output, so one file covers both development and a packaged build.
  mkdirSync(PUBLIC, { recursive: true })
  writeFileSync(join(PUBLIC, 'icon.png'), await render(512))
  writeFileSync(join(BUILD, 'icon.ico'), await toIco(await Promise.all(ICO_SIZES.map(render))))

  console.log('icon.png  1024x1024')
  console.log('icon.ico ', ICO_SIZES.join(', '))
  console.log('public/icon.png  512x512')
}

main().catch((e) => { console.error(e); process.exit(1) })
