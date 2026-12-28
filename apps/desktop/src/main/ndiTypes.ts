/**
 * The NDI struct layouts, declared once.
 *
 * koffi keeps one global registry of type names per process, and throws
 * `Duplicate type name` on a second registration. Receive and send both
 * need `NDIlib_video_frame_v2_t`, so whichever loaded second used to break
 * the other — and because send is reached from the Routing page while
 * receive is reached from Production, which broke depended on the order
 * the operator happened to open things in. That is the worst kind of bug:
 * it works on the developer's path and fails on the customer's.
 *
 * Declaring them here, idempotently, removes the ordering entirely.
 */

interface KoffiLike {
  struct: (name: string, def: Record<string, unknown>) => unknown
}

let _defined = false

export function defineNdiStructs(koffi: KoffiLike): void {
  if (_defined) return

  const Source = koffi.struct('NDIlib_source_t', {
    p_ndi_name: 'const char *',
    p_url_address: 'const char *',
  })

  koffi.struct('NDIlib_recv_create_v3_t', {
    source_to_connect_to: Source,
    color_format: 'int',
    bandwidth: 'int',
    allow_video_fields: 'bool',
    p_ndi_recv_name: 'const char *',
  })

  koffi.struct('NDIlib_send_create_t', {
    p_ndi_name: 'const char *',
    p_groups: 'const char *',
    clock_video: 'bool',
    clock_audio: 'bool',
  })

  // Shared by both directions, which is the whole reason this file exists.
  koffi.struct('NDIlib_video_frame_v2_t', {
    xres: 'int', yres: 'int', FourCC: 'int',
    frame_rate_N: 'int', frame_rate_D: 'int',
    picture_aspect_ratio: 'float',
    frame_format_type: 'int',
    timecode: 'int64_t',
    p_data: 'uint8_t *',
    line_stride_in_bytes: 'int',
    p_metadata: 'const char *',
    timestamp: 'int64_t',
  })

  // Planar 32-bit float, which is exactly what Web Audio produces — so the
  // programme mix reaches NDI without a format conversion anywhere.
  koffi.struct('NDIlib_audio_frame_v2_t', {
    sample_rate: 'int',
    no_channels: 'int',
    no_samples: 'int',
    timecode: 'int64_t',
    p_data: 'float *',
    channel_stride_in_bytes: 'int',
    p_metadata: 'const char *',
    timestamp: 'int64_t',
  })

  _defined = true
}
