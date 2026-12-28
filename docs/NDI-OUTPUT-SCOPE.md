# NDI output — scope

Measured 27 Dec 2026 on the development machine (Intel UHD Graphics 46A3,
Electron 29.4.6). Numbers below are from that hardware, which is the slow
case; a discrete GPU reads back considerably faster.

## What already exists

| Piece | File | Lines | State |
|---|---|---|---|
| Discovery | `apps/desktop/src/main/ndi.ts` | 214 | works |
| Receive | `apps/desktop/src/main/ndiReceive.ts` | 202 | works |
| Send | — | — | **nothing** |

Receive works like this: the main process loads the NDI DLL through koffi,
polls `NDIlib_recv_capture_v2` on an interval, decodes the frame pointer into
a Buffer, and pushes it to the renderer over `webContents.send('ndi:frame')`.
Output is that pipeline in reverse, and the reverse is the harder direction.

## The runtime we are borrowing

`receiveAvailable()` on this machine returns:

```
C:/Program Files (x86)/vMix/ndi/x64/Processing.NDI.Lib.dll   (5.5.2.0, 27 MB)
```

**NDI works here only because vMix is installed.** There is no NDI runtime in
any of the standard `C:\Program Files\NDI\...` locations and no
`NDI_RUNTIME_DIR_*` variable set. Uninstalling vMix removes NDI from GloryCast.

That DLL does export everything output needs:

| Function | |
|---|---|
| `NDIlib_send_create` | present |
| `NDIlib_send_send_video_v2` | present |
| `NDIlib_send_send_video_async_v2` | present — non-blocking send |
| `NDIlib_send_send_audio_v2` | present |
| `NDIlib_send_get_no_connections` | present — skip work when nobody is watching |
| `NDIlib_send_destroy` | present |

NDI's licence forbids redistributing the runtime, so this cannot be fixed by
bundling it. The honest fix is to detect its absence and point the user at
NewTek's free NDI Tools installer, in the UI, before they need it at a service.

## The hard part: getting frames out

NDI output needs full-resolution frames, 30–60 times a second. Everything else
is plumbing. Measured costs per 1920×1080 frame:

| Step | Cost | Note |
|---|---|---|
| `gl.readPixels` 1920×1080 | **9.36 ms** | and it stalls the GPU pipeline |
| `gl.readPixels` 1080×1920 | 10.24 ms | the vertical feed |
| structured clone of 8.3 MB | **11.34 ms** | what Electron IPC does to an ArrayBuffer |
| transfer instead of copy | 0.30 ms | intra-process only — not available to main |
| RGBA→BGRA on the CPU | **15.09 ms** | avoidable, see below |

A naive implementation costs **9.36 + 11.34 + 15.09 = 35.8 ms per frame**, a
28 fps ceiling before any compositing happens, with the GPU stalled throughout.
Not viable.

Two of those costs come off for free:

- **BGRA in the shader.** NDI accepts BGRA. The compositor can swizzle channels
  in its existing fragment shader at no cost, removing the 15.09 ms entirely.
  Never do this on the CPU.
- **Async send.** `send_video_async_v2` returns immediately and lets NDI read
  the buffer while the next frame is prepared. Requires keeping the previous
  buffer alive until the following call — two buffers, alternating.

That leaves **readPixels 9.36 ms + IPC 11.34 ms = 20.7 ms per frame**: 62% of a
30 fps budget, 124% of a 60 fps budget. So 30 fps is plausible but tight, and
60 fps is not reachable through ordinary IPC on integrated graphics.

This matters more than the arithmetic suggests. `Compositor.ts` already keeps
preview down to 480×270 at 15 fps with this comment:

> A GPU readback stalls the pipeline, so this trades preview smoothness for
> program smoothness — the right call, since program is what the congregation
> and the stream actually see.

NDI output asks for a readback forty times larger than the one that choice was
made to avoid. **The product risk is that NDI output degrades programme
output**, which is the one thing the architecture protects.

## Spike results

The half-day spike recommended below was run on 27 Dec 2026, against a
standalone Electron harness so nothing in the product could skew it. Each run
pushed 90 frames of 1920x1080 BGRA — 7.9 MB a frame, three seconds at 30 fps.

| Path | Renderer blocked | Sustained | Verdict |
|---|---|---|---|
| `ipcRenderer.send` | **23.22 ms/frame** | 32 fps, all 90 frames arrived | works, but eats the budget |
| `ipcRenderer.postMessage` with a transfer list | — | — | **refused outright** |
| `utilityProcess` over a MessagePort | — | — | not reached, see below |

Two findings change the plan:

**`ipcRenderer.send` costs 23.22 ms a frame, not the 11.34 ms the structured
clone benchmark suggested.** IPC adds V8 serialisation and the cross-process
write on top of the copy. With readPixels at 9.36 ms that is **32.6 ms a
frame** — the whole of a 30 fps budget, before a single pixel is composited.
Plain IPC is therefore not adequate, which the earlier estimate had called
"plausible but tight".

**Electron refuses an ArrayBuffer in a transfer list**, failing with
`Invalid value for transfer`. Only MessagePorts may be transferred. So there
is **no zero-copy frame path to the main process at all** — the 0.30 ms
figure measured earlier was intra-process and is not available here.

That removes option A and makes the `utilityProcess` route (B) the one worth
measuring next, since a MessagePort between renderer and utility process may
serialise more cheaply than `ipcRenderer.send` — though it still crosses a
process boundary, so it will not be free. If it is not materially better,
the choice is between an Electron upgrade for shared-texture offscreen
rendering and a native addon.

## Transport options

| | Approach | Cost | Trade |
|---|---|---|---|
| **A** | Standard IPC, as receive does | ~20.7 ms/frame | Simplest. 30 fps only. Competes with compositing. Works on both platforms today. |
| **B** | `utilityProcess` + MessagePort | unknown | May serialise more cheaply than `ipcRenderer.send`. **Needs measuring — do not assume zero-copy across a process boundary.** |
| **C** | Offscreen rendering (`paint` event) | unknown | No app-side readPixels and no IPC: Electron hands main a NativeImage. But OSR on Electron 29 is CPU-composited; shared-texture OSR needs Electron 32+. Implies an upgrade. |
| **D** | Native addon, GPU shared texture → NDI | lowest | Correct long-term. A C++ project per platform, tied to the Electron ABI. Weeks, not days. |

## Recommended plan

**Spike first — half a day.** Measure (a) real IPC throughput for 8 MB frames
main-ward, (b) the same over a `utilityProcess` MessagePort, and (c) whether a
full-res readback actually drops the programme frame rate under real
compositing load. These three numbers decide A vs B vs C. Designing before
they exist means guessing.

**v1 — 2 to 3 days.** One NDI sender carrying the programme feed at 1080p30.
BGRA from the shader, `send_video_async_v2`, and no work at all while
`get_no_connections()` returns 0. Settings UI for the sender name and
enable/disable, plus an indicator showing connection count. Mirrors
`ndiReceive.ts` in structure so there is one obvious place for NDI code.

**v2 — about 2 days.** A second sender for the vertical feed. Audio through
`send_send_audio_v2`, taken from the bus that already feeds the encoder, so
NDI carries the same mix as the stream. Per-sender frame rate.

**v3 — only if the spike demands it.** Electron upgrade for shared-texture OSR,
or a native addon.

## Risks

1. **The runtime belongs to a competitor's install.** Works today, breaks the
   day vMix is uninstalled, and is uncomfortable to depend on commercially.
   Needs detection and a clear prompt, not a silent failure.
2. **macOS is untested.** Receive has a code path for the `.dylib` locations,
   but it has never been run — consistent with the rest of the Mac story.
3. **Programme smoothness.** The honest outcome may be "NDI output at 30 fps,
   and on integrated graphics it costs you frames" — which belongs in the UI
   and the marketing copy, not in a support ticket.
4. **This machine is the floor case.** Defaults should be set after measuring a
   discrete GPU, or they will be too conservative for most buyers.

## Estimate

About **one week** to a credible "NDI output" claim, assuming the spike says
standard IPC is adequate at 30 fps. If it says otherwise, add an Electron
upgrade (days) or a native addon (weeks).

---

# Built — 27 Dec 2026

Shipped as `apps/desktop/src/main/ndiSend.ts`, a programme tap on the
compositor, and a panel on the Routing page. Three things in this document
turned out to be wrong, and they are left above rather than edited so the
reasoning stays legible.

## The plan said standard IPC was not adequate. It is.

That conclusion came from measuring 1080p and nothing else. Re-measured with
a real GL readback at five sizes, 90 frames a run, against a 33.3 ms budget:

| | readback + IPC | 30fps budget | sustained |
|---|---|---|---|
| 720p | 7.5 ms | 22% | 65 fps |
| 900p | 10.5 ms | 32% | 54 fps |
| 1080p | 15.6 ms | 47% | 43 fps |
| 1440p | 25.3 ms | 76% | 30 fps |
| 4K | 58.2 ms | 175% | 15 fps |

1080p also came in at 26.6 ms on a colder run, so it varies by roughly the
spread between two rows — worth knowing before quoting a single figure at
anyone.

So **option A ships**, and B, C and D are all unnecessary for now. No
`utilityProcess`, no Electron upgrade, no native addon. The earlier
`ipcRenderer.send` figure of 23.22 ms a frame was measured with a freshly
allocated 1080p array each time; the readback path reuses two buffers and
costs substantially less.

## 1080p is not the only size worth sending

The scope assumed one resolution. The right answer is a choice, because the
two audiences want opposite things:

- **Conferencing** (Zoom, Teams, Meet) caps an incoming camera at 1080p and
  in practice sends 720p. Sending more pixels buys the viewer nothing and
  costs the operator frames. 720p is the default for this reason.
- **A dedicated receiver** — a second switcher, a recorder, a hardware
  decoder — genuinely wants the quality. 1080p and 1440p are comfortable,
  and 4K is offered with its own frame rate rather than a pretence: it
  cannot hold 30fps on this hardware, so the UI caps it at 15 and says why.

## No swizzle is needed

The scope said to emit BGRA from the shader. NDI takes RGBA directly, which
is what `readPixels` already gives, so the whole question disappears — the
FourCC is simply `RGBA`.

This was got wrong first time: the constant said BGRA while the bytes were
RGBA, and a loopback read the bars back as
`white|cyan|yellow|green|magenta|blue|red` against SMPTE's
`white|yellow|cyan|green|magenta|red|blue` — red and blue transposed in
exactly the pattern a mislabelled channel order gives.

## koffi's type registry is global

Receive and send both need `NDIlib_video_frame_v2_t`, and koffi throws
`Duplicate type name` on the second registration — so whichever module
loaded second broke the other, and which one that was depended on whether
the operator opened Production or Routing first. The declarations now live
once in `ndiTypes.ts`.

## Verified end to end

On this machine, GloryCast receiving its own sender:

```
  sending   : GloryCast Programme  1280x720 @30
  on network: MSI (GloryCast Programme)
  received  : 1280x720
  bars L->R : white | yellow | cyan | green | magenta | red | blue
  top row   : green    bottom row: black
```

Colour order correct, orientation correct, discovery working.

**Not verified:** NDI Virtual Input itself, which is the last link in the
chain to Zoom. It is NewTek's own software and this is an ordinary NDI
source, so there is no reason to expect trouble — but it has not been run,
and that should be said plainly rather than assumed.

**Still absent:** audio, a sender for the vertical feed, and macOS, where
the runtime lookup exists but has never been exercised.


## The vertical feed as a second source — 28 Dec 2026

Both feeds now publish at once, as `GloryCast Programme` and
`GloryCast Vertical`. Taps are keyed by output id rather than there being
one per compositor, which is what allows the pair.

The vertical sender has no size of its own: it takes the vertical feed's
shape. A second size picker would only let the operator choose one that did
not match what was being composed, and a 9:16 feed squeezed into 16:9 is the
exact failure the dual-format pipeline exists to prevent.

Audio goes on the programme source only. The same mix on both would be the
same sound twice on the network, and a receiver taking both would hear it
doubled — the vertical feed is a reframing of one show, not a second one.

### It costs more than its pixel count suggests

The vertical picture has to be composed separately from programme, so the
tap pays for a whole second composition rather than just a readback. The
readback alone is only 4.8 ms at 1080x1920. The composition is most of it:

| | compositor |
|---|---|
| nothing sending | 144 fps |
| programme 720p at 30 | 97–109 fps |
| + vertical 1080x1920 at **15** | **50–63 fps** |
| + vertical 1080x1920 at 25 | 21 fps |
| + vertical 1080x1920 at 30 | 22 fps |

The jump between 15 and 25 is not a gentle curve: it is where the second
composition stops fitting in the frame budget. At 25 and above the whole
compositor falls below the output rate, so **the main stream stutters too**
— which is why the default is 15 and the panel states the cost of each
choice rather than implying they are equivalent.

### A saving that was not one

Reading `out.from` instead of composing again looked obviously right:
`renderOutput` has already composed that feed on the same frame. It produced
a uniformly black picture. Feeds share one scratch surface and each has a
column on it (`originX`), so reading at 0,0 is not reading that feed. The
duplicate composition is the price of correctness, and the measured numbers
above are what it costs.

### Verified

```
  senders   : program 1280x720@30 | vertical 1080x1920@15
  on network: MSI (GloryCast Programme) | MSI (GloryCast Vertical)
  received  : 1080x1920  (aspect 0.563, 9:16 = 0.563)
  mid column: green | green | green | green | black
```

Green down the middle is right: a 9:16 crop of colour bars sits on the
centre bar, and the pattern's lower strip is black.
