/**
 * Give each Mac installer native parts built for its own processor.
 *
 * Both dmgs are packed on one Apple-chip runner, and npm and cmake only ever
 * produced that runner's architecture. So the Intel dmg opened, and then could
 * not stream, record, use NDI or transcribe: ffmpeg, koffi and whisper inside
 * it were all arm64. Nothing failed at build time.
 *
 * electron-builder's afterPack hook: runs once per architecture, before the
 * app is signed and put in the dmg. CI stages the Intel copies in native-x64/.
 */
const fs = require('fs')
const path = require('path')

const STAGED = path.join(__dirname, '..', '..', '..', 'native-x64')
const CPU = { 0x01000007: 'x64', 0x0100000c: 'arm64' }

/** The processor a Mach-O file is for, or null if it is not one (or is universal). */
function machArch(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const head = Buffer.alloc(8)
    if (fs.readSync(fd, head, 0, 8, 0) < 8 || head.readUInt32LE(0) !== 0xfeedfacf) return null
    return CPU[head.readUInt32LE(4)] ?? 'unknown'
  } finally {
    fs.closeSync(fd)
  }
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    else if (entry.isFile()) yield full
  }
}

exports.machArch = machArch

exports.default = async function macNativeParts(context) {
  if (context.electronPlatformName !== 'darwin') return
  const arch = { 1: 'x64', 3: 'arm64' }[context.arch]
  if (!arch) return

  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  const resources = path.join(app, 'Contents', 'Resources')
  const modules = path.join(resources, 'app.asar.unpacked', 'node_modules')
  const parts = {
    ffmpeg: path.join(modules, 'ffmpeg-static', 'ffmpeg'),
    'whisper-cli': path.join(resources, 'whisper', 'whisper-cli'),
    'whisper-server': path.join(resources, 'whisper', 'whisper-server'),
  }

  for (const [name, target] of Object.entries(parts)) {
    if (!fs.existsSync(target)) throw new Error(`The ${arch} Mac app has no ${name} at ${target}`)
    if (machArch(target) === arch) continue
    const staged = path.join(STAGED, name)
    if (arch !== 'x64' || !fs.existsSync(staged)) {
      throw new Error(`${name} is for ${machArch(target)}, and there is no ${arch} copy at ${staged}`)
    }
    // Remove first: on CI electron-builder hard-links files, so writing into
    // this one would also rewrite it inside the Apple-chip app.
    fs.rmSync(target)
    fs.copyFileSync(staged, target)
    fs.chmodSync(target, 0o755)
  }

  // koffi picks its library by folder name, so both architectures may be
  // present; what matters is that the right one is.
  const koffi = path.join(modules, '@koromix', `koffi-darwin-${arch}`)
  if (!fs.existsSync(koffi)) throw new Error(`NDI would not work: ${koffi} is missing`)

  assertArch(app, arch)
  console.log(`  • every native part is ${arch}`)
}

/** Throw unless every native part in the app is for `arch`. */
function assertArch(app, arch) {
  const wrong = []
  for (const file of walk(app)) {
    const found = machArch(file)
    if (!found || found === arch) continue
    if (file.includes('koffi-darwin-') && !file.includes(`koffi-darwin-${arch}`)) continue
    wrong.push(`${path.relative(app, file)} (${found})`)
  }
  if (wrong.length) throw new Error(`Wrong processor in the ${arch} Mac app:\n  ${wrong.join('\n  ')}`)
}

// Run directly, after packing: check both finished apps again, since packing
// the second must not have altered the first.
if (require.main === module) {
  const release = path.join(__dirname, '..', 'release')
  for (const [dir, arch] of [['mac-arm64', 'arm64'], ['mac', 'x64']]) {
    assertArch(path.join(release, dir, 'GloryCast.app'), arch)
    console.log(`${dir}: every native part is ${arch}`)
  }
}
