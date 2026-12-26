import { useState, useRef, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X, Send, Bot, Sparkles, BookOpen, FileText, Mic2, Zap, RotateCcw } from 'lucide-react'
import { useAppStore } from '../../stores/appStore'
import { cn } from '../../lib/utils'

interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
  type?: 'scripture' | 'sermon' | 'content' | 'help'
}

const QUICK_ACTIONS = [
  { icon: BookOpen, label: 'Find Scripture', prompt: 'Find scriptures about hope and faith', color: 'text-purple-400' },
  { icon: FileText, label: 'Talk Summary', prompt: 'Summarize the sermon transcript', color: 'text-blue-400' },
  { icon: Sparkles, label: 'Social Post', prompt: 'Create a social media post from today\'s sermon', color: 'text-orange-400' },
  { icon: Zap, label: 'Prayer Points', prompt: 'Extract prayer points from the sermon', color: 'text-emerald-400' },
]

/**
 * What the assistant says until a language model is reachable.
 *
 * Transcription and scripture detection are real and local. Prose generation
 * is not available: the backend's Ollama URL points at localhost and is set
 * only in the local development stack.
 */
const NO_MODEL_REPLY = [
  'No language model is connected, so I cannot answer this yet.',
  '',
  'What works today without one: speech is transcribed on this machine by whisper, and scripture references spoken aloud are detected and can be sent to preview.',
  '',
  'Summaries, prayer points and social posts need a language model, which is not deployed yet.',
].join('\n')

export function AIAssistantPanel() {
  const { toggleAiPanel } = useAppStore()
  const [messages, setMessages] = useState<Message[]>(INITIAL_MESSAGES)
  const [input, setInput] = useState('')
  const [isTyping, setIsTyping] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const sendMessage = async (content: string) => {
    if (!content.trim()) return

    const userMsg: Message = {
      id: `msg-${Date.now()}`,
      role: 'user',
      content: content.trim(),
      timestamp: new Date(),
    }

    setMessages(prev => [...prev, userMsg])
    setInput('')
    setIsTyping(true)

    // No model is connected, so say so rather than answer as though one were.
    // There was a 1200ms pause here imitating thought, after which a canned
    // reply came back — invented sermon summaries, invented prayer points for
    // "those facing trials in our congregation", a ready-made social post.
    // Nothing distinguished it from real output.
    const response = NO_MODEL_REPLY
    const assistantMsg: Message = {
      id: `msg-${Date.now() + 1}`,
      role: 'assistant',
      content: response,
      timestamp: new Date(),
    }

    setMessages(prev => [...prev, assistantMsg])
    setIsTyping(false)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage(input)
    }
  }

  return (
    <motion.div
      initial={{ x: 320, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: 320, opacity: 0 }}
      transition={{ type: 'spring', stiffness: 300, damping: 30 }}
      className="w-80 shrink-0 flex flex-col border-l border-white/[0.06] bg-chrome"
    >
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b border-white/[0.06]">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-orange-500 to-purple-600 flex items-center justify-center">
            <Bot size={14} className="text-white" />
          </div>
          <div>
            <div className="text-sm font-semibold text-white/90">GloryCast AI</div>
            <div className="text-[10px] text-orange-400">Production Intelligence</div>
          </div>
        </div>
        <button
          onClick={toggleAiPanel}
          className="w-6 h-6 rounded-md flex items-center justify-center text-white/30 hover:text-white hover:bg-white/10 transition-colors"
        >
          <X size={14} />
        </button>
      </div>

      {/* Quick actions */}
      <div className="p-3 border-b border-white/[0.05]">
        <div className="grid grid-cols-2 gap-1.5">
          {QUICK_ACTIONS.map(({ icon: Icon, label, prompt, color }) => (
            <button
              key={label}
              onClick={() => sendMessage(prompt)}
              className="flex items-center gap-2 p-2 rounded-lg bg-white/[0.03] border border-white/[0.06] hover:bg-white/[0.06] hover:border-white/10 transition-all text-left"
            >
              <Icon size={12} className={color} />
              <span className="text-[11px] text-white/60">{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        <AnimatePresence>
          {messages.map(msg => (
            <motion.div
              key={msg.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className={cn('flex', msg.role === 'user' ? 'justify-end' : 'justify-start')}
            >
              {msg.role === 'assistant' && (
                <div className="w-6 h-6 rounded-full bg-gradient-to-br from-orange-500 to-purple-600 flex items-center justify-center mr-2 mt-0.5 shrink-0">
                  <Bot size={11} className="text-white" />
                </div>
              )}
              <div className={cn(
                'max-w-[85%] rounded-xl p-3 text-xs leading-relaxed',
                msg.role === 'user'
                  ? 'bg-purple-600/25 border border-purple-500/30 text-white/85'
                  : 'bg-white/[0.04] border border-white/[0.07] text-white/75',
              )}>
                {msg.content}
                <div className="text-[9px] text-white/25 mt-1.5 font-mono">
                  {formatTime(msg.timestamp)}
                </div>
              </div>
            </motion.div>
          ))}

          {isTyping && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex items-center gap-2"
            >
              <div className="w-6 h-6 rounded-full bg-gradient-to-br from-orange-500 to-purple-600 flex items-center justify-center shrink-0">
                <Bot size={11} className="text-white" />
              </div>
              <div className="flex items-center gap-1 px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.07]">
                {[0, 1, 2].map(i => (
                  <motion.div
                    key={i}
                    animate={{ y: [-2, 2, -2] }}
                    transition={{ repeat: Infinity, duration: 0.8, delay: i * 0.15 }}
                    className="w-1.5 h-1.5 rounded-full bg-orange-400"
                  />
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="p-3 border-t border-white/[0.06]">
        <div className="flex items-end gap-2">
          <div className="flex-1 relative">
            <textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask GloryCast AI..."
              rows={1}
              className="w-full px-3 py-2 rounded-xl bg-white/[0.04] border border-white/[0.08] text-xs text-white/80 placeholder:text-white/25 outline-none focus:border-orange-500/40 resize-none transition-colors"
              style={{ minHeight: '36px', maxHeight: '120px' }}
              onInput={e => {
                const el = e.currentTarget
                el.style.height = 'auto'
                el.style.height = `${el.scrollHeight}px`
              }}
            />
          </div>
          <button
            onClick={() => sendMessage(input)}
            disabled={!input.trim() || isTyping}
            className="w-9 h-9 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-40 disabled:cursor-not-allowed text-white flex items-center justify-center transition-colors shrink-0"
          >
            <Send size={14} />
          </button>
        </div>
      </div>
    </motion.div>
  )
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
}


const INITIAL_MESSAGES: Message[] = [
  {
    id: 'welcome',
    role: 'assistant',
    content: "Scripture detection is running: speech is transcribed on this machine and references spoken aloud are picked up automatically. Content generation needs a language model, which is not connected yet.",
    timestamp: new Date(),
  },
]
