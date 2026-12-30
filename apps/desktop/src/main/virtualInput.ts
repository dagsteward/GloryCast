/**
 * Is there anything on this machine that can hand our NDI output to Zoom?
 *
 * GloryCast publishes programme as NDI. That is the whole job on the sending
 * side, and it works - but a conferencing app does not look for NDI sources,
 * it looks for cameras. Something has to stand between the two and present
 * the stream as an ordinary webcam. On both platforms that something is
 * NDI's free Virtual Input.
 *
 * Without this check the operator turns sending on, sees "Sending", goes to
 * Zoom, finds no GloryCast in the camera list, and reasonably concludes the
 * feature is broken. It is not broken; a piece is missing. So the app looks
 * for that piece and says which it is.
 *
 * What is looked for is the thing Zoom will actually list - the registered
 * camera - rather than a folder on disk, because an installed-but-broken
 * copy should read as missing, not as present.
 */
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { ipcMain } from 'electron'

export type VirtualInputStage =
  /** Nothing on this machine can offer an NDI source as a camera. */
  | 'missing'
  /** The tool is here, but no camera is registered - no source picked yet. */
  | 'idle'
  /** A conferencing app would see an NDI camera right now. */
  | 'ready'

export interface VirtualInputState {
  stage: VirtualInputStage
  /** True only at 'ready'. Kept for callers that just want a yes or no. */
  installed: boolean
  /** What it is called in the camera list, when we can tell. */
  cameraName: string | null
  /** Where to get it, for this platform. */
  download: string
  /** One line for the operator. */
  hint: string
}

const DOWNLOAD = 'https://ndi.video/tools/'

/**
 * Where the tool itself lives, as opposed to the camera it registers.
 *
 * These are checked separately because "not installed" and "installed but
 * no source picked" need different instructions, and look identical if you
 * only ask whether a camera exists. NDI 6 renamed Virtual Input to Webcam,
 * so both names are looked for: a machine that still has NDI 5 should not be
 * told to go and install something it already has.
 */
const WIN_TOOL_PATHS = [
  'C:/Program Files/NDI/NDI 6 Tools/Webcam/Webcam.exe',
  'C:/Program Files/NDI/NDI 5 Tools/Virtual Input/Application.Network.VirtualInput.exe',
  'C:/Program Files/NewTek/NDI 5 Tools/Virtual Input/Application.Network.VirtualInput.exe',
]

/** macOS: the DAL plug-in is what a camera list reads. */
const MAC_PATHS = [
  '/Library/CoreMediaIO/Plug-Ins/DAL/NDIVirtualInput.plugin',
  '/Applications/NDI Virtual Input.app',
  '/Applications/NDI Tools/NDI Virtual Input.app',
]

function windowsCameras(): Promise<string[]> {
  // The DirectShow capture-filter category. Anything registered here is what
  // Zoom, OBS and Chromium-based apps enumerate.
  const key = 'HKLM\\SOFTWARE\\Classes\\CLSID\\{860BB310-5D01-11d0-BD3B-00A0C911CE86}\\Instance'
  return new Promise(resolve => {
    execFile('reg', ['query', key, '/s', '/v', 'FriendlyName'], { windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) return resolve([])
        resolve([...stdout.matchAll(/FriendlyName\s+REG_SZ\s+(.+)/g)].map(m => m[1]!.trim()))
      })
  })
}

export async function detectVirtualInput(): Promise<VirtualInputState> {
  if (process.platform === 'darwin') {
    // On macOS the plug-in being present is as far as a file check can get:
    // whether a source is selected lives inside the tool. So this reports
    // 'idle' rather than 'ready' and words the hint as the next step.
    const found = MAC_PATHS.find(p => existsSync(p)) ?? null
    return {
      stage: found ? 'idle' : 'missing',
      installed: false,
      cameraName: found ? 'NDI Video' : null,
      download: DOWNLOAD,
      hint: found
        ? 'Open NDI Virtual Input, pick the GloryCast source, then choose NDI Video as the camera in Zoom, Teams or Meet.'
        : 'Install NDI Tools, then open NDI Virtual Input and point it at GloryCast. It will then appear as a camera called NDI Video.',
    }
  }

  if (process.platform === 'win32') {
    const cams = await windowsCameras()
    // Vizrt have shipped this under more than one name across versions, so
    // the match is on the vendor rather than one exact string.
    const ndi = cams.find(n => /\bNDI\b/i.test(n)) ?? null
    if (ndi) {
      return {
        stage: 'ready', installed: true, cameraName: ndi, download: DOWNLOAD,
        hint: `Ready. In Zoom, Teams or Meet, choose "${ndi}" as the camera.`,
      }
    }
    // The camera appears only once a source has been chosen in the tool, so
    // an installed copy with nothing selected looks exactly like no copy at
    // all - and telling someone to install what they already have is the
    // fastest way to lose them.
    if (WIN_TOOL_PATHS.some(p => existsSync(p))) {
      return {
        stage: 'idle', installed: false, cameraName: null, download: DOWNLOAD,
        hint: 'NDI Webcam is installed but no source is selected, so no camera exists yet. Open it from the system tray and pick the GloryCast source — the camera appears in Zoom the moment you do.',
      }
    }
    return {
      stage: 'missing', installed: false, cameraName: null, download: DOWNLOAD,
      hint: 'Install NDI Tools, then open NDI Webcam and point it at GloryCast. It will then appear as a camera in Zoom, Teams and Meet.',
    }
  }

  return {
    stage: 'missing', installed: false, cameraName: null, download: DOWNLOAD,
    hint: 'NDI Virtual Input is available for Windows and macOS. On Linux, take the NDI source directly in an app that understands NDI.',
  }
}

export function registerVirtualInput(): void {
  ipcMain.handle('virtual-input:detect', () => detectVirtualInput())
}
