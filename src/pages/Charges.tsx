import React, { useState, useEffect, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Plus,
  RotateCcw,
  CheckCircle2,
  Loader2,
  Users,
  Sparkles,
  Search,
  X,
  Ban,
  AlertTriangle,
  PhoneOff,
  MessageCircle,
  FileText,
  ReceiptText,
} from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { getStudentPhotoUrl, normalizeName } from '@/lib/studentPhoto'
import { getStudentStatusDisplay } from '@/lib/studentStatus'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { academyService } from '@/services/academy'
import { getErrorMessage, translateBackendMessage } from '@/lib/pocketbase/errors'
import { useRealtime } from '@/hooks/use-realtime'
import type { ChargeRecord, StudentRecord, PlanRecord } from '@/types/database'
import { useToast } from '@/hooks/use-toast'
import { calculateStudentCharge, getFamilyStudents } from '@/lib/familyRules'
import { sendChargeWhatsApp, formatWhatsAppSentStamp } from '@/lib/whatsappCharge'
import { formatDateBR, formatDateBROrEmpty, readDateParts } from '@/lib/dates'
import { VoiceChargeControl } from '@/components/VoiceChargeControl'

// Vencimento default do diálogo sem aluno selecionado: hoje + 5 dias
// (data local, sem o deslocamento de fuso do toISOString).
// Badge de status da NFS-e de uma cobrança QUITADA (campos gravados pelo hook
// nfse_emit.js na quitação/reemissão). nfse_status vazio = cobrança antiga
// sem nota: não exibe nada. Cobrança não quitada: nada.
const NfseStatusBadge = ({ charge }: { charge: ChargeRecord }) => {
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

const defaultDueDate = () => {
  const d = new Date()
  d.setDate(d.getDate() + 5)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// Vencimento do aluno pelo due_day do cadastro: dia do mês corrente;
// se o dia já passou, usa o mês seguinte (mensalidade seguinte).
// O vencimento NO dia due_day ainda conta como mês corrente (em dia até o fim do dia).
const dueDateFromStudent = (dueDay?: number) => {
  if (!dueDay || dueDay < 1 || dueDay > 31) return defaultDueDate()
  const today = new Date()
  let year = today.getFullYear()
  let month = today.getMonth()
  if (today.getDate() > dueDay) {
    month += 1
    if (month > 11) {
      month = 0
      year += 1
    }
  }
  // Clamp para o último dia do mês (ex.: due_day 31 em fev vira 28/29)
  const lastDay = new Date(year, month + 1, 0).getDate()
  const day = Math.min(dueDay, lastDay)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${year}-${pad(month + 1)}-${pad(day)}`
}

export default function Charges() {
  const [searchParams] = useSearchParams()
  const { toast } = useToast()

  const [charges, setCharges] = useState<ChargeRecord[]>([])
  const [students, setStudents] = useState<StudentRecord[]>([])
  const [plans, setPlans] = useState<PlanRecord[]>([])
  const [loading, setLoading] = useState(true)

  // Status Tabs
  const [statusTab, setStatusTab] = useState<'em_aberto' | 'paga' | 'vencida' | 'cancelada'>(
    'em_aberto',
  )

  // Confetti effect trigger
  const [showConfetti, setShowConfetti] = useState(false)

  // Modal State
  const [newModalOpen, setNewModalOpen] = useState(false)
  const [formStudentId, setFormStudentId] = useState('')
  const [studentSearchQuery, setStudentSearchQuery] = useState('')
  const [formDescription, setFormDescription] = useState('Mensalidade de Natação')
  const [formAmount, setFormAmount] = useState('110')
  const [formDiscountAmount, setFormDiscountAmount] = useState('0')
  const [formDueDate, setFormDueDate] = useState(defaultDueDate)
  const [formMethod, setFormMethod] = useState<'pix' | 'cartao' | 'boleto'>('pix')
  const [isFamilyCharge, setIsFamilyCharge] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // Liquidate modal state (para escolher data de pagamento e checar desconto em dia)
  const [payModalOpen, setPayModalOpen] = useState(false)
  const [selectedChargeToPay, setSelectedChargeToPay] = useState<ChargeRecord | null>(null)
  const [payDate, setPayDate] = useState(() => new Date().toISOString().substring(0, 10))
  const [payMethod, setPayMethod] = useState<'especie' | 'pix' | 'cartao' | ''>('')
  const [liquidating, setLiquidating] = useState(false)
  // NFS-e no diálogo de quitação: só perguntado quando a forma é espécie
  // (a automação emite sozinha para Pix/Cartão). Padrão: Não.
  const [payEmitNfse, setPayEmitNfse] = useState<'nao' | 'sim'>('nao')
  const [reemittingNfseId, setReemittingNfseId] = useState<string | null>(null)
  const [consultingNfseId, setConsultingNfseId] = useState<string | null>(null)

  // Cancel charge modal state
  const [cancelModalOpen, setCancelModalOpen] = useState(false)
  const [selectedChargeToCancel, setSelectedChargeToCancel] = useState<ChargeRecord | null>(null)
  const [cancelling, setCancelling] = useState(false)

  // Envio da cobrança via click-to-chat do WhatsApp (registro do envio no clique)
  const [sendingWaId, setSendingWaId] = useState<string | null>(null)
  const [settingsMap, setSettingsMap] = useState<Record<string, string>>({})

  // Busca local da página (autocompletar de cobranças). INDEPENDENTE do
  // `studentSearchQuery` (que é do diálogo "Emitir Nova Cobrança") e do input
  // global de alunos do header (Layout.tsx) — a mudança é local em /cobrancas.
  const [chargeSearchQuery, setChargeSearchQuery] = useState('')
  const [chargeSuggestionsOpen, setChargeSuggestionsOpen] = useState(false)
  const [highlightedChargeId, setHighlightedChargeId] = useState<string | null>(null)
  const chargeSearchRef = useRef<HTMLDivElement | null>(null)
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({})

  // Fecha o dropdown da busca local ao clicar fora dele.
  useEffect(() => {
    if (!chargeSuggestionsOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (chargeSearchRef.current && !chargeSearchRef.current.contains(e.target as Node)) {
        setChargeSuggestionsOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [chargeSuggestionsOpen])

  const loadData = async () => {
    try {
      const [cData, sData, pData, stData] = await Promise.all([
        academyService.getCharges(),
        academyService.getStudents(),
        academyService.getPlans(),
        academyService.getSettings(),
      ])
      setCharges(cData)
      setStudents(sData)
      setPlans(pData)
      setSettingsMap(stData)
    } catch (err) {
      console.error(err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [])

  // Real-time synchronization for instant status changes
  useRealtime<ChargeRecord>('charges', (data) => {
    loadData()
    if (data.action === 'update' && data.record.status === 'paga') {
      triggerConfetti()
      toast({
        title: 'Pagamento Confirmado!',
        description: `A cobrança "${data.record.description}" foi liquidada com sucesso.`,
      })
    }
  })

  // Pre-fill from query params (e.g. from student detail or dashboard shortcut)
  useEffect(() => {
    if (searchParams.get('novo') === '1') {
      const alunoParam = searchParams.get('aluno')
      if (alunoParam) setFormStudentId(alunoParam)
      setNewModalOpen(true)
    }
  }, [searchParams])

  const triggerConfetti = () => {
    setShowConfetti(true)
    setTimeout(() => setShowConfetti(false), 2500)
  }

  // Defaults do aluno selecionado: valor cheio, desconto família e
  // Vencimento = due_day do cadastro (mês corrente ou seguinte, se já passou).
  // O campo Vencimento continua editável depois do prefill.
  const applyStudentDefaults = (st: StudentRecord) => {
    const calc = calculateStudentCharge(st, plans, students)
    const pl = plans.find((p) => p.id === st.plan_id)
    // Valor CHEIO da mensalidade (padrão da automação cobrancas.js:
    // amount = valor cheio + discount_amount). O desconto família entra
    // apenas no campo próprio e no total exibido.
    setFormAmount(String(calc.baseAmount))
    setFormDiscountAmount(String(calc.discountAmount))
    setIsFamilyCharge(calc.isFamilyPlan)
    setFormDescription(`Mensalidade — ${pl?.name || (calc.isFamilyPlan ? 'Família' : 'Integral')}`)
    setFormDueDate(dueDateFromStudent(st.due_day))
  }

  // Auto-fill when student changes
  const handleStudentChange = (stId: string) => {
    setFormStudentId(stId)
    setStudentSearchQuery('')
    const st = students.find((s) => s.id === stId)
    if (st) applyStudentDefaults(st)
  }

  // Atalho "Nova Cobrança" vindo do detalhe do aluno (?novo=1&aluno=...):
  // a lista de alunos chega async, então os defaults são aplicados assim que
  // o aluno existir em `students`. O ref garante que roda uma vez por aluno
  // (não sobrescreve edições manuais em reloads do realtime).
  const appliedStudentDefaultsRef = useRef('')
  useEffect(() => {
    if (!formStudentId || students.length === 0) return
    if (appliedStudentDefaultsRef.current === formStudentId) return
    const st = students.find((s) => s.id === formStudentId)
    if (!st) return
    appliedStudentDefaultsRef.current = formStudentId
    applyStudentDefaults(st)
  }, [formStudentId, students])
  // eslint-disable-next-line react-hooks/exhaustive-deps

  // Total ao vivo do diálogo "Emitir Nova Cobrança": Valor a Cobrar − Desconto.
  // O desconto família subtrai do valor cheio (igual à automação cobrancas.js).
  const newChargeTotal = Math.max(0, Number(formAmount || 0) - (Number(formDiscountAmount) || 0))

  const handleClearSelectedStudent = () => {
    setFormStudentId('')
    setStudentSearchQuery('')
    setIsFamilyCharge(false)
    setFormDiscountAmount('0')
    setFormDueDate(defaultDueDate())
  }

  // Filter students for modal search
  const filteredModalStudents = useMemo(() => {
    const raw = studentSearchQuery.trim()
    if (!raw) return students.slice(0, 10)
    const norm = normalizeName(raw)
    const rawLower = raw.toLowerCase()
    return students
      .filter((s) => {
        const normName = normalizeName(s.name)
        const matchName = normName.includes(norm)
        const matchCpf = s.cpf ? s.cpf.replace(/\D/g, '').includes(raw.replace(/\D/g, '')) : false
        const matchEmail = s.email ? s.email.toLowerCase().includes(rawLower) : false
        const matchGuardian = s.guardian_name
          ? normalizeName(s.guardian_name).includes(norm)
          : false
        return matchName || matchCpf || matchEmail || matchGuardian
      })
      .slice(0, 8)
  }, [students, studentSearchQuery])

  // Selected student object for modal display
  const selectedModalStudent = useMemo(() => {
    return students.find((s) => s.id === formStudentId) || null
  }, [students, formStudentId])

  const handleCreateCharge = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!formStudentId || !formDescription || !formAmount || !formDueDate) {
      toast({
        title: 'Campos obrigatórios',
        description: 'Preencha todos os dados da cobrança.',
        variant: 'destructive',
      })
      return
    }

    setSubmitting(true)
    try {
      const discountValue = Number(formDiscountAmount) || 0
      const amountValue = Math.max(0, Number(formAmount) || 0)
      // Padrão da automação (cobrancas.js): amount = valor CHEIO da
      // mensalidade + discount_amount com o desconto família — nunca o valor
      // já líquido. updateChargeStatus interpreta amount cheio + desconto:
      // pago até o vencimento liquida em amount − discount; atrasado, em cheio.
      if (discountValue > amountValue) {
        toast({
          title: 'Desconto maior que o valor',
          description: 'O desconto não pode ser maior que o valor a cobrar.',
          variant: 'destructive',
        })
        return
      }
      const created = await academyService.createCharge({
        student_id: formStudentId,
        description: formDescription,
        amount: amountValue,
        discount_amount: discountValue,
        due_date: `${formDueDate} 00:00:00.000Z`,
        status: 'em_aberto',
        payment_method: formMethod,
      })

      toast({
        title: 'Cobrança Gerada com Sucesso!',
        description:
          'Cobrança cadastrada. Use o botão "Cobrar no WhatsApp" para abrir a conversa com o responsável.',
      })
      setNewModalOpen(false)
      loadData()
    } catch (err: unknown) {
      const msg = getErrorMessage(err)
      toast({
        title: 'Erro ao emitir cobrança',
        description: msg,
        variant: 'destructive',
      })
    } finally {
      setSubmitting(false)
    }
  }

  const handleOpenPayModal = (charge: ChargeRecord) => {
    setSelectedChargeToPay(charge)
    setPayDate(new Date().toISOString().substring(0, 10))
    setPayMethod('')
    setPayEmitNfse('nao')
    setPayModalOpen(true)
  }

  // Comando de voz "quitar <nome>, <forma>": abre o MESMO diálogo de
  // quitação, já com a forma de pagamento preenchida. Data = hoje (default
  // do diálogo) e nada é liquidado sem o clique em "Confirmar Liquidação".
  const handleOpenPayModalWithMethod = (chargeId: string, method: 'especie' | 'pix' | 'cartao') => {
    const charge = charges.find((c) => c.id === chargeId)
    if (!charge) return
    setSelectedChargeToPay(charge)
    setPayDate(new Date().toISOString().substring(0, 10))
    setPayMethod(method)
    setPayEmitNfse('nao')
    setPayModalOpen(true)
  }

  // Comando de voz "gerar cobrança <nome>, <valor>, vencimento dia <n>":
  // preenche o MESMO diálogo "Emitir Nova Cobrança". O ref de defaults é
  // usado (o aluno falou foi escolhido: o prefill automático por query param
  // não deve sobrescrever o valor falado) e o valor/vencimento caem apenas
  // quando ditados (0 = não falado → defaults do aluno, igual ao fluxo manual).
  const handleVoiceNewCharge = (studentId: string, amount: number, dueDay: number) => {
    const st = students.find((s) => s.id === studentId)
    if (!st) return
    setFormStudentId(studentId)
    setStudentSearchQuery('')
    appliedStudentDefaultsRef.current = studentId
    applyStudentDefaults(st)
    if (amount > 0) setFormAmount(String(amount))
    if (dueDay >= 1 && dueDay <= 31) {
      // Dia falado: mesmo cálculo do due_day do cadastro (mês corrente ou
      // seguinte, se o dia já passou).
      const today = new Date()
      let year = today.getFullYear()
      let month = today.getMonth()
      if (today.getDate() > dueDay) {
        month += 1
        if (month > 11) {
          month = 0
          year += 1
        }
      }
      const lastDay = new Date(year, month + 1, 0).getDate()
      const day = Math.min(dueDay, lastDay)
      const pad = (n: number) => String(n).padStart(2, '0')
      setFormDueDate(`${year}-${pad(month + 1)}-${pad(day)}`)
    }
    setNewModalOpen(true)
  }

  const handleConfirmPayment = async () => {
    if (!selectedChargeToPay) return
    if (!payDate) return
    if (!payMethod) {
      toast({
        title: 'Forma de pagamento obrigatória',
        description: 'Selecione como o pagamento foi feito (Espécie, Pix ou Cartão).',
        variant: 'destructive',
      })
      return
    }
    setLiquidating(true)
    try {
      const isoPaidDate = `${payDate}T12:00:00.000Z`
      // Espécie + "Sim" para a NFS-e: grava nfse_status='pendente' junto da
      // liquidação — o hook do backend emite a nota pela Focus NFe (limpa
      // o nfse_erro de tentativas anteriores). "Não" (padrão) não muda nada:
      // o hook grava 'nao_solicitada'.
      const emitirNfse = payMethod === 'especie' && payEmitNfse === 'sim'
      await academyService.updateChargeStatus(
        selectedChargeToPay.id,
        'paga',
        isoPaidDate,
        payMethod,
        emitirNfse ? { nfse_status: 'pendente', nfse_erro: '' } : undefined,
      )
      triggerConfetti()
      toast({
        title: 'Cobrança Liquidada!',
        description: emitirNfse
          ? 'Pagamento confirmado. A NFS-e será emitida em instantes.'
          : 'Pagamento confirmado e registrado no histórico.',
      })
      setPayModalOpen(false)
      setSelectedChargeToPay(null)
      loadData()
    } catch (err) {
      console.error(err)
      toast({ title: 'Erro ao liquidar cobrança', variant: 'destructive' })
    } finally {
      setLiquidating(false)
    }
  }

  const handleMarkAsPaid = async (chargeId: string) => {
    const ch = charges.find((c) => c.id === chargeId)
    if (ch) {
      handleOpenPayModal(ch)
      return
    }
    try {
      await academyService.updateChargeStatus(chargeId, 'paga')
      triggerConfetti()
      toast({
        title: 'Cobrança Liquidada!',
        description: 'Pagamento confirmado e saldo adicionado ao fluxo de caixa.',
      })
      loadData()
    } catch (err) {
      console.error(err)
      toast({ title: 'Erro ao liquidar cobrança', variant: 'destructive' })
    }
  }

  const handleOpenCancelModal = (charge: ChargeRecord) => {
    setSelectedChargeToCancel(charge)
    setCancelModalOpen(true)
  }

  const handleConfirmCancel = async () => {
    if (!selectedChargeToCancel) return
    setCancelling(true)
    try {
      const res = await academyService.cancelCharge(selectedChargeToCancel.id)
      toast({
        title: 'Cobrança cancelada!',
        description:
          translateBackendMessage(res.message) ||
          'O status da cobrança e do pagamento vinculado foi atualizado.',
      })
      setCancelModalOpen(false)
      setSelectedChargeToCancel(null)
      loadData()
    } catch (err: unknown) {
      const msg = getErrorMessage(err)
      toast({
        title: 'Erro ao cancelar cobrança',
        description: msg,
        variant: 'destructive',
      })
    } finally {
      setCancelling(false)
    }
  }

  // Reemitir NFS-e (rota POST /backend/v1/nfse/reemitir/{id} do hook
  // nfse_emit.js): sempre responde HTTP 200 — o resultado vem no campo
  // success, e a falha é tratada pelo message, não como exceção.
  const handleReemitirNfse = async (charge: ChargeRecord) => {
    setReemittingNfseId(charge.id)
    try {
      const res = await academyService.reemitirNfse(charge.id)
      if (res.success) {
        toast({
          title: 'NFS-e emitida!',
          description: res.message || 'A nota fiscal foi emitida com sucesso.',
        })
      } else {
        toast({
          title: 'Não foi possível emitir a NFS-e',
          description: res.message || 'Tente novamente em instantes.',
          variant: 'destructive',
        })
      }
      loadData()
    } catch (err: unknown) {
      const msg = getErrorMessage(err)
      toast({
        title: 'Erro ao reemitir a NFS-e',
        description: msg,
        variant: 'destructive',
      })
    } finally {
      setReemittingNfseId(null)
    }
  }

  // Consultar NFS-e (rota POST /backend/v1/nfse/consultar/{id} do hook
  // nfse_emit.js): pergunta o status da nota ao provedor ATIVO (Emitfy ou
  // Focus NFe) e grava o resultado na cobrança — 'processando' vira 'emitida'
  // (número, data e código verificador) ou 'erro' com a mensagem de rejeição.
  // Sempre responde HTTP 200: o resultado vem no campo success/message.
  const handleConsultarNfse = async (charge: ChargeRecord) => {
    setConsultingNfseId(charge.id)
    try {
      const res = await academyService.consultarNfse(charge.id)
      if (res.success && res.nfse_status === 'emitida') {
        const detalhe =
          res.numero || res.data_emissao
            ? `NFS-e nº ${res.numero || '?'}${
                res.data_emissao ? ` — ${formatDateBROrEmpty(res.data_emissao)}` : ''
              }`
            : res.message
        toast({ title: 'NFS-e autorizada!', description: detalhe })
      } else if (res.success) {
        toast({
          title: 'Nota ainda não autorizada',
          description: res.message || 'A nota segue em processamento no provedor.',
        })
      } else {
        toast({
          title: 'Nota rejeitada pelo provedor',
          description: res.message || 'Veja o erro no status da nota.',
          variant: 'destructive',
        })
      }
      loadData()
    } catch (err: unknown) {
      const msg = getErrorMessage(err)
      toast({
        title: 'Erro ao consultar a NFS-e',
        description: msg,
        variant: 'destructive',
      })
    } finally {
      setConsultingNfseId(null)
    }
  }

  const handleRefund = async (chargeId: string) => {
    try {
      await academyService.refundCharge(chargeId)
      toast({
        title: 'Estorno Registrado',
        description: 'A cobrança foi estornada com sucesso.',
      })
      loadData()
    } catch (err) {
      console.error(err)
      toast({ title: 'Falha ao solicitar estorno', variant: 'destructive' })
    }
  }

  // "Cobrar no WhatsApp": abre a conversa com o responsável (click-to-chat,
  // mensagem pronta com nome do aluno, valor, vencimento e PIX da academia)
  // e registra a data/hora do envio na cobrança. Baixa é manual (Quitar Mensalidade).
  const handleCobrarNoWhatsApp = async (charge: ChargeRecord) => {
    const student = students.find((s) => s.id === charge.student_id)
    setSendingWaId(charge.id)
    try {
      const res = await sendChargeWhatsApp(charge, student, settingsMap)
      if (!res.sent) {
        toast({
          title: 'Sem telefone cadastrado',
          description:
            'Este aluno não tem telefone de responsável no cadastro. Atualize o cadastro para cobrar pelo WhatsApp.',
          variant: 'destructive',
        })
      } else {
        toast({
          title: 'Conversa aberta no WhatsApp',
          description: 'Envio da cobrança registrado. A baixa é feita manualmente após o PIX.',
        })
        loadData()
      }
    } catch (err: unknown) {
      const msg = getErrorMessage(err)
      toast({
        title: 'Erro ao registrar o envio',
        description: msg,
        variant: 'destructive',
      })
    } finally {
      setSendingWaId(null)
    }
  }

  // Sugestões da busca local de cobranças: casa por nome do aluno OU CPF do
  // responsável (também aceita nome do responsável e CPF do aluno), limitado a
  // 8. Mostra nome, descrição da mensalidade, valor e status de cada cobrança.
  const chargeSuggestions = useMemo(() => {
    const raw = chargeSearchQuery.trim()
    if (!raw) return []
    const norm = normalizeName(raw)
    const digits = raw.replace(/\D/g, '')
    return charges
      .filter((c) => c.status !== 'cancelada')
      .map((c) => ({ charge: c, student: students.find((s) => s.id === c.student_id) }))
      .filter(({ charge, student }) => {
        const matchName = student?.name ? normalizeName(student.name).includes(norm) : false
        const matchGuardianName = student?.guardian_name
          ? normalizeName(student.guardian_name).includes(norm)
          : false
        const matchGuardianCpf = student?.guardian_cpf
          ? student.guardian_cpf.replace(/\D/g, '').includes(digits)
          : false
        const matchStudentCpf = student?.cpf
          ? student.cpf.replace(/\D/g, '').includes(digits)
          : false
        const matchDescription = normalizeName(charge.description).includes(norm)
        return (
          matchName || matchGuardianName || matchGuardianCpf || matchStudentCpf || matchDescription
        )
      })
      .sort((a, b) => {
        const dueA = a.charge.due_date || ''
        const dueB = b.charge.due_date || ''
        if (dueA !== dueB) return dueA < dueB ? -1 : 1
        const nameA = normalizeName(a.student?.name || '')
        const nameB = normalizeName(b.student?.name || '')
        return nameA.localeCompare(nameB, 'pt-BR')
      })
      .slice(0, 8)
  }, [charges, students, chargeSearchQuery])

  // Clique numa sugestão: troca para a aba de status da cobrança (para o
  // cartão existir na lista), rola até ele, destaca e fecha as sugestões.
  const handleSelectChargeSuggestion = (chargeId: string) => {
    const charge = charges.find((c) => c.id === chargeId)
    if (!charge) return
    setStatusTab(charge.status)
    setChargeSuggestionsOpen(false)
    setHighlightedChargeId(chargeId)
    // O cartão só existe no DOM depois que a troca de aba renderiza — o
    // scroll roda no tick seguinte ao re-render.
    window.setTimeout(() => {
      const el = cardRefs.current[chargeId]
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 80)
    window.setTimeout(() => {
      setHighlightedChargeId((cur) => (cur === chargeId ? null : cur))
    }, 3000)
  }

  // Filtro fallback da lista de cartões: enquanto o usuário digita sem
  // clicar numa sugestão, os cartões são filtrados pelo mesmo critério da
  // busca (nome do aluno / CPF do responsável / descrição). A lista de
  // sugestões fechada NÃO zera a busca — o texto continua filtrando.
  const chargeFilterDigits = chargeSearchQuery.trim().replace(/\D/g, '')
  const chargeFilterNorm = normalizeName(chargeSearchQuery.trim())
  const filteredCharges = useMemo(() => {
    const bySearch = (c: ChargeRecord) => {
      if (!chargeFilterNorm) return true
      const st = students.find((s) => s.id === c.student_id)
      const matchName = st?.name ? normalizeName(st.name).includes(chargeFilterNorm) : false
      const matchGuardianName = st?.guardian_name
        ? normalizeName(st.guardian_name).includes(chargeFilterNorm)
        : false
      const matchGuardianCpf = st?.guardian_cpf
        ? st.guardian_cpf.replace(/\D/g, '').includes(chargeFilterDigits)
        : false
      const matchStudentCpf = st?.cpf
        ? st.cpf.replace(/\D/g, '').includes(chargeFilterDigits)
        : false
      const matchDescription = normalizeName(c.description).includes(chargeFilterNorm)
      return (
        matchName || matchGuardianName || matchGuardianCpf || matchStudentCpf || matchDescription
      )
    }
    return charges
      .filter((c) => c.status === statusTab)
      .filter(bySearch)
      .slice()
      .sort((a, b) => {
        const dueA = a.due_date || ''
        const dueB = b.due_date || ''
        if (dueA !== dueB) return dueA < dueB ? -1 : 1
        const nameA = normalizeName(students.find((s) => s.id === a.student_id)?.name || '')
        const nameB = normalizeName(students.find((s) => s.id === b.student_id)?.name || '')
        return nameA.localeCompare(nameB, 'pt-BR')
      })
  }, [charges, statusTab, students, chargeFilterNorm, chargeFilterDigits])

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] gap-3">
        <Loader2 className="w-8 h-8 text-[#0F1B3D] animate-spin" />
        <span className="text-sm text-[#6C757D]">Carregando faturas e cobranças...</span>
      </div>
    )
  }

  return (
    <div className="space-y-6 animate-fade-in relative">
      {/* Subtle Confetti Animation on Success */}
      {showConfetti && (
        <div className="fixed inset-0 pointer-events-none z-50 flex items-center justify-center overflow-hidden">
          <div className="absolute inset-0 bg-white/10 backdrop-blur-[1px]" />
          <div className="flex gap-2 animate-bounce">
            <span className="text-4xl">🎉</span>
            <span className="text-4xl">✨</span>
            <span className="text-4xl">🏊</span>
            <span className="text-4xl">💳</span>
          </div>
        </div>
      )}

      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-[#0F1B3D]">Gestão de Cobranças</h2>
          <p className="text-xs text-[#6C757D]">
            Emissão de faturas, cobranças e notificações por WhatsApp
          </p>
        </div>

        {/* Busca local da página de cobranças (autocompletar de cobranças).
            NÃO é o input de alunos do header global (Layout.tsx). */}
        <div
          ref={chargeSearchRef}
          className="relative w-full sm:w-72 lg:w-80 order-last sm:order-none"
        >
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            type="text"
            value={chargeSearchQuery}
            onChange={(e) => {
              setChargeSearchQuery(e.target.value)
              setChargeSuggestionsOpen(e.target.value.trim().length > 0)
            }}
            onFocus={() => {
              if (chargeSearchQuery.trim()) setChargeSuggestionsOpen(true)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setChargeSuggestionsOpen(false)
            }}
            placeholder="Buscar cobrança por aluno ou CPF..."
            aria-label="Buscar cobrança por nome do aluno ou CPF do responsável"
            className="pl-9 pr-8 bg-[#F5F7FA] border-[#E0E4EA] text-xs md:text-sm h-10 rounded-xl focus-visible:ring-[#D4AF37]"
          />
          {chargeSearchQuery && (
            <button
              type="button"
              onClick={() => {
                setChargeSearchQuery('')
                setChargeSuggestionsOpen(false)
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
              aria-label="Limpar busca de cobranças"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Dropdown de sugestões (nome do aluno, mensalidade, valor e status) */}
          {chargeSuggestionsOpen && chargeSearchQuery.trim() && (
            <div className="absolute top-full mt-2 w-full bg-white rounded-xl shadow-xl border border-slate-200 py-2 z-50 max-h-80 overflow-y-auto">
              {chargeSuggestions.length === 0 ? (
                <p className="px-3 py-3 text-xs text-slate-400 text-center">
                  Nenhuma cobrança encontrada para "{chargeSearchQuery}".
                </p>
              ) : (
                chargeSuggestions.map(({ charge, student }) => {
                  const statusLabel = charge.status.replace('_', ' ').toUpperCase()
                  return (
                    <button
                      key={charge.id}
                      type="button"
                      onClick={() => handleSelectChargeSuggestion(charge.id)}
                      className="w-full text-left px-3 py-2 hover:bg-[#F5F7FA] transition"
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <p className="text-xs font-bold text-[#0F1B3D] truncate">
                          {student?.name || 'Aluno'}
                        </p>
                        <Badge
                          className={`text-[9px] px-1.5 py-0 border shrink-0 ${
                            charge.status === 'paga'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : charge.status === 'vencida'
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200'
                          }`}
                        >
                          {statusLabel}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">
                        {charge.description} • R$ {charge.amount.toFixed(2)}
                      </p>
                      {student?.guardian_name && (
                        <p className="text-[10px] text-slate-400 truncate">
                          Resp: {student.guardian_name}
                        </p>
                      )}
                    </button>
                  )
                })
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <VoiceChargeControl
            students={students}
            charges={charges}
            onOpenLiquidar={handleOpenPayModalWithMethod}
            onOpenNovaCobranca={handleVoiceNewCharge}
          />
          <Button
            onClick={() => {
              setFormStudentId('')
              setStudentSearchQuery('')
              setFormDueDate(defaultDueDate())
              appliedStudentDefaultsRef.current = ''
              setNewModalOpen(true)
            }}
            className="bg-[#D4AF37] hover:bg-[#B8953A] text-[#0F1B3D] font-bold shadow-md text-xs h-10 px-4 rounded-xl flex items-center gap-2"
          >
            <Plus className="w-4 h-4" /> Nova Cobrança
          </Button>
        </div>
      </div>

      {/* Status Tabs Navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E0E4EA] pb-3">
        {[
          {
            id: 'em_aberto',
            label: 'Em aberto',
            count: charges.filter((c) => c.status === 'em_aberto').length,
          },
          {
            id: 'pagas',
            label: 'Pagas',
            count: charges.filter((c) => c.status === 'paga').length,
            val: 'paga',
          },
          {
            id: 'vencidas',
            label: 'Vencidas',
            count: charges.filter((c) => c.status === 'vencida').length,
            val: 'vencida',
          },
          {
            id: 'canceladas',
            label: 'Canceladas',
            count: charges.filter((c) => c.status === 'cancelada').length,
            val: 'cancelada',
          },
        ].map((tab) => {
          const tabVal = (tab.val || tab.id) as 'em_aberto' | 'paga' | 'vencida' | 'cancelada'
          const isActive = statusTab === tabVal

          return (
            <button
              key={tab.id}
              onClick={() => setStatusTab(tabVal)}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 ${
                isActive
                  ? 'bg-[#0F1B3D] text-white shadow-xs'
                  : 'bg-white text-[#6C757D] hover:bg-slate-100 border border-[#E0E4EA]'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                  isActive ? 'bg-[#D4AF37] text-[#0F1B3D]' : 'bg-slate-200 text-slate-700'
                }`}
              >
                {tab.count}
              </span>
            </button>
          )
        })}
      </div>

      {/* Charges Cards List */}
      <div className="space-y-3">
        {filteredCharges.length === 0 ? (
          <Card className="bg-white border-[#E0E4EA] rounded-xl p-10 text-center text-[#6C757D]">
            <p className="text-sm">
              {chargeFilterNorm
                ? `Nenhuma cobrança encontrada para "${chargeSearchQuery.trim()}" nesta categoria.`
                : `Nenhuma cobrança nesta categoria (${statusTab.replace('_', ' ')}).`}
            </p>
          </Card>
        ) : (
          filteredCharges.map((charge) => {
            const student = students.find((s) => s.id === charge.student_id)
            const dueDateLabel = formatDateBR(charge.due_date)

            // Nota que o backend aceita reemitir (pendente/erro) ou que o
            // admin pode pedir depois (não solicitada na quitação em espécie).
            const nfseNeedsReemit =
              charge.status === 'paga' &&
              (charge.nfse_status === 'pendente' ||
                charge.nfse_status === 'erro' ||
                charge.nfse_status === 'nao_solicitada')

            return (
              <Card
                key={charge.id}
                ref={(el) => {
                  cardRefs.current[charge.id] = el
                }}
                className={`bg-white transition-all rounded-xl shadow-xs overflow-hidden ${
                  highlightedChargeId === charge.id
                    ? 'border-[#D4AF37] ring-2 ring-[#D4AF37]/60'
                    : 'border-[#E0E4EA] hover:border-[#D4AF37]'
                }`}
              >
                <CardContent className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  {/* Left Info */}
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span className="font-bold text-[#0F1B3D] text-base">
                        {student?.name || 'Aluno'}
                      </span>
                      <Badge
                        className={
                          charge.status === 'paga'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : charge.status === 'vencida'
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : charge.status === 'em_aberto'
                                ? 'bg-amber-50 text-amber-700 border-amber-200'
                                : charge.status === 'cancelada'
                                  ? 'bg-rose-50/80 text-rose-700 border-rose-200'
                                  : 'bg-slate-100 text-slate-600'
                        }
                      >
                        {charge.status.replace('_', ' ').toUpperCase()}
                      </Badge>
                      <Badge variant="outline" className="text-[10px] uppercase text-slate-500">
                        {charge.payment_method || 'PIX'}
                      </Badge>
                      {charge.discount_amount && charge.discount_amount > 0 ? (
                        <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 font-bold text-[10px] flex items-center gap-1">
                          <Sparkles className="w-3 h-3 text-emerald-700" />
                          Desconto Pontualidade -R$ {charge.discount_amount.toFixed(2)}
                        </Badge>
                      ) : null}
                      <NfseStatusBadge charge={charge} />
                      {nfseNeedsReemit && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            reemittingNfseId === charge.id || consultingNfseId === charge.id
                          }
                          onClick={() => handleReemitirNfse(charge)}
                          title="Tentar emitir a NFS-e novamente pelo provedor ativo"
                          className="h-6 px-2 text-[10px] font-semibold text-[#0F1B3D] border-[#E0E4EA] hover:bg-slate-50 rounded-lg flex items-center gap-1"
                        >
                          {reemittingNfseId === charge.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3 h-3" />
                          )}
                          Reemitir NFS-e
                        </Button>
                      )}
                      {/* Consultar NFS-e: pergunta o status da nota ao provedor
                          ATIVO (Emitfy ou Focus NFe) e atualiza o badge. */}
                      {nfseNeedsReemit && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            consultingNfseId === charge.id || reemittingNfseId === charge.id
                          }
                          onClick={() => handleConsultarNfse(charge)}
                          title="Consultar o status da nota no provedor"
                          className="h-6 px-2 text-[10px] font-semibold text-[#0F1B3D] border-[#E0E4EA] hover:bg-slate-50 rounded-lg flex items-center gap-1"
                        >
                          {consultingNfseId === charge.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Search className="w-3 h-3" />
                          )}
                          Consultar NFS-e
                        </Button>
                      )}
                    </div>

                    <p className="text-xs text-[#1E2A3A] font-medium">{charge.description}</p>
                    <p className="text-[11px] text-[#6C757D]">
                      Vencimento: <strong>{dueDateLabel}</strong>
                      {charge.order_nsu ? (
                        <>
                          {' '}
                          •{' '}
                          <code className="bg-slate-100 px-1 py-0.5 rounded text-[10px]">
                            NSU: {charge.order_nsu}
                          </code>
                        </>
                      ) : null}
                      {student?.guardian_name && (
                        <span className="ml-2 inline-flex items-center gap-1 text-slate-600">
                          <Users className="w-3 h-3 text-[#17A2B8]" /> Resp: {student.guardian_name}
                        </span>
                      )}
                    </p>
                  </div>

                  {/* Middle: Amount */}
                  <div className="text-left md:text-right">
                    <span className="text-[10px] text-[#6C757D] uppercase font-bold block">
                      Valor
                    </span>
                    <span className="text-xl font-black font-mono text-[#0F1B3D]">
                      R$ {charge.amount.toFixed(2)}
                    </span>
                    {charge.discount_amount && charge.discount_amount > 0
                      ? (() => {
                          // Se o aluno vinculado tiver mensalidade base (ex: R$ 100) e o valor da cobrança já reflete
                          // o desconto (ex: R$ 90 = 100 - 10), o rótulo de pontualidade exibe o próprio valor da cobrança (R$ 90).
                          // Caso a cobrança esteja com o valor bruto/cheio (ex: R$ 100), o valor com desconto é (charge.amount - discount_amount).
                          const studentBaseFee = student?.monthly_fee || 0
                          const alreadyDiscounted =
                            studentBaseFee > 0 &&
                            Math.abs(charge.amount - (studentBaseFee - charge.discount_amount)) <
                              0.01

                          const promptPaymentValue = alreadyDiscounted
                            ? charge.amount
                            : Math.max(0, charge.amount - charge.discount_amount)

                          return (
                            <span className="text-[10px] text-emerald-600 font-semibold block">
                              R$ {promptPaymentValue.toFixed(2)} se pago até o vencimento
                            </span>
                          )
                        })()
                      : null}
                  </div>

                  {/* Right: Actions — grade de duas colunas */}
                  <div className="grid grid-cols-2 gap-2 items-center w-full md:w-[300px] shrink-0 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100">
                    {charge.status !== 'paga' && charge.status !== 'cancelada' && (
                      <Button
                        size="sm"
                        onClick={() => handleMarkAsPaid(charge.id)}
                        className="w-full justify-center h-8 text-xs font-bold bg-[#17A2B8] hover:bg-[#138496] text-white rounded-lg flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Quitar Mensalidade
                      </Button>
                    )}

                    <Button
                      size="sm"
                      variant="outline"
                      disabled={sendingWaId === charge.id}
                      onClick={() => handleCobrarNoWhatsApp(charge)}
                      title="Abrir a conversa do WhatsApp com o responsável, com a mensagem pronta (valor, vencimento e PIX)"
                      className="w-full justify-center h-8 text-xs font-semibold text-emerald-700 border-emerald-200 hover:bg-emerald-50 rounded-lg flex items-center gap-1.5"
                    >
                      {sendingWaId === charge.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <MessageCircle className="w-3.5 h-3.5" />
                      )}
                      Cobrar no WhatsApp
                    </Button>

                    {/* Botão de Cancelar Cobrança dedicado para cobranças em aberto */}
                    {charge.status === 'em_aberto' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleOpenCancelModal(charge)}
                        className="w-full justify-center h-8 text-xs font-semibold text-rose-700 border-rose-200 hover:bg-rose-50 rounded-lg flex items-center gap-1.5"
                      >
                        <Ban className="w-3.5 h-3.5 text-rose-600" /> Cancelar
                      </Button>
                    )}

                    {/* Context menu for refunds and extra actions */}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label="Mais ações da cobrança"
                          className="h-8 w-full justify-center p-0"
                        >
                          <span className="text-slate-400 font-bold">•••</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="text-xs">
                        {charge.status === 'paga' && (
                          <DropdownMenuItem
                            onClick={() => handleRefund(charge.id)}
                            className="text-amber-600"
                          >
                            <RotateCcw className="w-3.5 h-3.5 mr-2" /> Estornar cobrança
                          </DropdownMenuItem>
                        )}

                        {charge.status === 'em_aberto' && (
                          <DropdownMenuItem
                            onClick={() => handleOpenCancelModal(charge)}
                            className="text-rose-600 focus:text-rose-700"
                          >
                            <Ban className="w-3.5 h-3.5 mr-2 text-rose-600" /> Cancelar cobrança
                          </DropdownMenuItem>
                        )}

                        {charge.status === 'paga' && (
                          <DropdownMenuItem disabled className="text-slate-400 cursor-not-allowed">
                            <Ban className="w-3.5 h-3.5 mr-2" /> Cancelamento indisponível (já paga)
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>

                    {/* Badge de status do WhatsApp — linha própria, ocupando as duas colunas */}
                    <div className="col-span-2 flex flex-col items-center gap-0.5">
                      {charge.whatsapp_sent ? (
                        <div className="flex items-center gap-1.5 text-xs text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200 shadow-2xs">
                          <MessageCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span className="font-semibold">Cobrança enviada</span>
                          {charge.whatsapp_sent_at && (
                            <span className="text-[10px] text-emerald-600 ml-1 font-medium">
                              em {formatWhatsAppSentStamp(charge.whatsapp_sent_at)}
                            </span>
                          )}
                        </div>
                      ) : charge.whatsapp_status === 'sem_telefone' ? (
                        <div
                          className="flex items-center gap-1.5 text-xs text-amber-700 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200"
                          title="Aluno ou responsável sem telefone cadastrado. Atualize o cadastro para cobrar pelo WhatsApp."
                        >
                          <PhoneOff className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          <span className="font-semibold">Sem telefone</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 text-xs text-slate-500 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200">
                          <MessageCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>Envio pendente</span>
                        </div>
                      )}
                      {charge.whatsapp_phone && (
                        <span className="text-[10px] text-slate-400 font-mono">
                          {charge.whatsapp_phone}
                        </span>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            )
          })
        )}
      </div>

      {/* ============================================================== */}
      {/* New Charge Modal */}
      {/* ============================================================== */}
      <Dialog open={newModalOpen} onOpenChange={setNewModalOpen}>
        <DialogContent className="sm:max-w-[500px] bg-white rounded-2xl">
          <form onSubmit={handleCreateCharge}>
            <DialogHeader>
              <DialogTitle className="text-lg font-bold text-[#0F1B3D]">
                Emitir Nova Cobrança
              </DialogTitle>
              <DialogDescription className="text-xs text-[#6C757D]">
                Preencha os dados da cobrança para registrá-la no sistema.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-3 py-4 text-xs">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="font-semibold text-[#1E2A3A]">
                    Aluno <span className="text-red-500">*</span>
                  </Label>
                  {selectedModalStudent && (
                    <button
                      type="button"
                      onClick={handleClearSelectedStudent}
                      className="text-[11px] text-[#17A2B8] hover:text-[#0F1B3D] font-medium flex items-center gap-1 transition"
                    >
                      <RotateCcw className="w-3 h-3" /> Trocar aluno
                    </button>
                  )}
                </div>

                {selectedModalStudent ? (
                  /* Card do aluno selecionado com opção de limpar */
                  <div className="flex items-center justify-between p-2.5 bg-slate-50 border border-slate-200 rounded-xl">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar className="w-9 h-9 border border-slate-200 bg-white shrink-0">
                        {getStudentPhotoUrl(selectedModalStudent) ? (
                          <AvatarImage
                            src={getStudentPhotoUrl(selectedModalStudent)!}
                            alt={selectedModalStudent.name}
                            className="object-cover"
                          />
                        ) : null}
                        <AvatarFallback className="text-[11px] bg-[#0F1B3D] text-white font-bold">
                          {selectedModalStudent.name.slice(0, 2).toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="text-xs font-bold text-[#0F1B3D] truncate">
                            {selectedModalStudent.name}
                          </p>
                          <Badge
                            className={`text-[9px] px-1.5 py-0 border ${getStudentStatusDisplay(selectedModalStudent).badgeClass}`}
                          >
                            {getStudentStatusDisplay(selectedModalStudent).label}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-slate-500 truncate">
                          {selectedModalStudent.cpf ? `CPF: ${selectedModalStudent.cpf}` : ''}
                          {selectedModalStudent.cpf && selectedModalStudent.email ? ' • ' : ''}
                          {selectedModalStudent.email || ''}
                          {selectedModalStudent.guardian_name
                            ? ` • Resp: ${selectedModalStudent.guardian_name}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleClearSelectedStudent}
                      className="p-1 text-slate-400 hover:text-red-500 hover:bg-slate-100 rounded-lg transition shrink-0 ml-2"
                      title="Remover e buscar outro aluno"
                      aria-label="Remover e buscar outro aluno"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  /* Campo de busca por nome com sugestões em tempo real */
                  <div className="space-y-1.5">
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <Input
                        type="text"
                        autoFocus
                        placeholder="Buscar aluno por nome..."
                        value={studentSearchQuery}
                        onChange={(e) => setStudentSearchQuery(e.target.value)}
                        className="pl-9 pr-8 bg-[#F5F7FA] border-[#E0E4EA] text-xs h-9 rounded-xl focus-visible:ring-[#D4AF37]"
                      />
                      {studentSearchQuery && (
                        <button
                          type="button"
                          onClick={() => setStudentSearchQuery('')}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
                          aria-label="Limpar busca"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Lista de sugestões filtradas */}
                    <div className="border border-slate-200 rounded-xl bg-white max-h-48 overflow-y-auto divide-y divide-slate-100 shadow-inner">
                      {filteredModalStudents.length === 0 ? (
                        <div className="p-3 text-center text-xs text-slate-400">
                          Nenhum aluno encontrado para "{studentSearchQuery}".
                        </div>
                      ) : (
                        filteredModalStudents.map((st) => {
                          const photoUrl = getStudentPhotoUrl(st)
                          return (
                            <button
                              key={st.id}
                              type="button"
                              onClick={() => handleStudentChange(st.id)}
                              className="w-full text-left px-3 py-2 hover:bg-[#F5F7FA] flex items-center justify-between gap-2 transition group"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <Avatar className="w-7 h-7 bg-slate-100 shrink-0">
                                  {photoUrl ? (
                                    <AvatarImage
                                      src={photoUrl}
                                      alt={st.name}
                                      className="object-cover"
                                    />
                                  ) : null}
                                  <AvatarFallback className="text-[10px] bg-[#0F1B3D] text-white">
                                    {st.name.slice(0, 2).toUpperCase()}
                                  </AvatarFallback>
                                </Avatar>
                                <div className="min-w-0">
                                  <p className="text-xs font-medium text-[#1E2A3A] group-hover:text-[#0F1B3D] truncate">
                                    {st.name}
                                  </p>
                                  <p className="text-[10px] text-slate-400 truncate">
                                    {st.cpf ? `CPF: ${st.cpf}` : st.email || 'Sem CPF/E-mail'}
                                    {st.guardian_name ? ` • Resp: ${st.guardian_name}` : ''}
                                  </p>
                                </div>
                              </div>
                              <span className="text-[10px] font-semibold text-[#17A2B8] opacity-0 group-hover:opacity-100 transition shrink-0">
                                Selecionar
                              </span>
                            </button>
                          )
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <Label className="font-semibold text-[#1E2A3A]">Descrição da Fatura</Label>
                <Input
                  required
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Ex: Mensalidade - Outubro/2025"
                  className="focus-visible:ring-[#D4AF37]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="font-semibold text-[#1E2A3A]">Valor a Cobrar (R$)</Label>
                  <Input
                    required
                    type="number"
                    step="0.01"
                    value={formAmount}
                    onChange={(e) => setFormAmount(e.target.value)}
                    className="focus-visible:ring-[#D4AF37] font-mono font-bold text-emerald-800"
                  />
                </div>

                <div className="space-y-1">
                  <Label className="font-semibold text-[#1E2A3A]">Vencimento</Label>
                  <Input
                    required
                    type="date"
                    value={formDueDate}
                    onChange={(e) => setFormDueDate(e.target.value)}
                    className="focus-visible:ring-[#D4AF37]"
                  />
                </div>
              </div>

              {/* Desconto Família */}
              <div className="p-3 bg-amber-50/70 border border-amber-200/80 rounded-xl space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#0F1B3D]">
                    <Sparkles className="w-3.5 h-3.5 text-[#D4AF37]" />
                    <span>Desconto Família (R$ 10,00 por aluno até o vencimento)</span>
                  </div>
                  {isFamilyCharge && (
                    <Badge className="bg-emerald-600 text-white text-[10px]">Identificado</Badge>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="font-semibold text-[11px] text-[#1E2A3A]">
                      Desconto Identificado (R$)
                    </Label>
                    <Input
                      type="number"
                      step="0.01"
                      value={formDiscountAmount}
                      onChange={(e) => setFormDiscountAmount(e.target.value)}
                      className="h-8 text-xs focus-visible:ring-[#D4AF37]"
                    />
                  </div>
                  <div className="flex flex-col justify-end text-xs">
                    <span className="text-[10px] text-slate-500">Total da cobrança:</span>
                    <span className="font-bold font-mono text-emerald-700 text-sm">
                      R$ {newChargeTotal.toFixed(2)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <Label className="font-semibold text-[#1E2A3A]">
                  Forma de Cobrança Preferencial
                </Label>
                <Select
                  value={formMethod}
                  onValueChange={(v) => setFormMethod(v as 'pix' | 'cartao' | 'boleto')}
                >
                  <SelectTrigger className="focus:ring-[#D4AF37]">
                    <SelectValue placeholder="Selecione o método" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pix">PIX Dinâmico (QR Code &amp; Copia e Cola)</SelectItem>
                    <SelectItem value="cartao">Cartão de Crédito Online</SelectItem>
                    <SelectItem value="boleto">Boleto Bancário</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setNewModalOpen(false)}>
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                className="bg-[#D4AF37] hover:bg-[#B8953A] text-[#0F1B3D] font-bold"
              >
                {submitting ? 'Emitindo...' : 'Emitir Cobrança'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ============================================================== */}
      {/* Cancel Charge Modal                                            */}
      {/* ============================================================== */}
      <Dialog
        open={cancelModalOpen}
        onOpenChange={(open) => {
          setCancelModalOpen(open)
          if (!open) setSelectedChargeToCancel(null)
        }}
      >
        <DialogContent className="sm:max-w-[460px] bg-white rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-rose-600 flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-rose-600" />
              Cancelar Cobrança
            </DialogTitle>
            <DialogDescription className="text-xs text-[#6C757D] pt-1">
              Confirme o cancelamento desta cobrança em aberto.
            </DialogDescription>
          </DialogHeader>

          {selectedChargeToCancel && (
            <div className="space-y-3 py-2 text-xs">
              <div className="p-3 bg-slate-50 rounded-xl space-y-1.5 border border-slate-200">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#0F1B3D] text-sm">
                    {selectedChargeToCancel.description}
                  </span>
                  <Badge className="bg-amber-50 text-amber-700 border-amber-200 text-[10px]">
                    EM ABERTO
                  </Badge>
                </div>
                <p className="text-slate-600">
                  Aluno:{' '}
                  <strong>
                    {students.find((s) => s.id === selectedChargeToCancel.student_id)?.name ||
                      'Aluno'}
                  </strong>
                </p>
                <p className="text-slate-600">
                  Vencimento: <strong>{formatDateBR(selectedChargeToCancel.due_date)}</strong>
                </p>
                <p className="text-slate-700 font-mono font-bold text-sm">
                  Valor: R$ {selectedChargeToCancel.amount.toFixed(2)}
                </p>
              </div>

              <div className="p-3 bg-rose-50/70 border border-rose-200 rounded-xl text-rose-900 space-y-1.5">
                <p className="font-bold flex items-center gap-1.5">
                  <Ban className="w-4 h-4 text-rose-600 shrink-0" />
                  Aviso importante:
                </p>
                <ul className="list-disc list-inside space-y-1 text-[11px] text-rose-800 leading-relaxed">
                  <li>O status da cobrança e do pagamento vinculado mudará para "Cancelada".</li>
                  <li>
                    <strong>Esta ação não pode ser desfeita.</strong>
                  </li>
                </ul>
              </div>
            </div>
          )}

          <DialogFooter className="gap-2 sm:justify-between pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={cancelling}
              onClick={() => {
                setCancelModalOpen(false)
                setSelectedChargeToCancel(null)
              }}
            >
              Voltar
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={cancelling}
              onClick={handleConfirmCancel}
              className="bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center gap-1.5"
            >
              {cancelling ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Cancelando...
                </>
              ) : (
                <>
                  <Ban className="w-3.5 h-3.5" />
                  Sim, Cancelar Cobrança
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ============================================================== */}
      {/* Liquidate / Pay Modal (Verifica se pago até o vencimento)      */}
      {/* ============================================================== */}
      <Dialog open={payModalOpen} onOpenChange={setPayModalOpen}>
        <DialogContent className="sm:max-w-[440px] bg-white rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-[#0F1B3D]">
              Liquidar Cobrança
            </DialogTitle>
            <DialogDescription className="text-xs text-[#6C757D]">
              Confirme a data de pagamento para verificação das regras de desconto pontual.
            </DialogDescription>
          </DialogHeader>

          {selectedChargeToPay &&
            (() => {
              const dueDay = (() => {
                // Data pura: compara pelo calendário (sem fuso) — pagar no próprio
                // dia do vencimento conta como em dia.
                const parts = readDateParts(selectedChargeToPay.due_date)
                if (!parts) return NaN
                return new Date(parts.year, parts.month - 1, parts.day, 23, 59, 59, 999).getTime()
              })()
              const paidDay = new Date(payDate).setHours(0, 0, 0, 0)
              const isOnTime = paidDay <= dueDay
              const discount = selectedChargeToPay.discount_amount || 0
              const payStudent = students.find((s) => s.id === selectedChargeToPay.student_id)
              const studentBaseFee = payStudent?.monthly_fee || 0
              const alreadyDiscounted =
                studentBaseFee > 0 &&
                discount > 0 &&
                Math.abs(selectedChargeToPay.amount - (studentBaseFee - discount)) < 0.01

              // Desconto de pontualidade (−R$ 10 por aluno, até o vencimento,
              // qualquer mensalidade): quando a cobrança nasce SEM desconto
              // pré-registrado (discount_amount = 0, como nas da automação),
              // mostra o valor já com o desconto calculado — espelha o que o
              // updateChargeStatus (services/academy.ts) grava ao liquidar.
              const punctualityDiscount =
                isOnTime && discount <= 0 ? Math.min(10, selectedChargeToPay.amount) : 0

              // Se a cobrança já foi emitida pelo valor líquido (com desconto), no vencimento paga o valor dela;
              // se pagar após o vencimento, soma de volta o desconto para cobrar o valor cheio.
              // Caso tenha sido emitida pelo valor cheio, até o vencimento desconta R$ 10; após o vencimento mantém o valor cheio.
              let finalPayAmount = selectedChargeToPay.amount
              if (alreadyDiscounted) {
                finalPayAmount = isOnTime
                  ? selectedChargeToPay.amount
                  : selectedChargeToPay.amount + discount
              } else if (discount > 0) {
                finalPayAmount = isOnTime
                  ? Math.max(0, selectedChargeToPay.amount - discount)
                  : selectedChargeToPay.amount
              } else if (punctualityDiscount > 0) {
                finalPayAmount = Math.max(0, selectedChargeToPay.amount - punctualityDiscount)
              }

              return (
                <div className="space-y-3 py-2 text-xs">
                  <div className="p-3 bg-slate-50 rounded-xl space-y-1 border border-slate-200">
                    {payStudent ? (
                      <div className="flex items-center gap-2.5 mb-2">
                        <Avatar className="w-9 h-9 border border-slate-200 bg-white shrink-0">
                          {getStudentPhotoUrl(payStudent) ? (
                            <AvatarImage
                              src={getStudentPhotoUrl(payStudent)!}
                              alt={payStudent.name}
                              className="object-cover"
                            />
                          ) : null}
                          <AvatarFallback className="text-[11px] bg-[#0F1B3D] text-white font-bold">
                            {payStudent.name.slice(0, 2).toUpperCase()}
                          </AvatarFallback>
                        </Avatar>
                        <p className="font-bold text-[#0F1B3D] text-sm truncate">
                          {payStudent.name}
                        </p>
                      </div>
                    ) : (
                      <p className="font-bold text-slate-400 text-sm mb-2">Aluno não vinculado</p>
                    )}
                    <p className="font-bold text-[#0F1B3D] text-sm">
                      {selectedChargeToPay.description}
                    </p>
                    <p className="text-slate-600">
                      Vencimento: <strong>{formatDateBR(selectedChargeToPay.due_date)}</strong>
                    </p>
                    <p className="text-slate-600 font-mono">
                      Valor nominal: <strong>R$ {selectedChargeToPay.amount.toFixed(2)}</strong>
                    </p>
                  </div>

                  <div className="space-y-1">
                    <Label className="font-semibold text-[#1E2A3A]">Forma de Pagamento</Label>
                    <select
                      value={payMethod}
                      onChange={(e) =>
                        setPayMethod(e.target.value as 'especie' | 'pix' | 'cartao' | '')
                      }
                      className="w-full h-9 rounded-md border border-input bg-transparent px-3 py-1 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                      aria-label="Forma de pagamento"
                    >
                      <option value="">Selecione…</option>
                      <option value="especie">Espécie</option>
                      <option value="pix">Pix</option>
                      <option value="cartao">Cartão</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <Label className="font-semibold text-[#1E2A3A]">Data do Pagamento</Label>
                    <Input
                      type="date"
                      value={payDate}
                      onChange={(e) => setPayDate(e.target.value)}
                      className="focus-visible:ring-[#D4AF37]"
                    />
                  </div>

                  {/* NFS-e na quitação em espécie: a automação emite sozinha
                      para Pix/Cartão; em espécie o admin decide. Padrão: Não. */}
                  {payMethod === 'especie' && (
                    <div className="space-y-1">
                      <Label htmlFor="pay-emit-nfse" className="font-semibold text-[#1E2A3A]">
                        Deseja emitir a NFS-e?
                      </Label>
                      <select
                        id="pay-emit-nfse"
                        value={payEmitNfse}
                        onChange={(e) => setPayEmitNfse(e.target.value as 'nao' | 'sim')}
                        className="w-full h-9 rounded-md border border-input bg-transparent px-3 py-1 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4AF37]"
                      >
                        <option value="nao">Não</option>
                        <option value="sim">Sim</option>
                      </select>
                    </div>
                  )}

                  {(discount > 0 || punctualityDiscount > 0) && (
                    <div
                      className={`p-3 rounded-xl border text-xs ${
                        isOnTime
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : 'bg-amber-50 border-amber-200 text-amber-800'
                      }`}
                    >
                      {isOnTime ? (
                        <p className="flex items-center gap-1.5 font-semibold">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span>
                            Pago até o vencimento: Desconto Pontualidade de -R${' '}
                            {(discount > 0 ? discount : punctualityDiscount).toFixed(2)} aplicado!
                          </span>
                        </p>
                      ) : (
                        <p className="flex items-center gap-1.5 font-semibold">
                          <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                          <span>
                            Pago após o vencimento: Desconto pontual não aplicável (valor cheio
                            cobrado).
                          </span>
                        </p>
                      )}
                      <p className="mt-1 font-mono font-bold text-sm">
                        Valor a liquidar: R$ {finalPayAmount.toFixed(2)}
                      </p>
                    </div>
                  )}
                </div>
              )
            })()}

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setPayModalOpen(false)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={liquidating}
              onClick={handleConfirmPayment}
              className="bg-[#17A2B8] hover:bg-[#138496] text-white font-bold"
            >
              {liquidating ? 'Confirmando...' : 'Confirmar Liquidação'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
