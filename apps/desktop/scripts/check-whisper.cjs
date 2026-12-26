/**
 * Refuse to package an app whose signature feature cannot work.
 *
 * Voice-triggered scripture detection needs a whisper binary in resources.
 * Five releases shipped without one: the folder was created empty, the app
 * found no binary, and simply never transcribed — no crash, no message.
 *
 * This runs from electron-builder's beforePack hook rather than from the
 * dist script, so it covers every way the app gets packaged: npm run dist,
 * a bare electron-builder, --dir, and CI. A check that only guards one
 * entry point is how this got out in the first place.
 */
const { existsSync, readdirSync } = require('fs')
const { join } = require('path')

const ROOT = join(__dirname, '..', '..', '..', 'whisper')

exports.default = async function checkWhisper(context) {
  const windows = context.electronPlatformName === 'win32'
  const binary = join(ROOT, windows ? 'whisper-cli.exe' : 'whisper-cli')

  if (existsSync(binary)) {
    const count = readdirSync(ROOT).length
    console.log(`  • whisper binary present  ${binary} (${count} files)`)
    return
  }

  const how = windows
    ? 'Download whisper-bin-x64.zip from a b#### build tag of\n' +
      '  https://github.com/ggml-org/whisper.cpp/releases and extract\n' +
      "  everything in Release/ flat into the repo's whisper/ folder.\n" +
      '  The v1.9.x release tags carry no binaries at all.'
    : 'Build it from source — upstream publishes no macOS CLI, only an\n' +
      '  xcframework:\n' +
      '    git clone --depth 1 --branch b5907 https://github.com/ggml-org/whisper.cpp\n' +
      '    cmake -S whisper.cpp -B whisper.cpp/build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF\n' +
      '    cmake --build whisper.cpp/build --target whisper-cli whisper-server\n' +
      '  then copy whisper-cli and whisper-server into the whisper/ folder.'

  throw new Error(
    `\n\nRefusing to package: ${binary} is missing.\n\n` +
      'The installer would build fine and ship with voice-triggered scripture\n' +
      'detection silently dead — the app finds no binary and never transcribes.\n\n' +
      `${how}\n\n` +
      'The folder is gitignored, so a fresh clone never has it.\n',
  )
}
