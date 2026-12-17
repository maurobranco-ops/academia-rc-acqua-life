import { useState } from 'react'
import { Mic, MicOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { getStudentPhotoUrl, normalizeName } from '@/lib/studentPhoto'
import { getStudentStatusDisplay } from '@/lib/studentStatus'
import type { ChargeRecord, StudentRecord } from '@/types/database'
import { parseVoiceCommand } from '@/lib/voiceCommandParser'
import type { ParsedVoiceCommand } from '@/lib/voiceCommandParser'
import { useVoiceCommand } from '@/hooks/use-voice-command'

type PayMethod = 'especie' | 'pix' | 'cartao'

export interface VoiceChargeControlProps {
  /** Alunos carregados na tela (a voz casa apenas com eles) */
  students: StudentRecord[]
  /** Cobranças carregadas na tela (para achar a em aberto/vencida do aluno) */
  charges: ChargeRecord[]
  /** Abre o diálogo de quitação já preenchido (o usuário confirma lá dentro) */
  onOpenLiquidar: (chargeId: string, method: PayMethod) => void
  /** Abre o diálogo de nova cobrança já preenchido (o usuário confirma lá dentro) */
  onOpenNovaCobranca: (studentId: string, amount: number, dueDay: number) => void
}

export function VoiceChargeControl({
  students,
  charges,
  onOpenLiquidar,
  onOpenNovaCobranca,
}: VoiceChargeControlProps) {
  const [pendingStudentPick, setPendingStudentPick] = useState<{
    parsed: ParsedVoiceCommand
    matches: StudentRecord[]
  } | null>(null)
  const [feedback, setFeedback] = useState('')

  // Cobrança em aberto/vencida mais antiga do aluno (a voz só aponta; a
  // confirmação é manual). Se houver mais de uma, pega o vencimento mais próximo.
  const findOpenCharge = (studentId: string): ChargeRecord | undefined =>
    charges
      .filter(
        (c) => c.student_id === studentId && (c.status === 'em_aberto' || c.status === 'vencida'),
      )
      .sort((a, b) => ((a.due_date || '') < (b.due_date || '') ? -1 : 1))[0]

  const applyCommand = (parsed: ParsedVoiceCommand, st: StudentRecord) => {
    if (parsed.kind === 'quitar') {
      const charge = findOpenCharge(st.id)
      if (!charge) {
        setFeedback(`${st.name} não tem cobrança em aberto para quitar.`)
        return
      }
      onOpenLiquidar(charge.id, parsed.method || 'pix')
      setFeedback(
        `Pronto para liquidar ${st.name}${parsed.method ? ` via ${parsed.method}` : ''}. Confirme no diálogo.`,
      )
      return
    }
    if (parsed.kind === 'cobranca') {
      // amount 0 = não entendido/omitido: o diálogo preenche pela mensalidade do aluno.
      // dueDay 0 = não falado: o diálogo usa o due_day do cadastro.
      onOpenNovaCobranca(
        st.id,
        parsed.amountCents ? parsed.amountCents / 100 : 0,
        parsed.dueDay ?? 0,
      )
      setFeedback(`Nova cobrança para ${st.name} preenchida. Revise e confirme no diálogo.`)
    }
  }

  const handleTranscript = (transcript: string) => {
    const parsed = parseVoiceCommand(transcript)
    setPendingStudentPick(null)

    if (parsed.kind === 'desconhecido') {
      setFeedback(parsed.reason || 'Comando não reconhecido.')
      return
    }
    if (!parsed.name) {
      setFeedback('Não entendi o nome do aluno. Tente de novo dizendo o nome completo.')
      return
    }
    // A voz só casa com alunos ATIVOS carregados na tela (inativo/isento fora;
    // isento não paga — quitação não se aplica).
    const eligible = students.filter((s) => getStudentStatusDisplay(s).key === 'ativo')
    const norm = normalizeName(parsed.name)
    const exact = eligible.filter((s) => normalizeName(s.name) === norm)
    const matches =
      exact.length > 0 ? exact : eligible.filter((s) => normalizeName(s.name).includes(norm))

    if (matches.length === 0) {
      setFeedback(`Nenhum aluno encontrado com o nome "${parsed.name}". Escolha na lista da tela.`)
      return
    }
    if (matches.length > 1) {
      setPendingStudentPick({ parsed, matches })
      setFeedback(
        `Encontrei ${matches.length} alunos com nome parecido a "${parsed.name}" — escolha na lista.`,
      )
      return
    }
    applyCommand(parsed, matches[0])
  }

  const chooseFromList = (st: StudentRecord) => {
    if (!pendingStudentPick) return
    applyCommand(pendingStudentPick.parsed, st)
    setPendingStudentPick(null)
  }

  const { supported, listening, toggle, interimText, errorMsg } = useVoiceCommand(handleTranscript)

  const voiceStatusText = errorMsg || feedback || (listening ? 'Fale o comando…' : '')

  if (!supported) {
    return (
      <div className="flex flex-col gap-1">
        <Button
          type="button"
          variant="outline"
          disabled
          aria-label="Reconhecimento de voz não suportado neste navegador"
          className="h-10 px-4 rounded-xl text-xs font-semibold text-slate-500 border-[#E0E4EA] flex items-center gap-2"
        >
          <MicOff className="w-4 h-4" />
          Voz indisponível
        </Button>
        <span className="text-[10px] text-[#6C757D]">
          Reconhecimento de voz não suportado neste navegador. Use Chrome ou Edge.
        </span>
      </div>
    )
  }

  return (
    <div className="flex flex-col items-start gap-1.5">
      <div className="flex items-center gap-2">
        <Button
          type="button"
          onClick={toggle}
          aria-label={listening ? 'Parar de ouvir o comando de voz' : 'Falar comando de voz'}
          aria-pressed={listening}
          className={`h-10 px-4 rounded-xl text-xs font-bold flex items-center gap-2 shadow-md transition ${
            listening
              ? 'bg-rose-600 hover:bg-rose-700 text-white animate-pulse motion-reduce:animate-none'
              : 'bg-[#0F1B3D] hover:bg-[#1E2A3A] text-white'
          }`}
        >
          <Mic className="w-4 h-4" />
          {listening ? 'Gravando…' : 'Comando de voz'}
        </Button>
        {listening && (
          <span className="text-xs italic text-[#6C757D] max-w-[220px] truncate" aria-hidden="true">
            {interimText || 'ouvindo…'}
          </span>
        )}
      </div>
      {/* Quando ocioso (sem erro/feedback), não renderiza nada: mantém os botões
          na MESMA altura/linha do título do cabeçalho da página */}
      {voiceStatusText && (
        <p role="status" className="text-xs text-[#6C757D] min-h-[16px] max-w-[420px]">
          {voiceStatusText}
        </p>
      )}

      {/* Escolha do aluno quando o nome falado é ambíguo (nunca seleciona sozinho) */}
      <Dialog
        open={!!pendingStudentPick}
        onOpenChange={(open) => {
          if (!open) {
            setPendingStudentPick(null)
            setFeedback('')
          }
        }}
      >
        <DialogContent className="sm:max-w-[420px] bg-white rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-[#0F1B3D]">
              {pendingStudentPick?.parsed.kind === 'quitar'
                ? 'Quitar qual aluno?'
                : 'Gerar cobrança para qual aluno?'}
            </DialogTitle>
            <DialogDescription className="text-xs text-[#6C757D]">
              Encontrei mais de um aluno com nome parecido a "{pendingStudentPick?.parsed.name}".
              Escolha o certo na lista:
            </DialogDescription>
          </DialogHeader>
          <div
            role="list"
            className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl"
          >
            {(pendingStudentPick?.matches ?? []).map((st) => (
              <button
                key={st.id}
                type="button"
                role="listitem"
                onClick={() => chooseFromList(st)}
                className="w-full text-left px-3 py-2 hover:bg-[#F5F7FA] flex items-center gap-2.5 transition"
                aria-label={`Selecionar ${st.name}`}
              >
                <Avatar className="w-7 h-7 bg-slate-100 shrink-0">
                  {getStudentPhotoUrl(st) ? (
                    <AvatarImage src={getStudentPhotoUrl(st)!} alt="" className="object-cover" />
                  ) : null}
                  <AvatarFallback className="text-[10px] bg-[#0F1B3D] text-white font-bold">
                    {st.name.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#0F1B3D] truncate">{st.name}</p>
                  <p className="text-[10px] text-slate-500 truncate">
                    {getStudentStatusDisplay(st).label}
                    {st.cpf ? ` • CPF: ${st.cpf}` : ''}
                    {st.guardian_name ? ` • Resp: ${st.guardian_name}` : ''}
                  </p>
                </div>
              </button>
            ))}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingStudentPick(null)}>
              Cancelar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
