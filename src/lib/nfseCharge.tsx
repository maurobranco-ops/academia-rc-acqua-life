import { AlertTriangle, Loader2, ReceiptText, RotateCcw, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { ChargeRecord } from '@/types/database'
import { formatDateBROrEmpty } from '@/lib/dates'
import { academyService } from '@/services/academy'
import { getErrorMessage } from '@/lib/pocketbase/errors'

// ============================================================
// NFS-e helpers COMPARTILHADOS entre /cobrancas (Charges.tsx) e a aba
// "Cobranças & Pagamentos" de /alunos/:id (StudentDetail.tsx) — extraídos
// para não duplicar a regra de elegibilidade nem a chamada de reemissão.
// ============================================================

// Badge de status da NFS-e de uma cobrança QUITADA (campos gravados pelo hook
// nfse_emit.js na quitação/reemissão). nfse_status vazio = cobrança antiga
// sem nota: não exibe nada. Cobrança não quitada: nada.
export const NfseStatusBadge = ({ charge }: { charge: ChargeRecord }) => {
  if (charge.status !== 'paga' || !charge.nfse_status) return null

  if (charge.nfse_status === 'nao_solicitada') {
    return (
      <Badge className="bg-slate-100 text-slate-600 border-slate-200 text-[10px] flex items-center gap-1">
        <ReceiptText className="w-3 h-3 text-slate-400 shrink-0" />
        NFS-e não solicitada
      </Badge>
    )
  }

  if (charge.nfse_status === 'emitida') {
    const dataEmissao = formatDateBROrEmpty(charge.nfse_data_emissao)
    const notaNumero = charge.nfse_number
      ? `NFS-e nº ${charge.nfse_number} emitida`
      : 'NFS-e emitida'
    return (
      <Badge
        title={
          charge.nfse_codigo_verificador
            ? `Código verificador: ${charge.nfse_codigo_verificador}`
            : undefined
        }
        className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px] flex items-center gap-1"
      >
        <ReceiptText className="w-3 h-3 text-emerald-600 shrink-0" />
        {dataEmissao ? `${notaNumero} em ${dataEmissao}` : notaNumero}
      </Badge>
    )
  }

  // pendente / pendente_credenciais / enviando / erro: nota ainda não saiu
  const isErro = charge.nfse_status === 'erro'
  const erroText = charge.nfse_erro || charge.nfse_message || ''
  return (
    <Badge
      title={
        erroText ||
        'A emissão da nota ainda não foi concluída. Use "Reemitir NFS-e" para tentar novamente.'
      }
      className={
        isErro
          ? 'bg-rose-50 text-rose-700 border-rose-200 text-[10px] flex items-center gap-1'
          : 'bg-amber-50 text-amber-700 border-amber-200 text-[10px] flex items-center gap-1'
      }
    >
      <AlertTriangle
        className={`w-3 h-3 shrink-0 ${isErro ? 'text-rose-600' : 'text-amber-600'}`}
      />
      NFS-e pendente de emissão
    </Badge>
  )
}

// Regra de ELEGIBILIDADE da reemissão — a mesma usada em /cobrancas: cobrança
// quitada com valor > 0 cuja nota ficou pendente/erro (ou não foi solicitada
// na quitação em espécie). NUNCA elegível: cancelada (status ≠ paga) ou
// valor zero — a coluna Ações continua mostrando "—" nesses casos.
export const canReemitirNfse = (charge: ChargeRecord): boolean =>
  charge.status === 'paga' &&
  charge.amount > 0 &&
  (charge.nfse_status === 'pendente' ||
    charge.nfse_status === 'erro' ||
    charge.nfse_status === 'nao_solicitada')

// Reemite a NFS-e via POST /backend/v1/nfse/reemitir/{id} (hook nfse_emit.js)
// e dá o MESMO feedback do /cobrancas (toast de sucesso/erro). A rota sempre
// responde HTTP 200: o resultado vem em success/message, não como exceção.
// `onDone` é chamado em TODOS os caminhos (recarregar a lista/atualizar badge).
export const reemitirNfseComFeedback = async (
  charge: ChargeRecord,
  opts: {
    toast: (t: { title: string; description?: string; variant?: 'default' | 'destructive' }) => void
    onDone?: () => void
  },
): Promise<void> => {
  try {
    const res = await academyService.reemitirNfse(charge.id)
    if (res.success) {
      opts.toast({
        title: 'NFS-e emitida!',
        description: res.message || 'A nota fiscal foi emitida com sucesso.',
      })
    } else {
      opts.toast({
        title: 'Não foi possível emitir a NFS-e',
        description: res.message || 'Tente novamente em instantes.',
        variant: 'destructive',
      })
    }
  } catch (err: unknown) {
    opts.toast({
      title: 'Erro ao reemitir a NFS-e',
      description: getErrorMessage(err),
      variant: 'destructive',
    })
  } finally {
    opts.onDone?.()
  }
}
