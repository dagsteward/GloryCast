import { copyText } from '../lib/clipboard'
import { useState, useRef } from 'react'
import { motion } from 'framer-motion'
import {
  Sparkles, FileText, Instagram, Newspaper, BookOpen,
  MessageSquare, Mic2, Upload, Download, Copy, RefreshCw, Wand2
} from 'lucide-react'
import { cn } from '../lib/utils'

type ContentType = 'devotional' | 'newsletter' | 'social' | 'summary' | 'bible-study' | 'prayer'

const CONTENT_TYPES = [
  { id: 'devotional' as ContentType, icon: BookOpen, label: 'Devotional', description: 'Daily devotional from a talk', color: 'text-purple-400', bg: 'bg-purple-600/10 border-purple-500/20' },
  { id: 'newsletter' as ContentType, icon: Newspaper, label: 'Newsletter', description: 'Long-form article or email', color: 'text-blue-400', bg: 'bg-blue-600/10 border-blue-500/20' },
  { id: 'social' as ContentType, icon: Instagram, label: 'Social Media', description: 'Instagram, Facebook, X posts', color: 'text-orange-400', bg: 'bg-orange-600/10 border-orange-500/20' },
  { id: 'summary' as ContentType, icon: FileText, label: 'Talk Summary', description: 'Key points & outline', color: 'text-emerald-400', bg: 'bg-emerald-600/10 border-emerald-500/20' },
  { id: 'bible-study' as ContentType, icon: BookOpen, label: 'Bible Study', description: 'Study guide with questions', color: 'text-cyan-400', bg: 'bg-cyan-600/10 border-cyan-500/20' },
  { id: 'prayer' as ContentType, icon: MessageSquare, label: 'Prayer Points', description: 'Intercession & prayer list', color: 'text-yellow-400', bg: 'bg-yellow-600/10 border-yellow-500/20' },
]

const SAMPLE_TRANSCRIPT = `Good morning, church! Turn with me to Romans chapter 8, verse 28. "And we know that in all things God works for the good of those who love him, who have been called according to his purpose."

This morning I want to talk about God's faithfulness. Even when life is hard, even when we face trials, God is working behind the scenes. The storm you're going through right now is not the end of your story.

Remember what Paul wrote in Philippians 4:13 — "I can do all this through him who gives me strength." This is not a promise that life will be easy. It's a promise that God will be with you through it all...`

const NO_MODEL_NOTICE =
  'No language model is connected, so nothing can be generated yet. ' +
  'Transcription and scripture detection run locally and do work; ' +
  'summaries, devotionals and social posts need a model, which is not deployed.'

export function AiStudioPage() {
  const [selectedType, setSelectedType] = useState<ContentType>('summary')
  const [transcript, setTranscript] = useState(SAMPLE_TRANSCRIPT)
  const [generatedContent, setGeneratedContent] = useState('')
  const [isGenerating, setIsGenerating] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [tone, setTone] = useState<'formal' | 'conversational' | 'inspirational'>('conversational')
  const importRef = useRef<HTMLInputElement>(null)

  const generate = async () => {
    // Nothing generates here yet.
    //
    // This used to call getMockContent(selectedType) — 175 lines of hardcoded
    // sermon summaries, devotionals, social posts and prayer points — and feed
    // them out eight characters at a time with a 30ms delay, so the page
    // looked like a model writing. An operator could have pasted the result
    // into a church bulletin believing it came from their own transcript.
    //
    // The backend route is real (POST /api/v1/ai/generate-sermon-summary) but
    // no model sits behind it: OLLAMA_URL points at localhost and is set only
    // in the local development stack, so every call returns an empty result.
    // Wiring this page up before a model is deployed would replace fake prose
    // with blank prose, which is not an improvement. The transcript box and
    // type selector stay so that connecting one is a small change.
    setIsGenerating(false)
    setGeneratedContent('')
    setNotice(NO_MODEL_NOTICE)
  }

  const copy = () => {
    void copyText(generatedContent)
  }

  const exportContent = () => {
    const blob = new Blob([generatedContent], { type: 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${selectedType}-${new Date().toISOString().slice(0,10)}.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = ev => setTranscript((ev.target?.result as string) ?? '')
    reader.readAsText(file)
    e.target.value = ''
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-white/[0.06] bg-chrome shrink-0">
        <div className="flex items-center gap-2">
          <Sparkles size={16} className="text-orange-400" />
          <h2 className="text-sm font-semibold text-white/80">AI Content Studio</h2>
        </div>
        <div className="flex items-center gap-2 text-xs text-white/40">
          <span>Model: GPT-4o / Claude 3.5</span>
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
        </div>
      </div>

      <div className="flex-1 flex overflow-hidden">
        {/* Left: Input + controls */}
        <div className="w-96 shrink-0 flex flex-col border-r border-white/[0.05] overflow-hidden">
          <div className="flex-1 p-4 overflow-y-auto space-y-4">
            {/* Content type selector */}
            <div>
              <label className="text-[10px] text-white/40 uppercase tracking-widest block mb-2">
                Output Type
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {CONTENT_TYPES.map(type => (
                  <button
                    key={type.id}
                    onClick={() => setSelectedType(type.id)}
                    className={cn(
                      'flex items-center gap-2 p-2 rounded-lg border text-left transition-all',
                      selectedType === type.id
                        ? type.bg
                        : 'bg-white/[0.02] border-white/[0.06] hover:bg-white/[0.04]',
                    )}
                  >
                    <type.icon size={12} className={selectedType === type.id ? type.color : 'text-white/30'} />
                    <span className={cn('text-[11px] font-medium', selectedType === type.id ? 'text-white/80' : 'text-white/40')}>
                      {type.label}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Tone selector */}
            <div>
              <label className="text-[10px] text-white/40 uppercase tracking-widest block mb-2">
                Tone
              </label>
              <div className="flex gap-1.5">
                {(['formal', 'conversational', 'inspirational'] as const).map(t => (
                  <button
                    key={t}
                    onClick={() => setTone(t)}
                    className={cn(
                      'flex-1 py-1.5 rounded-lg text-[11px] font-medium capitalize transition-colors',
                      tone === t
                        ? 'bg-orange-500/20 text-orange-400 border border-orange-500/30'
                        : 'bg-white/[0.04] text-white/40 border border-white/[0.06] hover:text-white/60',
                    )}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {/* Transcript input */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-[10px] text-white/40 uppercase tracking-widest">
                  Transcript
                </label>
                <div className="flex gap-1">
                  <button className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] text-white/40 hover:text-white/70 hover:bg-white/[0.04] transition-colors">
                    <Mic2 size={10} />
                    Record
                  </button>
                  <button
                    onClick={() => importRef.current?.click()}
                    className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] text-white/40 hover:text-white/70 hover:bg-white/[0.04] transition-colors"
                  >
                    <Upload size={10} />
                    Import
                  </button>
                  <input
                    ref={importRef}
                    type="file"
                    accept=".txt,.md,.doc,.docx"
                    className="hidden"
                    onChange={handleImportFile}
                  />
                </div>
              </div>
              <textarea
                value={transcript}
                onChange={e => setTranscript(e.target.value)}
                rows={12}
                className="w-full px-3 py-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] text-xs text-white/65 placeholder:text-white/25 outline-none focus:border-orange-500/40 resize-none transition-colors leading-relaxed"
                placeholder="Paste the transcript of your talk, sermon or episode here..."
              />
            </div>
          </div>

          {/* Generate button */}
          <div className="p-4 border-t border-white/[0.05]">
            <button
              onClick={generate}
              disabled={isGenerating || !transcript.trim()}
              className={cn(
                'w-full flex items-center justify-center gap-2 py-3 rounded-xl font-semibold text-sm transition-all',
                isGenerating
                  ? 'bg-orange-600/50 text-orange-300 cursor-not-allowed'
                  : 'bg-gradient-to-r from-orange-500 to-purple-600 hover:from-orange-400 hover:to-purple-500 text-white glow-orange',
              )}
            >
              {isGenerating ? (
                <>
                  <RefreshCw size={14} className="animate-spin" />
                  Generating...
                </>
              ) : (
                <>
                  <Wand2 size={14} />
                  Generate Content
                </>
              )}
            </button>
          </div>
        </div>

        {/* Right: Generated output */}
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.05] shrink-0">
            <span className="text-xs font-medium text-white/50">
              {CONTENT_TYPES.find(t => t.id === selectedType)?.label ?? 'Output'}
            </span>
            {generatedContent && (
              <div className="flex items-center gap-2">
                <button
                  onClick={copy}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] text-white/50 hover:text-white/80 hover:bg-white/[0.05] transition-colors"
                >
                  <Copy size={11} />
                  Copy
                </button>
                <button
                  onClick={exportContent}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] text-white/50 hover:text-white/80 hover:bg-white/[0.05] transition-colors"
                >
                  <Download size={11} />
                  Export
                </button>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-6">
            {generatedContent ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="prose prose-invert prose-sm max-w-none"
              >
                <div className="text-sm text-white/75 leading-relaxed whitespace-pre-wrap">
                  {generatedContent}
                  {isGenerating && (
                    <span className="inline-block w-0.5 h-4 bg-orange-400 ml-0.5 animate-pulse" />
                  )}
                </div>
              </motion.div>
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-center">
                <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-orange-500/20 to-purple-600/20 border border-white/10 flex items-center justify-center mb-4">
                  <Wand2 size={24} className="text-white/30" />
                </div>
                {notice ? (
                  <>
                    <p className="text-sm text-white/45 mb-1">Nothing to generate with</p>
                    <p className="text-xs text-white/30 max-w-sm">{notice}</p>
                  </>
                ) : (
                  <>
                    <p className="text-sm text-white/30 mb-1">Ready to generate</p>
                    <p className="text-xs text-white/20">
                      Select a content type, paste your transcript, and click Generate
                    </p>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
