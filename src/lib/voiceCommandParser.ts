import { normalizeName } from '@/lib/studentPhoto'

/**
 * Parser de comandos de voz (pt-BR natural) para a tela /cobrancas.
 * NÃO executa nada: apenas interpreta o texto reconhecido e devolve
 * os campos para preencher os diálogos (o usuário confirma tudo).
 */

export type VoiceActionKind = 'quitar' | 'cobranca' | 'desconhecido'

export interface ParsedVoiceCommand {
  kind: VoiceActionKind
  /** Texto reconhecido, para exibir na UI como "o que foi ouvido" */
  transcript: string
  /** Nome do aluno falado (pode ter variações) */
  name?: string
  /** Forma de pagamento falada: especie | pix | cartao */
  method?: 'especie' | 'pix' | 'cartao'
  /** Valor falado, em centavos (110 -> 11000) para evitar erro de float */
  amountCents?: number
  /** Dia do vencimento falado (1-31) */
  dueDay?: number
  /** Motivo do desconhecido, para feedback */
  reason?: string
}

const METHOD_PATTERNS: Array<{ re: RegExp; method: 'especie' | 'pix' | 'cartao' }> = [
  { re: /\besp[eé]cie\b|\bdinheiro\b|\bem cash\b/, method: 'especie' },
  { re: /\bpix\b|\bpequix\b|\bpics\b|\bpique\b/, method: 'pix' },
  { re: /\bcart[aã]o\b|\bcr[eé]dito\b|\bd[eé]bito\b/, method: 'cartao' },
]

const UNITS: Record<string, number> = {
  zero: 0,
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  catorze: 14,
  quatorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
  dezanove: 19,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  setenta: 70,
  oitenta: 80,
  noventa: 90,
  cem: 100,
  cento: 100,
  duzentos: 200,
  duzentas: 200,
  trezentos: 300,
  trezentas: 300,
  quatrocentos: 400,
  quatrocentas: 400,
  quinhentos: 500,
  quinhentas: 500,
  seiscentos: 600,
  seiscentas: 600,
  setecentos: 700,
  setecentas: 700,
  oitocentos: 800,
  oitocentas: 800,
  novecentos: 900,
  novecentas: 900,
  mil: 1000,
}

// "vinte e cinco" → 25; "cento e dez" → 110; "dois mil" → 2000;
// "cem reais" → 100; "mil e cem" → 1100.
export function parseSpokenNumber(words: string): number | null {
  const norm = normalizeName(words)
    .replace(/\b(reais|real|pila|pila[s]?|contos)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!norm) return null

  let total = 0
  let current = 0
  let sawWord = false
  const tokens = norm.split(' ').filter(Boolean)

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (/^\d+$/.test(tok)) {
      current += parseInt(tok, 10)
      sawWord = true
      continue
    }
    const val = UNITS[tok]
    if (val === undefined) {
      // Palavra que não é número encerra o número corrente (permite
      // "cento e dez" seguido de outros termos da frase, como nomes).
      if (sawWord) break
      continue
    }
    sawWord = true
    if (val === 1000) {
      current = (current || 1) * 1000
      total += current
      current = 0
    } else {
      current += val
    }
  }
  total += current
  return sawWord && total > 0 ? total : null
}

// "quitar Maria" / "quitar para a Maria" / "quitou a Maria"
const QUITAR_RE = /\b(quitar|quita|quitar?|quitou|liquidar|recebi)\b/i
const GERAR_RE = /\b(gerar|nova cobran|criar cobran|emitir|cobran[aç]a para|nova fatura)\b/i

export function parseVoiceCommand(transcript: string): ParsedVoiceCommand {
  const text = normalizeName(transcript) // minúsculas, sem acentos
  const t = ' ' + text + ' '

  // --- Quitação: "quitar Maria, pix" ---
  const quitMatch = t.match(QUITAR_RE)
  const genMatch = t.match(GERAR_RE)
  const restOf = (m: RegExpMatchArray) => t.slice((m.index ?? 0) + m[0].length)

  if (quitMatch && (!genMatch || (quitMatch.index ?? 0) < (genMatch.index ?? 0))) {
    const after = restOf(quitMatch)
    // Procura a forma de pagamento em qualquer lugar da frase
    let method: ParsedVoiceCommand['method']
    for (const p of METHOD_PATTERNS) {
      if (p.re.test(text)) {
        method = p.method
        break
      }
    }
    // Nome: texto após "quitar" até a forma de pagamento (se houver) ou o fim
    let namePart = after
    if (method) {
      const all = [
        /\b(esp[eé]cie|dinheiro)\b/,
        /\b(pix|pequix|pics|pique)\b/,
        /\b(cart[aã]o|cr[eé]dito|d[eé]bito)\b/,
      ]
      for (const re of all) {
        const m = after.match(re)
        if (m && m.index !== undefined) {
          namePart = after.slice(0, m.index)
          break
        }
      }
    }
    namePart = namePart
      .replace(/^(para|pro|a|o)\s+(a|o)?\s*/, '')
      .replace(/\b(de|do|da)\s+de\s+/g, ' ')
      .replace(/\b(de|do|da)\s+/g, ' ')
      .replace(/[\s,]+$/, '')
      .trim()
    return {
      kind: 'quitar',
      transcript,
      name: namePart || undefined,
      method: method || undefined,
    }
  }

  // --- Nova cobrança: "gerar cobrança Maria, cento e dez, vencimento dia 10" ---
  if (genMatch) {
    const after = restOf(genMatch)
    // Valor: número por extenso ou dígito, antes de "vencimento"
    let amountCents: number | undefined
    let dueDay: number | undefined
    let namePart = after

    const vencMatch = after.match(/vencimento\s+(?:dia\s+)?([\w\s]+?)(?:\s*vencimento|\s*$)/)
    if (vencMatch) {
      const dayPart = vencMatch[1].trim()
      const dayNum = dayPart.match(/^\d{1,2}$/) ? parseInt(dayPart, 10) : parseSpokenNumber(dayPart)
      if (dayNum && dayNum >= 1 && dayNum <= 31) dueDay = dayNum
      namePart = after.slice(0, vencMatch.index).trim()
    }

    // Valor: primeiro número na parte do nome (antes de "vencimento")
    // Ex.: "Maria, cento e dez" → procura "cento e dez" ou "110" após a vírgula
    const commaIdx = namePart.indexOf(',')
    let amountPart = ''
    if (commaIdx >= 0) {
      amountPart = namePart.slice(commaIdx + 1)
      namePart = namePart.slice(0, commaIdx)
    }
    if (amountPart) {
      const digits = amountPart.match(/\d+([.,]\d{1,2})?/)
      if (digits) {
        amountCents = Math.round(parseFloat(digits[0].replace(',', '.')) * 100)
      } else {
        const spoken = parseSpokenNumber(amountPart)
        if (spoken) amountCents = spoken * 100
      }
    }

    namePart = namePart
      .replace(/^(para|pro|a|o)\s+(a|o)?\s*/, ' ')
      .replace(/\b(de|do|da)\s+/g, ' ')
      .replace(/[\s,]+$/, '')
      .trim()

    return {
      kind: 'cobranca',
      transcript,
      name: namePart || undefined,
      amountCents: amountCents !== undefined && amountCents > 0 ? amountCents : undefined,
      dueDay,
    }
  }

  return {
    kind: 'desconhecido',
    transcript,
    reason:
      'Não entendi. Diga "quitar <nome>, <forma>" ou "gerar cobrança para <nome>, <valor>, vencimento dia <n>".',
  }
}
