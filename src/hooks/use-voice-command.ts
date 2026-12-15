import { useState, useEffect, useRef, useCallback } from 'react'

/**
 * Hook fino sobre a Web Speech API (SpeechRecognition/webkitSpeechRecognition).
 * Não executa nada sozinho: apenas captura o áudio do microfone em pt-BR e
 * devolve as frases finais reconhecidas ao callback informado.
 */

export interface VoiceCommandResult {
  /** Frase final reconhecida (pt-BR) */
  transcript: string
  /** Erro da Web Speech API (não-fatal), ex. 'not-allowed' */
  error?: string
}

type SpeechRecognitionCtor = (new () => SpeechRecognitionLike) | undefined

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

interface SpeechRecognitionEventLike {
  resultIndex: number
  results: {
    length: number
    [index: number]: {
      length: number
      [alt: number]: { transcript: string }
      isFinal: boolean
    }
  }
}

const getRecognitionCtor = (): SpeechRecognitionCtor => {
  if (typeof window === 'undefined') return undefined
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return w.SpeechRecognition || w.webkitSpeechRecognition
}

export const isSpeechRecognitionSupported = () => !!getRecognitionCtor()

const ERROR_MESSAGES: Record<string, string> = {
  'not-allowed': 'Acesso ao microfone negado. Autorize o microfone nas permissões do navegador.',
  'service-not-allowed':
    'Acesso ao microfone negado pelo navegador. Autorize o microfone nas permissões.',
  'audio-capture': 'Nenhum microfone encontrado neste dispositivo.',
  network: 'Falha de rede ao usar o reconhecimento de voz. Verifique a conexão.',
  aborted: '',
  'no-speech': 'Nada foi ouvido. Tente falar novamente.',
}

export function useVoiceCommand(onFinalTranscript: (transcript: string) => void): {
  supported: boolean
  listening: boolean
  start: () => void
  stop: () => void
  toggle: () => void
  interimText: string
  errorMsg: string
} {
  const [listening, setListening] = useState(false)
  const [interimText, setInterimText] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const callbackRef = useRef(onFinalTranscript)
  callbackRef.current = onFinalTranscript

  useEffect(() => {
    const Ctor = getRecognitionCtor()
    if (!Ctor) return
    const rec = new Ctor()
    rec.lang = 'pt-BR'
    rec.continuous = true
    rec.interimResults = true
    rec.maxAlternatives = 1

    rec.onresult = (event) => {
      let interim = ''
      let final = ''
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i]
        if (res.isFinal) {
          final += res[0].transcript
        } else {
          interim += res[0].transcript
        }
      }
      setInterimText(interim.trim())
      const trimmed = final.trim()
      if (trimmed) {
        setInterimText('')
        callbackRef.current(trimmed)
      }
    }

    rec.onerror = (event) => {
      const msg = ERROR_MESSAGES[event.error] ?? ''
      if (msg) setErrorMsg(msg)
    }

    rec.onend = () => {
      setListening(false)
      setInterimText('')
    }

    recognitionRef.current = rec
    return () => {
      rec.onresult = null
      rec.onerror = null
      rec.onend = null
      try {
        rec.abort()
      } catch {
        /* ignore */
      }
      recognitionRef.current = null
    }
  }, [])

  const start = useCallback(() => {
    const rec = recognitionRef.current
    if (!rec || listening) return
    setErrorMsg('')
    setInterimText('')
    try {
      rec.start()
      setListening(true)
    } catch {
      // start() lança se já está rodando (corrida de eventos do navegador)
    }
  }, [listening])

  const stop = useCallback(() => {
    const rec = recognitionRef.current
    if (!rec) return
    try {
      rec.stop()
    } catch {
      /* ignore */
    }
    setListening(false)
  }, [])

  const toggle = useCallback(() => {
    if (listening) stop()
    else start()
  }, [listening, start, stop])

  return {
    supported: isSpeechRecognitionSupported(),
    listening,
    start,
    stop,
    toggle,
    interimText,
    errorMsg,
  }
}
