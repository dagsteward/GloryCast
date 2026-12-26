/**
 * node-media-server ships no types. Only the surface this service uses is
 * declared, rather than `any` for the whole module: a typo in a config key
 * would otherwise pass the compiler and fail at run time, on air.
 */
declare module 'node-media-server' {
  interface RtmpConfig { port: number; chunk_size?: number; gop_cache?: boolean; ping?: number; ping_timeout?: number }
  interface HttpConfig { port: number; mediaroot?: string; allow_origin?: string }
  interface TransConfig { ffmpeg: string; tasks: unknown[] }
  export interface NodeMediaServerConfig { rtmp: RtmpConfig; http?: HttpConfig; trans?: TransConfig }

  export default class NodeMediaServer {
    constructor(config: NodeMediaServerConfig)
    run(): void
    stop(): void
    on(event: string, listener: (...args: any[]) => void): void
  }
}
