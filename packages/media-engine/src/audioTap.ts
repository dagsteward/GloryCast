/**
 * A tap on the finished programme mix, for anything that needs the samples
 * themselves rather than a MediaStreamTrack — NDI output, today.
 *
 * The processor is compiled from a string into a blob URL rather than shipped
 * as a file. That is deliberate. An installed renderer runs from file://,
 * where fetching its own files is refused, and a worklet loaded from a path
 * is one more asset that has to survive bundling and packaging. The
 * segmentation model was missing from four consecutive installers for exactly
 * that reason and nobody noticed, because it worked every time in
 * development. A string cannot be left out of a build.
 *
 * It runs on the audio thread, so a slow main thread stutters the picture but
 * never the sound.
 */

/**
 * Samples arrive 128 at a time, which at 48 kHz is a message every 2.7 ms —
 * far too chatty for IPC. Batching to 1024 makes it every 21 ms, about the
 * same cadence as a video frame, with latency nobody can hear.
 */
const BATCH = 1024

const PROCESSOR = `
class ProgrammeTap extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.batch = options.processorOptions.batch
    this.channels = options.processorOptions.channels
    this.buffers = []
    for (let c = 0; c < this.channels; c++) this.buffers.push(new Float32Array(this.batch))
    this.filled = 0
  }

  process(inputs) {
    const input = inputs[0]
    // No input connected yet, or the graph is idle. Silence is not an error.
    if (!input || input.length === 0) return true

    const frames = input[0].length
    let offset = 0

    while (offset < frames) {
      const room = this.batch - this.filled
      const take = Math.min(room, frames - offset)

      for (let c = 0; c < this.channels; c++) {
        // A mono source feeding a stereo tap should be heard on both sides,
        // not silently half-missing, so fall back to channel 0.
        const src = input[c] || input[0]
        this.buffers[c].set(src.subarray(offset, offset + take), this.filled)
      }

      this.filled += take
      offset += take

      if (this.filled === this.batch) {
        // Copy out: these buffers keep filling on the next quantum, and a
        // transferred one would come back detached.
        const out = this.buffers.map(b => b.slice())
        this.port.postMessage({ channels: out, samples: this.batch },
                              out.map(b => b.buffer))
        this.filled = 0
      }
    }
    return true
  }
}
registerProcessor('programme-tap', ProgrammeTap)
`

export interface AudioTapBlock {
  /** One Float32Array per channel, each `samples` long. */
  channels: Float32Array[]
  samples: number
  sampleRate: number
}

export class ProgrammeAudioTap {
  private node: AudioWorkletNode | null = null
  private source: AudioNode | null = null
  private static moduleAdded = new WeakSet<BaseAudioContext>()

  constructor(
    private readonly context: AudioContext,
    private readonly channels = 2,
  ) {}

  get running(): boolean {
    return this.node !== null
  }

  /**
   * Start tapping `source`. Safe to call twice; the second call replaces the
   * first rather than stacking two taps on one node.
   */
  async start(source: AudioNode, onBlock: (block: AudioTapBlock) => void): Promise<void> {
    this.stop()

    if (!ProgrammeAudioTap.moduleAdded.has(this.context)) {
      const url = URL.createObjectURL(new Blob([PROCESSOR], { type: 'text/javascript' }))
      try {
        await this.context.audioWorklet.addModule(url)
        ProgrammeAudioTap.moduleAdded.add(this.context)
      } finally {
        // The module is compiled by now; holding the URL only leaks it.
        URL.revokeObjectURL(url)
      }
    }

    const node = new AudioWorkletNode(this.context, 'programme-tap', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: this.channels,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { batch: BATCH, channels: this.channels },
    })

    node.port.onmessage = e => {
      onBlock({
        channels: e.data.channels as Float32Array[],
        samples: e.data.samples as number,
        sampleRate: this.context.sampleRate,
      })
    }

    source.connect(node)
    this.node = node
    this.source = source
  }

  stop(): void {
    if (!this.node) return
    try {
      this.source?.disconnect(this.node)
    } catch {
      // Already torn down with the context. Nothing to undo.
    }
    this.node.port.onmessage = null
    this.node.disconnect()
    this.node = null
    this.source = null
  }
}
