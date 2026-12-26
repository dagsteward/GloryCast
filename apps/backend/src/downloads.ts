/**
 * Download links for the installers.
 *
 * The marketing site offers "Download for Windows" and "Download for
 * macOS". Rather than hard-coding a URL that goes stale at every release,
 * these resolve the newest GitHub release and redirect to the right asset,
 * so publishing a release is the only step needed to ship a new build.
 */

interface Asset { id: number; name: string; browser_download_url: string; size: number; updated_at?: string }

const REPO = process.env.RELEASES_REPO ?? 'dagsteward/GloryCast'
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`

/**
 * The unauthenticated GitHub API allows 60 requests an hour per address,
 * which a download button on a busy day would exhaust. One lookup every
 * ten minutes is plenty: releases do not appear more often than that.
 */
const TTL_MS = 10 * 60 * 1000
let cached: { at: number; assets: Asset[] } | null = null

async function assets(): Promise<Asset[]> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.assets

  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: {
      accept: 'application/vnd.github+json',
      // GitHub asks automated clients to identify themselves. A generic
      // product name, nothing about who is running it.
      'user-agent': 'GloryCast-Site',
      ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`)

  const json = await res.json() as { assets?: Asset[] }
  const list = json.assets ?? []
  cached = { at: Date.now(), assets: list }
  return list
}

export type Build = 'windows' | 'macos-arm64' | 'macos-x64'

/**
 * Newest first.
 *
 * A release can carry more than one installer for the same platform — a
 * hand-uploaded build alongside the one CI produced, say. Taking whichever
 * the API happened to list first means two customers clicking the same
 * button can get different files, and nothing about that failure is
 * visible from the outside. Ordering by upload time makes a leftover lose
 * to the build that replaced it.
 */
function newestFirst(list: Asset[]): Asset[] {
  return [...list].sort((a, b) =>
    Date.parse(b.updated_at ?? '') - Date.parse(a.updated_at ?? '') || a.name.localeCompare(b.name))
}

function pick(list: Asset[], build: Build): Asset | undefined {
  const sorted = newestFirst(list)
  const dmgs = sorted.filter(a => a.name.toLowerCase().endsWith('.dmg'))
  switch (build) {
    case 'windows':
      return sorted.find(a => a.name.toLowerCase().endsWith('.exe'))
    case 'macos-arm64':
      // Only one dmg means a single-architecture release: serve it rather
      // than telling someone their Mac is unsupported.
      return dmgs.find(a => /arm64/i.test(a.name)) ?? (dmgs.length === 1 ? dmgs[0] : undefined)
    case 'macos-x64':
      return dmgs.find(a => !/arm64/i.test(a.name)) ?? (dmgs.length === 1 ? dmgs[0] : undefined)
  }
}

export interface Resolved {
  url: string
  filename: string
  sizeMb: number
  /**
   * The API URL for the asset's bytes. On a private repository
   * browser_download_url is not reachable without a session, so the only
   * way to serve a customer is to fetch this with the server's token and
   * pass the bytes on.
   */
  apiUrl: string
}

/**
 * Whether release assets need the server's credentials.
 *
 * A public repository is served by redirect, which is free and fast and
 * costs this server no bandwidth at all. A private one cannot be: the
 * customer has no access, so the bytes have to come through here.
 */
export function releasesArePrivate(): boolean {
  return process.env.RELEASES_PRIVATE === 'true'
}

export function releaseToken(): string | undefined {
  return process.env.GITHUB_TOKEN || undefined
}

/**
 * Resolves to null when there is no build yet, rather than throwing: a
 * missing release is an ordinary state before the first one is published,
 * and the caller shows a page about it.
 */
export async function resolveDownload(build: Build): Promise<Resolved | null> {
  try {
    const asset = pick(await assets(), build)
    if (!asset) return null
    return {
      url: asset.browser_download_url,
      apiUrl: `https://api.github.com/repos/${REPO}/releases/assets/${asset.id}`,
      filename: asset.name,
      sizeMb: Math.round(asset.size / 1048576),
    }
  } catch {
    return null
  }
}

/**
 * Shown when there is no build to hand. A dead-end page helps nobody, so it
 * points at the releases page, which is correct whatever the reason.
 */
/**
 * Resolve one asset of the newest release by its exact filename.
 *
 * This is what the desktop updater reads: electron-updater's generic provider
 * asks for latest.yml (or latest-mac.yml), then for the installer that file
 * names, both relative to the same base.
 *
 * The name comes off the wire and is matched against the release's own asset
 * list rather than sanitised. An allowlist built from what actually exists
 * cannot be talked around — no traversal, no guessing at private paths, and
 * a request for something the release does not have is simply a miss.
 */
export async function resolveAsset(filename: string): Promise<Resolved | null> {
  // Reject anything that is not a plain filename before it reaches a
  // comparison, so a crafted name cannot match through some normalisation
  // quirk further down.
  // Nothing but a plain filename, and not a name made only of dots: "." and
  // ".." would otherwise reach the comparison below and rely on no asset
  // happening to be called that. The match is the real defence; this is so
  // the guard states what it means.
  if (!/^(?!\.+$)[A-Za-z0-9._-]+$/.test(filename)) return null

  try {
    const found = newestFirst(await assets()).find(a => a.name === filename)
    if (!found) return null
    return {
      url: found.browser_download_url,
      filename: found.name,
      sizeMb: Math.round(found.size / 1048576),
      apiUrl: `https://api.github.com/repos/${REPO}/releases/assets/${found.id}`,
    }
  } catch {
    return null
  }
}

export function noBuildPage(build: Build): string {
  const what = build === 'windows' ? 'Windows' : 'macOS'
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>GloryCast — download</title>
<link rel="stylesheet" href="/styles.css">
</head>
<body>
<section class="band" style="min-height:70vh;display:grid;place-items:center">
  <div class="wrap narrow center">
    <p class="eyebrow">Download</p>
    <h2>The ${what} build is not up yet.</h2>
    <p class="section-lede center">
      We could not reach the release just now. It is worth trying again in a
      moment, or taking it straight from the releases page.
    </p>
    <p style="margin-top:26px">
      <a class="btn btn-primary btn-lg" href="${RELEASES_PAGE}">Open the releases page</a>
    </p>
    <p class="hero-note" style="margin-top:18px">
      If it stays this way, <a href="/support.html">tell us</a> — that is a
      fault at our end, not yours.
    </p>
  </div>
</section>
</body>
</html>`
}
