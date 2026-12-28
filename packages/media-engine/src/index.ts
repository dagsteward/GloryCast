// GloryCast media-engine — public surface.
//
// The renderer app should import from here only; the gl/ internals are an
// implementation detail and may change without notice.

export {
  Compositor,
  PRIMARY_OUTPUT,
  NO_REFRAME,
  type ProgramOutput,
  type Reframe,
  fitTextureRect,
  type CompositorEvents,
} from './Compositor.js'

export {
  AudioMixer,
  MIN_DB,
  type AuxBusState,
  type ChannelLevels,
  type ChannelState,
} from './AudioMixer.js'

export {
  TextRenderer,
  DEFAULT_TEXT_STYLE,
  type Legibility,
  type RenderOptions,
  type SlideContent,
  type SlidePosition,
  type TextAlign,
  type TextStyle,
} from './TextRenderer.js'

export {
  createLayer,
  createScene,
  DEFAULT_CONFIG,
  DEFAULT_TRANSITION,
  FULL_FRAME,
  NEUTRAL_COLOR,
  type ColorAdjust,
  type CompositorConfig,
  type CompositorStats,
  type FitMode,
  DEFAULT_CHROMA,
  type ChromaKey,
  type Layer,
  type Rect,
  type Scene,
  type TextureSource,
  type TransitionKind,
  type TransitionSpec,
  type WipeDirection,
} from './types.js'

export {
  GraphicsRenderer,
  GRAPHIC_THEMES,
  type GraphicKind,
  type GraphicStyle,
  type GraphicTheme,
  type GraphicDef,
} from './GraphicsRenderer.js'

export { ProgrammeAudioTap, type AudioTapBlock } from './audioTap'
