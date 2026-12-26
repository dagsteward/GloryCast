import { useEffect, useRef, useState } from 'react'
import { AudioMixer, type ChannelLevels, type ChannelState } from '@glorycast/media-engine'
import { useMediaEngine, getStream } from './useMediaEngine'

// ─────────────────────────────────────────────────────────────────────────────
// useAudioMixer — binds the Web Audio mixer to the app's live sources.
//
// Module-level singleton for the same reason as the compositor: an AudioContext
// is an expensive, limited resource, and the mix must survive route changes. A
// service should never lose its audio because someone clicked Settings.
// ─────────────────────────────────────────────────────────────────────────────

let _mixer: AudioMixer | null = null

export function getAudioMixer(): AudioMixer | null {
  if (_mixer) return _mixer
  try {
    _mixer = new AudioMixer()
    // Same debug hook the compositor has: lets the desk be exercised against
    // the real graph in dev, which is how the delay line was verified.
    if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__gcAudioMixer = _mixer
  } catch (err) {
    console.error('[AudioMixer] unavailable:', err)
    _mixer = null
  }
  return _mixer
}

/**
 * Keep a mixer channel for every source that carries audio.
 *
 * Returns the channel list and a levels map that updates on an animation
 * frame. Levels deliberately bypass React state per frame — metering at 60Hz
 * through a store would re-render the page continuously.
 */
export function useAudioMixer() {
  const sources = useMediaEngine(s => s.sources)
  const programId = useMediaEngine(s => s.programId)
  const [channels, setChannels] = useState<ChannelState[]>([])
  const levelsRef = useRef<Record<string, ChannelLevels>>({})
  const masterRef = useRef<ChannelLevels | null>(null)

  // ── Sync channels with sources ───────────────────────────────────────────
  useEffect(() => {
    const mixer = getAudioMixer()
    if (!mixer) return

    const seen = new Set<string>()

    for (const source of sources) {
      const stream = getStream(source.id)
      if (!stream || stream.getAudioTracks().length === 0) continue

      seen.add(source.id)
      if (!mixer.hasChannel(source.id)) {
        mixer.addChannel(source.id, source.label, stream)
      }
      // A microphone or a camera's built-in mic is in the same room as the
      // speakers; a caller, a clip or an NDI feed is not. Only the former
      // can feed back, so only the former comes off the safe monitor bus.
      // Set every pass, not only on create, because a source can be swapped
      // for another kind under the same id.
      mixer.setChannelIsLocalMic(
        source.id,
        source.type === 'microphone' || source.type === 'camera',
      )
    }

    for (const channel of mixer.getChannels()) {
      if (!seen.has(channel.id)) mixer.removeChannel(channel.id)
    }

    setChannels(mixer.getChannels())
  }, [sources])

  // ── Follow video ─────────────────────────────────────────────────────────
  // Channels set to AUTO are heard only while their source is on programme.
  // The mixer ramps rather than switches, so a take does not click.
  useEffect(() => {
    getAudioMixer()?.setProgramSource(programId ?? null)
  }, [programId])

  // ── Metering loop ────────────────────────────────────────────────────────
  useEffect(() => {
    const mixer = getAudioMixer()
    if (!mixer) return

    let raf = 0
    const tick = () => {
      levelsRef.current = mixer.readLevels()
      masterRef.current = mixer.readMasterLevels()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  const mixer = getAudioMixer()

  return {
    channels,
    /** Read the latest levels. Call inside your own render/animation loop. */
    getLevels: () => levelsRef.current,
    getMasterLevels: () => masterRef.current,

    setGain: (id: string, gain: number) => {
      mixer?.setGain(id, gain)
      if (mixer) setChannels(mixer.getChannels())
    },
    setMuted: (id: string, muted: boolean) => {
      mixer?.setMuted(id, muted)
      if (mixer) setChannels(mixer.getChannels())
    },
    setSoloed: (id: string, soloed: boolean) => {
      mixer?.setSoloed(id, soloed)
      if (mixer) setChannels(mixer.getChannels())
    },
    setFollowVideo: (id: string, follow: boolean) => {
      mixer?.setFollowVideo(id, follow)
      if (mixer) setChannels(mixer.getChannels())
    },
    setMasterGain: (gain: number) => mixer?.setMasterGain(gain),
    setMonitor: (on: boolean) => mixer?.setMonitor(on),
    setMonitorLevel: (v: number) => mixer?.setMonitorLevel(v),
    monitoring: mixer?.monitoring ?? false,
    setOutputDevice: (id: string) => mixer?.setOutputDevice(id) ?? Promise.resolve(false),
    outputDevice: mixer?.outputDevice ?? '',
    canChooseOutput: mixer?.canChooseOutput ?? false,
    setMonitorSource: (src: 'programme' | 'safe') => mixer?.setMonitorSource(src),
    monitorSource: mixer?.monitorSource ?? 'safe',
    masterGain: mixer?.masterGain ?? 1,
    resetClips: () => mixer?.resetClipIndicators(),
  }
}
