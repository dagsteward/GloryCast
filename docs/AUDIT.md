# GloryCast — product audit

**26 December 2026.** Against the master brief, whose first deliverable this
is. Section 3 of that brief is explicit: *do not assume a feature is
functional simply because a button or interface exists.* Everything below is
classified from reading the implementation, not the interface.

## How this was verified, and its limits

Claims here come from the code that runs, traced from UI to its data source.
Where a feature is marked working, something was found that actually does
the work.

Two honest caveats:

- A first pass used a batch loop to count references per feature and
  returned false zeros for stage display, captions and export presets
  through shell escaping. Every zero was re-checked individually. **Do not
  trust counts in this document that are not backed by a named file.**
- This is a code audit. Features marked working are implemented; only
  streaming, clipping, whisper transcription and the licence chain have been
  exercised end to end in a running build.

## Scale

| | Files | Lines |
|---|---|---|
| Desktop main process | 19 | 3,906 |
| Desktop renderer | 119 | 27,429 |
| Backend | 90 | 7,032 |
| Shared packages | 36 | 8,154 |

31 Prisma models, 22 backend modules. Roughly 46,500 lines.

---

## Headline findings

Five places present fabricated data as real. The brief forbids this by name
in rules 5 to 8. They are ranked by commercial damage, not by effort.

### 1. Fabricated streaming metrics — `pages/Dashboard.tsx:64`

While a service is live, a timer invents viewer counts, bitrates and health
percentages every three seconds and **writes them into the app store**, so
they surface across the UI as though measured:

```ts
const baseViewers = [1284, 842, 511, 0][i] ?? 0
viewers: baseViewers + Math.floor(Math.random() * 30 - 15),
health:  95 + Math.floor(Math.random() * 5),
```

A customer streaming sees "1,284 viewers". There are none. Anyone reporting
attendance from this screen is reporting fiction.

**What makes this worse, and easier to fix than it looks:** the encoder
already measures real frames, fps, bitrate and position, and already sends
them to the renderer on `encoder:stats`. **Nothing consumes them.** Real
bitrate and health are a wiring job. Viewer counts are not available at all
without per-platform APIs (YouTube Data, Facebook Graph) and should show
nothing until those exist.

### 2. The AI Studio page is entirely canned — `pages/AiStudio.tsx:39`

```ts
// Simulate streaming generation
const content = getMockContent(selectedType)
```

Hardcoded sermon summaries typed out character by character to imitate a
model generating. No desktop page calls the backend that exists.

**Correction to an earlier draft of this document.** I first wrote that the
product "has working AI and shows fake AI instead". That overstated it. The
route is real and live — `POST /api/v1/ai/generate-sermon-summary` answers
401 in production, so it is registered and auth-protected — and
`ai-engine.service.ts` does post to Ollama's `/api/generate`. But `OLLAMA_URL`
defaults to `http://localhost:11434` and is set only in the local
docker-compose stack. **No model is deployed in production.** Every call
therefore lands in the catch branch, which returns `transcript.slice(0, 300)`
labelled as the summary, with keyPoints, devotional, prayer and socialPost all
empty, plus genuinely detected scripture references.

That fallback does not invent prose, which is to its credit. It is still a
truncated transcript presented in a field called "summary". So pointing the
desktop page at this endpoint would not produce AI output — it would produce
a truncated transcript. **Deploying a model is a prerequisite, not a
follow-up**, and the roadmap below says so.

### 3. The AI assistant panel is canned — `components/ai/AIAssistantPanel.tsx:47`

`generateMockResponse(content)`. This panel is mounted in `MainLayout`, so it
is reachable from every page in the product.

### 4. Engagement responses are invented — `pages/Engagement.tsx:86,128`

Quiz responses and poll votes simulated on timers. The backend has real
`Quiz`, `Poll` and `QA` modules with WebSocket rooms. A church running a quiz
would see participation that did not happen.

### 5. Webinar viewer and speaker activity — `pages/Webinar.tsx:73,81,614`

Viewer fluctuation, speaking indicators and non-host camera tiles, all
simulated.

### Not a finding: things I suspected and was wrong about

- **Transitions.** Five kinds are declared and I expected two to be
  decorative. All five render: `cut` bypasses, and fade, dip, wipe and slide
  map to real shader branches via `MODE_INDEX`.
- **The product name change.** I warned it would move `userData` and cost
  re-activation. `productName` is set only under `build`, which Electron does
  not read for `app.getName()`. Nothing moved.

---

## Feature matrix

Classified A–E as the brief asks. **A** fully implemented · **B** partial ·
**C** present in the interface but not operational · **D** missing ·
**E** technical weakness.

### A. Studio — core production engine

| Capability | | Evidence |
|---|---|---|
| GPU compositor | A | WebGL2, `gl/GLContext.ts`, real shader pipeline |
| Multi-camera, switching, preview/program | A | `Compositor.take/cut/beginManualTransition` |
| Transitions — cut, fade, dip, wipe, slide | A | `shaders.ts` modes 0–3 |
| Multiple independent outputs | A | `addOutput()`, per-output render targets |
| Chroma key | A | Real chroma distance in shader, not a CSS filter |
| Picture-in-picture | A | `stores/pipStore.ts`, composited layer |
| Audio mixer — per-channel gain, EQ, delay, aux, buses | A | `AudioMixer.ts`, Web Audio graph |
| NDI input | A | `ndiReceive.ts` via koffi FFI to the installed runtime |
| Recording | A | Encoder tee, verified writing a file |
| Streaming to RTMP | A | Verified end to end against a local RTMP server |
| SRT output | A | FFmpeg protocol confirmed present in the bundled build |
| Instant replay | B | Rolling buffer real; UI surface thin |
| Capture cards | B | Treated as generic `getUserMedia` devices; untested against real hardware |
| Streaming health monitoring | C | **Displays fabricated numbers** (finding 1) |
| NDI output | D | Discovery and receive only; no sender |
| Virtual camera | D | Needs a signed system driver — out of reach without code signing |

### B. AI — intelligent production

| Capability | | Evidence |
|---|---|---|
| Local transcription | A | whisper.cpp bundled and verified transcribing |
| Voice activity detection | A | `ai-core/vad.ts`, real energy/hangover VAD |
| Scripture detection from speech | A | `lib/aiDetect.ts` via `useAiCopilot` |
| Spoken translation switching | A | `detectTranslation` |
| Sermon summaries / quiz generation | C | Route live and auth-protected, but **no model is deployed**, so it always returns the fallback; no UI reaches it either |
| AI graphics assistant | D | Graphics are manual; no natural-language path |
| AI production director (speaker-aware switching) | D | Nothing analyses feeds to suggest a cut |
| Speaker identification | D | — |
| Noise reduction / voice enhancement | D | No DSP beyond gain and EQ |
| Audio clipping alerts | D | Meters exist; no alerting |
| AI production assistant | C | **Canned** (finding 3) |

### C. Worship — church suite

| Capability | | Evidence |
|---|---|---|
| Scripture presentation, full and lower third | A | Bible page, `LowerThird.tsx` |
| Stage display | A | Second-monitor window, `main/index.ts` |
| Confidence monitor | B | Window defined; not wired to a route |
| Lyrics presentation | B | Song slides exist; no song library or CCLI handling |
| Countdowns, announcements | A | Graphics presets |
| Service programme management | D | No run-order model |
| Church branding templates | B | Graphic themes exist; not a template library |

### D. Social — content factory

| Capability | | Evidence |
|---|---|---|
| Simultaneous landscape and portrait | A | Independent outputs, per-source framing — **the signature differentiator and it is real** |
| Vertical fit, crop and manual framing | A | Per-source transform, drag positioning |
| Live clipping from rolling buffer | A | Verified end to end headlessly |
| Vertical encoder targets | B | Encoder reaches vertical platforms; no named presets |
| Subtitle/caption generation | D | No `.srt`, `.vtt`, burn-in or export anywhere |
| Automatic highlight detection | D | — |
| AI social descriptions, quote graphics | D | — |
| Publishing to platforms | D | — (and should stay manual-approval by design) |

### E. Graphics engine

| Capability | | Evidence |
|---|---|---|
| Animated lower thirds, bugs, tickers | A | `GraphicsRenderer.ts`, real animation |
| Editable text, colour, shape, logo | A | Inline editor |
| Drag positioning | A | Preview-driven offsets |
| Logo with quality resampling | A | — |
| Template library and management | B | Presets, not a library |
| Browser-based graphics sources | D | — |

### F. Connect — remote production

| Capability | | Evidence |
|---|---|---|
| Browser guest calls, no install | A | LiveKit, vendored client, verified joinable |
| Guest camera, mic, flip, preview | A | Guest page |
| Mix-minus | A | Guests do not hear themselves |
| Licence-based room auth | A | No account needed for the operator |
| Remote director controls | D | — |
| Team collaboration, role-based production | B | Roles exist in the backend; unused by the desktop app |
| Multi-location production | D | — |

### Command centre and commercial

| Capability | | Evidence |
|---|---|---|
| Perpetual licensing, signed, device-bound | A | Verified activation chain |
| Stripe checkout, webhooks, chargeback revocation | A | Live keys configured |
| Licence email delivery | B | Built; needs `RESEND_API_KEY` and a real `EMAIL_FROM` |
| Support ticketing | A | Public form to console, verified end to end |
| Business console | A | Customers, licences, tickets |
| Updates | B | Wired today; unverifiable until a release is published |
| Organisations, seats | B | Seats in the licence; no org model in the app |
| Subscription tiers / feature gating | D | One product, one price; nothing gates features |
| Usage limits, trial management | D | — |
| Production analytics | C | Analytics page backed by invented numbers |

---

## Technical weaknesses

- **The renderer has no type-check.** No tsconfig by design, so esbuild never
  checks types. Import errors and stale dependency arrays only fail at
  runtime. This has caused real crashes in this codebase.
- **Builds depend on artefacts left by earlier builds.** `build/`, every
  `packages/*/dist` and `whisper/` are gitignored, so a clean checkout lacks
  them. Three separate release failures came from exactly this. Guards now
  exist for whisper; nothing guards the rest.
- **No automated tests of the production path.** Verification so far has been
  bespoke scripts, not a suite that runs on every change.
- **Fabricated data is spread across five files** rather than isolated behind
  one seam, so each needs separate removal.
- **Church-specific defaults** keep reappearing in new code against the
  stated positioning.

## Security and privacy

Sound: licence keys stay in the main process; asset IPC refuses `..`; the
update feed allowlists filenames against real release assets; no secrets in
the repo or its history; Stripe keys only in Railway.

Needs attention:

- **Supabase RLS is moot now** the database moved to Railway Postgres, but
  any future PostgREST-style exposure would reintroduce it.
- **No audit logging** of operator actions, which the brief asks for.
- **AI processing disclosure.** Transcription is local and genuinely private.
  The Ollama path is not local to the customer. Nothing currently tells a
  user when audio or text leaves the machine — and the Settings warning about
  falling back to online recognition describes a path that is not available
  in the desktop app at all.
- **Code signing absent on both platforms.** Windows SmartScreen warns;
  macOS Gatekeeper often refuses outright.

---

## Roadmap — use as the checklist

Ordered by what is dishonest first, then what is incomplete, then what is
new. Nothing here invents features the brief did not ask for.

### Phase 0 — stop shipping fiction

- [ ] Remove the fabricated viewer/bitrate/health timer from Dashboard
- [ ] Consume real `encoder:stats` for bitrate, fps and dropped frames
- [ ] Show no viewer count until a platform API provides one
- [ ] Decide AI Studio's fate: no model is deployed, so wiring it to the
      live endpoint yields a truncated transcript, not a summary. Either
      deploy a model first, or remove the page until one exists
- [ ] Label the Ollama fallback honestly, or return an error — a truncated
      transcript must not sit in a field called "summary"
- [ ] Point the assistant panel at a real model, or remove it
- [ ] Back Engagement with the real Quiz/Poll/QA modules
- [ ] Remove simulated webinar viewers and speaker activity
- [ ] Audit every remaining screen for invented numbers

### Phase 1 — foundation

- [ ] Type-check the renderer in CI, even if not at dev time
- [ ] Make a clean checkout build without leftovers; guard the rest as whisper is guarded
- [ ] Automated tests for the production path
- [ ] Disclose when audio or text reaches a non-local service
- [ ] Audit logging
- [ ] Code signing, Windows and macOS

### Phase 2 — professional production

- [ ] NDI output, not only input
- [ ] Capture-card testing against real hardware
- [ ] Instant replay UI to match the buffer underneath
- [ ] Confidence monitor wired to a route
- [ ] Graphics template library with management

### Phase 3 — AI

- [ ] Reach the Ollama backend from the desktop app
- [ ] Noise reduction and voice enhancement
- [ ] Clipping and distortion alerts
- [ ] Natural-language graphics generation
- [ ] Production director: speaker-aware switching suggestions, human override

### Phase 4 — content and collaboration

- [ ] Caption generation and burn-in
- [ ] Highlight detection
- [ ] Social export presets and branded exports
- [ ] Service programme / run order
- [ ] Remote director controls, role-based production
- [ ] Real production analytics

### Phase 5 — commercial

- [ ] Organisation model and seat management in the app
- [ ] Feature gating against entitlements
- [ ] Tiered editions
- [ ] Onboarding and documentation

## Complexity

| | |
|---|---|
| Phase 0 | Days. Mostly deletion plus wiring telemetry that already exists. |
| Phase 1 | Weeks, plus money and time for Apple and Windows signing. |
| Phase 2 | Weeks. NDI output needs the SDK's sender side via FFI. |
| Phase 3 | Months. Director and enhancement are research-shaped, not wiring. |
| Phase 4 | Months. |
| Phase 5 | Weeks, once tiers are decided. |

## The strategic point

The brief positions dual-format production as the signature innovation, and
**it is the one thing here that is genuinely built, genuinely differentiated
and genuinely hard to copy** — independent outputs with independent framing,
not a crop. Live clipping from a rolling buffer sits behind it.

The gap is not capability. It is that several screens claim things the
product does not do, while a working AI backend sits behind a page that
fakes its output. Phase 0 costs days and is what makes everything else
credible.
