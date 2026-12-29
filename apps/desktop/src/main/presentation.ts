/**
 * Turning a PowerPoint file into something a renderer can draw.
 *
 * Nothing in a browser engine can lay out a .pptx: the format needs a copy of
 * Office or LibreOffice to render faithfully, and a half-finished parser
 * would put a presenter's deck on air with the wrong fonts and the wrong
 * positions, which is worse than refusing.
 *
 * So the file is converted to PDF using whatever is already on the machine.
 * LibreOffice is tried first - it is free, cross-platform, and scriptable -
 * then PowerPoint on Windows. Where neither exists the caller is told
 * exactly that, so the operator can export to PDF themselves rather than
 * being handed an empty source and left guessing.
 */
import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { join, basename, extname } from 'node:path'
import { tmpdir } from 'node:os'
import { ipcMain } from 'electron'

const SOFFICE = [
  'C:/Program Files/LibreOffice/program/soffice.exe',
  'C:/Program Files (x86)/LibreOffice/program/soffice.exe',
  '/Applications/LibreOffice.app/Contents/MacOS/soffice',
  '/usr/bin/soffice',
  '/usr/bin/libreoffice',
]

const POWERPOINT = [
  'C:/Program Files/Microsoft Office/root/Office16/POWERPNT.EXE',
  'C:/Program Files (x86)/Microsoft Office/root/Office16/POWERPNT.EXE',
]

function firstThatExists(paths: string[]): string | null {
  for (const p of paths) if (existsSync(p)) return p
  return null
}

function run(cmd: string, args: string[], ms = 120_000): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { windowsHide: true })
    const timer = setTimeout(() => { child.kill(); resolve(false) }, ms)
    child.on('error', () => { clearTimeout(timer); resolve(false) })
    child.on('exit', code => { clearTimeout(timer); resolve(code === 0) })
  })
}

export interface ConvertResult {
  ok: boolean
  /** Absolute path of the produced PDF, when ok. */
  pdf?: string
  /** What to tell the operator, when not. */
  error?: string
}

/** Convert a presentation to PDF. A .pdf is passed straight through. */
export async function convertToPdf(input: string): Promise<ConvertResult> {
  if (!existsSync(input)) return { ok: false, error: 'That file is no longer there.' }
  if (extname(input).toLowerCase() === '.pdf') return { ok: true, pdf: input }

  const out = await fs.mkdtemp(join(tmpdir(), 'glorycast-deck-'))
  const expected = join(out, basename(input).replace(/\.[^.]+$/, '') + '.pdf')

  const soffice = firstThatExists(SOFFICE)
  if (soffice) {
    const ok = await run(soffice, ['--headless', '--norestore', '--convert-to', 'pdf', '--outdir', out, input])
    if (ok && existsSync(expected)) return { ok: true, pdf: expected }
  }

  // PowerPoint, driven through a one-shot PowerShell script. Only on Windows,
  // and only when PowerPoint is actually installed - COM against a missing
  // application throws rather than failing quietly.
  if (process.platform === 'win32' && firstThatExists(POWERPOINT)) {
    const ps = [
      '$ErrorActionPreference="Stop"',
      '$a=New-Object -ComObject PowerPoint.Application',
      `$d=$a.Presentations.Open("${input.replace(/\\/g, '/')}",$true,$false,$false)`,
      `$d.SaveAs("${expected.replace(/\\/g, '/')}",32)`,
      '$d.Close()', '$a.Quit()',
    ].join('; ')
    const ok = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], 180_000)
    if (ok && existsSync(expected)) return { ok: true, pdf: expected }
  }

  return {
    ok: false,
    error: soffice || firstThatExists(POWERPOINT)
      ? 'The converter on this machine could not open that file. Export it as PDF and add that instead.'
      : 'PowerPoint files need LibreOffice or PowerPoint installed to convert. Export your deck as PDF and add that instead — it will look identical and loads faster.',
  }
}

export function registerPresentation(): void {
  ipcMain.handle('presentation:convert', (_e, path: string) => convertToPdf(path))
  ipcMain.handle('presentation:read', async (_e, path: string) => {
    const buf = await fs.readFile(path)
    // Copied into a plain ArrayBuffer: a Node Buffer does not survive the
    // bridge as something pdf.js will accept.
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  })
}
