import pb from '@/lib/pocketbase/client'
import { isNotFoundError, translateBackendMessage } from '@/lib/pocketbase/errors'
import { readDateParts } from '@/lib/dates'
import type {
  PlanRecord,
  InstructorRecord,
  StudentRecord,
  ClassRecord,
  EnrollmentRecord,
  ChargeRecord,
  PaymentRecord,
  TransactionRecord,
  SettingRecord,
  EnrollmentRequestRecord,
} from '@/types/database'

/**
 * Erro lançado quando a rota servidor /backend/v1/students/delete-with-history
 * ESTÁ no ar e respondeu (status != 2xx) com mensagem já traduzida. Diferencia
 * "rota respondeu erro" de "rota indisponível" — o deleteStudent só usa o
 * fallback cliente no segundo caso, para nunca duplicar DELETEs.
 */
export class RouteRespondedError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'RouteRespondedError'
    this.status = status
  }
}

export const academyService = {
  /**
   * DELETE tolerante: um 404 ("The requested resource wasn't found.") não é erro —
   * significa que o registro JÁ foi excluído (ex. disparo duplo, aba duplicada),
   * então o resultado desejado já aconteceu. Resolve como sucesso e jamais vaza
   * a mensagem crua do PocketBase para o usuário.
   */
  async _deleteTolerant(collection: string, id: string): Promise<boolean> {
    try {
      return await pb.collection(collection).delete(id)
    } catch (err) {
      if (isNotFoundError(err)) return true
      throw err
    }
  },

  // Plans
  async getPlans(): Promise<PlanRecord[]> {
    return pb.collection('plans').getFullList<PlanRecord>({ sort: 'name' })
  },
  async createPlan(data: Partial<PlanRecord>): Promise<PlanRecord> {
    return pb.collection('plans').create<PlanRecord>(data)
  },
  async updatePlan(id: string, data: Partial<PlanRecord>): Promise<PlanRecord> {
    return pb.collection('plans').update<PlanRecord>(id, data)
  },
  /**
   * POST /backend/v1/plans/propagate-fees — propaga o novo valor do plano para
   * os alunos ATIVOS daquele plano (roda no servidor, após o update do plano).
   * O "valor padrão antigo" é detectado pela MODA das mensalidades dos alunos
   * ativos do plano (old_price é só fallback), o que cura defasagem de dados de
   * antes da propagação existir. Preserva isentos (fee_suspended/situation
   * isento/R$ 0) e valores personalizados; no plano Família, quem pagava
   * (padrão antigo − 10) passa a pagar (novo valor − 10) e mensalidade abaixo de
   * R$ 100 não recebe desconto.
   */
  async propagatePlanFees(payload: {
    plan_id: string
    old_price: number
    new_price: number
  }): Promise<{
    success: boolean
    plan?: string
    detected_pattern?: number
    detected_from_students?: number
    used_fallback_old_price?: boolean
    updated: number
    skipped_isento: number
    skipped_custom: number
    details?: Array<{ id?: string; name: string; from?: number; to?: number; error?: string }>
  }> {
    const response = await fetch(`${pb.baseUrl}/backend/v1/plans/propagate-fees`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: pb.authStore.token,
      },
      body: JSON.stringify(payload),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(
        translateBackendMessage(
          data.message || `Erro HTTP ${response.status} ao propagar mensalidades`,
        ),
      )
    }
    return data
  },
  async deletePlan(id: string): Promise<boolean> {
    return this._deleteTolerant('plans', id)
  },

  // Enrollment requests — inscrições do formulário público /matricula
  async getEnrollmentRequests(status?: string): Promise<EnrollmentRequestRecord[]> {
    return pb.collection('enrollment_requests').getFullList<EnrollmentRequestRecord>({
      sort: '-created',
      filter: status ? `status = "${status}"` : undefined,
    })
  },
  async getEnrollmentRequest(id: string): Promise<EnrollmentRequestRecord> {
    return pb.collection('enrollment_requests').getOne<EnrollmentRequestRecord>(id)
  },
  async createEnrollmentRequest(data: FormData): Promise<EnrollmentRequestRecord> {
    return pb.collection('enrollment_requests').create<EnrollmentRequestRecord>(data)
  },
  async updateEnrollmentRequest(
    id: string,
    data: Partial<EnrollmentRequestRecord> | FormData,
  ): Promise<EnrollmentRequestRecord> {
    return pb.collection('enrollment_requests').update<EnrollmentRequestRecord>(id, data)
  },
  async deleteEnrollmentRequest(id: string): Promise<boolean> {
    return this._deleteTolerant('enrollment_requests', id)
  },

  // Instructors
  async getInstructors(): Promise<InstructorRecord[]> {
    return pb.collection('instructors').getFullList<InstructorRecord>({ sort: 'name' })
  },
  async createInstructor(data: Partial<InstructorRecord>): Promise<InstructorRecord> {
    return pb.collection('instructors').create<InstructorRecord>(data)
  },
  async updateInstructor(id: string, data: Partial<InstructorRecord>): Promise<InstructorRecord> {
    return pb.collection('instructors').update<InstructorRecord>(id, data)
  },
  async deleteInstructor(id: string): Promise<boolean> {
    return this._deleteTolerant('instructors', id)
  },

  // Students
  async getStudents(options?: { expand?: string; fields?: string }): Promise<StudentRecord[]> {
    return pb.collection('students').getFullList<StudentRecord>({
      sort: 'name',
      expand: options?.expand !== undefined ? options.expand : 'plan_id',
      fields: options?.fields,
    })
  },
  async getStudent(id: string): Promise<StudentRecord> {
    return pb.collection('students').getOne<StudentRecord>(id, {
      expand: 'plan_id',
    })
  },
  async createStudent(data: Partial<StudentRecord>): Promise<StudentRecord> {
    return pb.collection('students').create<StudentRecord>(data)
  },
  /**
   * Atualização de cadastro de aluno: SEMPRE marca ficha_pendente = true —
   * qualquer alteração no cadastro desatualiza a ficha impressa, que precisa
   * ser reimpressa para nova assinatura (controle de reimpressão, migration 0030).
   * Exceção: registrarAssinaturaFicha, que precisa limpar o pendente sem
   * remarcá-lo — por isso este método não deve ser usado para esse fluxo.
   */
  async updateStudent(id: string, data: Partial<StudentRecord> | FormData): Promise<StudentRecord> {
    const dataWithFlag: Partial<StudentRecord> | FormData =
      data instanceof FormData
        ? (data.append('ficha_pendente', 'true'), data)
        : { ...data, ficha_pendente: true }
    return pb.collection('students').update<StudentRecord>(id, dataWithFlag)
  },

  /**
   * Registro de assinatura da ficha impressa (botão "Registrar assinatura" no
   * diálogo da ficha): grava ficha_assinada_em = data de hoje e limpa
   * ficha_pendente — SEM passar pelo updateStudent (que remarcaria o pendente).
   * Também marca atualizacao_vista_pelo_admin = true: assinar a ficha quitou o
   * cadastro, então o aluno deixa de contar no botão "Atualizações" de /alunos
   * e no badge do menu (dois flags independentes, quitados juntos aqui).
   */
  async registrarAssinaturaFicha(id: string): Promise<StudentRecord> {
    const today = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const todayStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
    return pb.collection('students').update<StudentRecord>(id, {
      ficha_assinada_em: `${todayStr} 00:00:00.000Z`,
      ficha_pendente: false,
      atualizacao_vista_pelo_admin: true,
    })
  },
  async uploadStudentPhoto(
    id: string,
    file: File | Blob,
    filename?: string,
  ): Promise<StudentRecord> {
    const formData = new FormData()
    if (file instanceof File) {
      formData.append('photo_file', file)
    } else {
      formData.append('photo_file', file, filename || 'photo.jpg')
    }
    // A foto consta na ficha impressa: upload de foto também desatualiza a ficha.
    formData.append('ficha_pendente', 'true')
    return pb.collection('students').update<StudentRecord>(id, formData)
  },
  /**
   * Exclusão simples de aluno (botão "Confirmar Exclusão", sem histórico).
   *
   * Usa a MESMA rota robusta do servidor POST /backend/v1/students/delete-with-history
   * (cascade atômico de matrículas, cobranças, pagamentos e fichas dentro de uma
   * transação) — o DELETE direto na API do PocketBase é recusado com
   * "required relation reference" (student_id é relação OBRIGATÓRIA em
   * enrollments/charges/payments). O nome de confirmação exigido pela rota é
   * lido do PRÓPRIO registro (getOne), então a chamada nunca diverge.
   *
   * - 404 no aluno: já excluído (ex. disparo duplo) → sucesso.
   * - Rota respondeu com erro: repropaga JÁ TRADUZIDO (nunca mensagem crua).
   * - Rota indisponível (falha de rede): fallback cliente — cascade completo
   *   (pagamentos -> cobranças -> matrículas -> fichas) antes do DELETE do aluno.
   */
  async deleteStudent(id: string): Promise<boolean> {
    // O nome de confirmação vem do próprio registro. 404 aqui = aluno já excluído.
    let studentName = ''
    try {
      const student = await pb.collection('students').getOne<StudentRecord>(id)
      studentName = student.name || ''
    } catch (err) {
      if (isNotFoundError(err)) return true
      throw err
    }

    try {
      await this.deleteStudentWithHistory(id, studentName)
      return true
    } catch (routeErr) {
      if (routeErr instanceof RouteRespondedError) {
        // A rota ESTÁ no ar e respondeu com erro (ex.: falha da transação).
        // Repropaga — a mensagem já vem traduzida para português.
        throw routeErr
      }
      // Rota indisponível (falha de rede/DNS/CORS): fallback cliente abaixo.
    }

    for (const collection of ['payments', 'charges', 'enrollments'] as const) {
      try {
        const rows = await pb.collection(collection).getFullList<{ id: string }>({
          filter: `student_id = "${id}"`,
        })
        for (const row of rows) {
          await this._deleteTolerant(collection, row.id).catch(() => {})
        }
      } catch {
        /* intentionally ignored — a exclusão do aluno não pode ser bloqueada aqui */
      }
    }

    // Cascade de ficha de matrícula: se o aluno nasceu de uma ficha enviada pelo
    // /matricula (enrollment_requests com o student_id gravado na aprovação), a
    // ficha é apagada junto — sem deixar registro órfão "Aprovada · aluno
    // vinculado" apontando para aluno inexistente. Tolerante a falha: se a ficha
    // já não existir (ou o hook servidor já a removeu), segue sem erro.
    try {
      const fichas = await pb
        .collection('enrollment_requests')
        .getFullList<EnrollmentRequestRecord>({
          filter: `student_id = "${id}"`,
        })
      for (const ficha of fichas) {
        await this.deleteEnrollmentRequest(ficha.id).catch(() => {})
      }
    } catch {
      /* intentionally ignored — a exclusão do aluno não pode ser bloqueada pela ficha */
    }

    return this._deleteTolerant('students', id)
  },

  async deleteStudentWithHistory(
    studentId: string,
    confirmationName: string,
  ): Promise<{
    success: boolean
    message: string
    details?: {
      student_id: string
      student_name: string
      charges_deleted: number
      payments_deleted: number
      enrollments_deleted: number
      transactions_deleted: number
    }
  }> {
    const response = await fetch(`${pb.baseUrl}/backend/v1/students/delete-with-history`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: pb.authStore.token,
      },
      body: JSON.stringify({
        student_id: studentId,
        confirmation_name: confirmationName,
      }),
    })

    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      // Qualquer resposta do servidor (mesmo erro) prova que a rota está no ar:
      // marca com RouteRespondedError para o deleteStudent NÃO rodar o fallback
      // cliente nesses casos. Mensagem sempre traduzida para português.
      throw new RouteRespondedError(
        translateBackendMessage(
          data.message || `Erro HTTP ${response.status} ao excluir aluno com histórico`,
        ),
        response.status,
      )
    }
    return data
  },
  async previewSampleDataCleanup(): Promise<{
    success: boolean
    summary: {
      students_count: number
      charges_count: number
      payments_count: number
      enrollments_count: number
      transactions_count: number
      ignored_count: number
    }
    students: Array<{
      id: string
      name: string
      cpf: string
      email: string
      status: string
      reason: string
    }>
    charges: Array<{
      id: string
      description: string
      amount: number
      due_date: string
      status: string
      student_id: string
    }>
    payments: Array<{
      id: string
      charge_id: string
      amount: number
      status: string
      due_date: string
      student_id: string
    }>
    enrollments: Array<{
      id: string
      student_id: string
      class_id: string
    }>
    transactions: Array<{
      id: string
      description: string
      amount: number
      type: string
      notes: string
    }>
    ignored_for_safety: Array<{
      id: string
      name: string
      bubble_id: string
      reason: string
    }>
  }> {
    const response = await fetch(`${pb.baseUrl}/backend/v1/cleanup/sample-data`, {
      method: 'GET',
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message || `Erro HTTP ${response.status} ao buscar dados de exemplo`)
    }
    return data
  },

  async executeSampleDataCleanup(confirmation: string): Promise<{
    success: boolean
    message: string
    report: {
      students_deleted: number
      charges_deleted: number
      payments_deleted: number
      enrollments_deleted: number
      transactions_deleted: number
      student_names: string[]
    }
  }> {
    const response = await fetch(`${pb.baseUrl}/backend/v1/cleanup/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ confirmation }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message || `Erro HTTP ${response.status} ao limpar dados de exemplo`)
    }
    return data
  },

  // Classes
  async getClasses(): Promise<ClassRecord[]> {
    return pb.collection('classes').getFullList<ClassRecord>({
      sort: 'name',
      expand: 'instructor_id',
    })
  },
  async getClass(id: string): Promise<ClassRecord> {
    return pb.collection('classes').getOne<ClassRecord>(id, {
      expand: 'instructor_id',
    })
  },
  async createClass(data: Partial<ClassRecord>): Promise<ClassRecord> {
    return pb.collection('classes').create<ClassRecord>(data)
  },
  async updateClass(id: string, data: Partial<ClassRecord>): Promise<ClassRecord> {
    return pb.collection('classes').update<ClassRecord>(id, data)
  },
  async deleteClass(id: string): Promise<boolean> {
    return this._deleteTolerant('classes', id)
  },

  // Enrollments
  async getEnrollments(): Promise<EnrollmentRecord[]> {
    return pb.collection('enrollments').getFullList<EnrollmentRecord>({
      expand: 'student_id,class_id,class_id.instructor_id,student_id.plan_id',
    })
  },
  async createEnrollment(
    studentId: string,
    classId: string,
    enrollmentDate?: string,
  ): Promise<EnrollmentRecord> {
    return pb.collection('enrollments').create<EnrollmentRecord>({
      student_id: studentId,
      class_id: classId,
      enrollment_date: enrollmentDate || new Date().toISOString(),
      is_active: true,
    })
  },
  async deleteEnrollment(id: string): Promise<boolean> {
    return this._deleteTolerant('enrollments', id)
  },

  // Charges
  async getCharges(): Promise<ChargeRecord[]> {
    return pb.collection('charges').getFullList<ChargeRecord>({
      sort: '-created',
      expand: 'student_id',
    })
  },
  async runRecurringBillingNow(force = false): Promise<{
    success: boolean
    summary?: string
    message?: string
    targetDueDate?: string
    processedCount?: number
    createdCount?: number
    alreadyIssuedCount?: number
    skippedIsentoCount?: number
    errors?: Array<{ studentId: string; studentName: string; error: string }>
  }> {
    const response = await fetch(`${pb.baseUrl}/backend/v1/recurring-billing/run-now`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ force }),
    })

    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message || `Erro HTTP ${response.status} na rotina de cobrança`)
    }
    return data
  },

  async createCharge(data: {
    student_id: string
    description: string
    amount: number
    discount_amount?: number
    due_date: string
    status?: 'em_aberto' | 'paga' | 'vencida' | 'cancelada'
    payment_method?: 'pix' | 'cartao' | 'boleto' | 'dinheiro' | 'transferencia'
  }): Promise<ChargeRecord> {
    const record = await pb.collection('charges').create<ChargeRecord>({
      student_id: data.student_id,
      description: data.description,
      amount: data.amount,
      discount_amount: data.discount_amount || 0,
      due_date: data.due_date,
      status: data.status || 'em_aberto',
      payment_method: data.payment_method || 'pix',
    })

    // Also create matching payment entry
    await pb.collection('payments').create<PaymentRecord>({
      student_id: data.student_id,
      charge_id: record.id,
      amount: data.amount,
      discount_amount: data.discount_amount || 0,
      due_date: data.due_date,
      status: data.status === 'paga' ? 'pago' : 'pendente',
      payment_method: data.payment_method || 'pix',
    })

    return record
  },
  async updateChargeStatus(
    id: string,
    status: 'em_aberto' | 'paga' | 'vencida' | 'cancelada',
    paidDate?: string,
    paidMethod?: 'especie' | 'pix' | 'cartao',
    // Campos extras gravados junto da liquidação — usado pelo fluxo "Deseja
    // emitir a NFS-e?" do diálogo de quitação em espécie (nfse_status:
    // 'pendente' faz o hook nfse_emit.js emitir a nota pela Focus NFe).
    extraFields?: Partial<Pick<ChargeRecord, 'nfse_status' | 'nfse_erro' | 'nfse_message'>>,
  ): Promise<ChargeRecord> {
    const existingCharge = await pb.collection('charges').getOne<ChargeRecord>(id, {
      expand: 'student_id',
    })

    // Se estiver marcando como paga, calcula se foi pago até o vencimento ou após
    let effectiveAmount = existingCharge.amount
    let appliedDiscount = existingCharge.discount_amount || 0

    const paymentDateIso = paidDate || new Date().toISOString()

    if (status === 'paga') {
      // Datas puras: comparar pelo calendário (sem fuso) — meia-noite UTC em
      // UTC−3 cairia no dia anterior e negaria o desconto pago em dia.
      const paidParts = readDateParts(paymentDateIso)
      const dueParts = readDateParts(existingCharge.due_date)
      const isOnTime =
        paidParts && dueParts
          ? new Date(paidParts.year, paidParts.month - 1, paidParts.day).setHours(0, 0, 0, 0) <=
            new Date(dueParts.year, dueParts.month - 1, dueParts.day).setHours(23, 59, 59, 999)
          : new Date(paymentDateIso).setHours(0, 0, 0, 0) <=
            new Date(existingCharge.due_date).setHours(23, 59, 59, 999)

      // Desconto de pontualidade: −R$ 10 POR ALUNO quando pago até o
      // vencimento — vale para QUALQUER mensalidade, inclusive abaixo de
      // R$ 100 (não confundir com o desconto família). Pagamento após o
      // vencimento = valor cheio, sem desconto. Nunca deixar negativo.
      const PONTUALIDADE_POR_ALUNO = 10

      if (appliedDiscount > 0) {
        // Desambiguação do amount na quitação: cobranças da automação/família
        // nascem CHEIAS com discount_amount pré-registrado (amount = R$ 110,
        // discount_amount = 10) e precisam do desconto aplicado AGORA; já as
        // liquidadas pelo valor líquido ficam com amount = mensalidade −
        // desconto. A mensalidade atual do aluno resolve a ambiguidade.
        // IMPORTANTE: o hook nfse_emit.js emite a NFS-e pelo amount gravado,
        // então amount PRECISA ficar com o VALOR EFETIVAMENTE PAGO aqui.
        const studentFee = existingCharge.expand?.student_id?.monthly_fee || 0
        const bornNet =
          studentFee > 0 && Math.abs(existingCharge.amount - (studentFee - appliedDiscount)) < 0.01

        if (!isOnTime) {
          // Pago após o vencimento: o desconto pré-registrado não se aplica.
          // Cobrança nascida cheia JÁ está no valor cheio — não somar o
          // desconto de volta (uma Integral de R$ 110 não vira R$ 120).
          effectiveAmount = bornNet
            ? existingCharge.amount + appliedDiscount
            : existingCharge.amount
          appliedDiscount = 0
        } else if (!bornNet) {
          // Pago em dia com a cobrança no valor CHEIO (ou ambígua): aplica o
          // desconto pré-registrado agora.
          effectiveAmount = Math.max(0, existingCharge.amount - appliedDiscount)
        }
        // bornNet + pago em dia: o amount já é o valor efetivamente pago.
      } else if (isOnTime) {
        // Pago em dia sem desconto pré-registrado (é como as cobranças da
        // automação nascem): aplica o desconto de pontualidade por aluno.
        appliedDiscount = Math.min(PONTUALIDADE_POR_ALUNO, existingCharge.amount)
        effectiveAmount = Math.max(0, existingCharge.amount - appliedDiscount)
      }
      // Pago em dia com desconto e já líquida: valor pago mantido como está.
    }

    const updated = await pb.collection('charges').update<ChargeRecord>(id, {
      status,
      amount: effectiveAmount,
      discount_amount: appliedDiscount,
      ...(status === 'paga'
        ? {
            paid_date: paymentDateIso,
            paid_method: paidMethod || 'especie',
          }
        : {}),
      ...(extraFields || {}),
    })

    // If set to paga or cancelada, also find and update payment
    if (status === 'paga') {
      try {
        const payments = await pb.collection('payments').getList<PaymentRecord>(1, 10, {
          filter: `charge_id = "${id}"`,
        })
        for (const pmt of payments.items) {
          await pb.collection('payments').update(pmt.id, {
            status: 'pago',
            amount: effectiveAmount,
            discount_amount: appliedDiscount,
            paid_date: paymentDateIso,
          })
        }
        if (payments.items.length > 0) {
          // Also create income transaction
          await pb.collection('transactions').create<TransactionRecord>({
            type: 'receita',
            description: updated.description,
            category: 'mensalidade',
            amount: effectiveAmount,
            date: paymentDateIso,
            payment_method: updated.payment_method || 'pix',
            status: 'confirmado',
            notes: `Pagamento de cobrança #${id}${appliedDiscount > 0 ? ' (Desconto pontualidade R$ 10,00 aplicado)' : ''}`,
          })
        }
      } catch (err) {
        console.error('Failed to update corresponding payment/transaction', err)
      }
    } else if (status === 'cancelada') {
      try {
        const payments = await pb.collection('payments').getList<PaymentRecord>(1, 50, {
          filter: `charge_id = "${id}"`,
        })
        for (const pmt of payments.items) {
          if (pmt.status !== 'cancelado') {
            await pb.collection('payments').update(pmt.id, {
              status: 'cancelado',
            })
          }
        }
      } catch (err) {
        console.error('Failed to cancel corresponding payment', err)
      }
    }
    return updated
  },
  /**
   * Registra na cobrança a data/hora do envio da mensagem de cobrança via
   * click-to-chat (o admin abriu a conversa do WhatsApp com o responsável).
   * Campos já existentes desde a migration 0012 — nenhuma alteração de schema.
   * A baixa do pagamento continua MANUAL ("Pagar Agora" marca como paga).
   */
  async registerChargeWhatsAppSent(chargeId: string, phone?: string): Promise<ChargeRecord> {
    return pb.collection('charges').update<ChargeRecord>(chargeId, {
      whatsapp_sent: true,
      whatsapp_status: 'enviado',
      whatsapp_sent_at: new Date().toISOString(),
      whatsapp_phone: phone || '',
    })
  },

  /**
   * Cancela uma cobrança: marca charges.status='cancelada' e, para cada
   * pagamento vinculado (payments.charge_id), marca status='cancelado'.
   * NÃO existe rota /backend/v1/charges/{id}/cancel no backend — chamá-la
   * dava 404 ("The requested resource wasn't found") e a cobrança nunca
   * era cancelada. O fluxo é feito direto via SDK do PocketBase.
   * Não há pagamento vinculado válido? A cobrança ainda é cancelada —
   * ausência de pagamento NÃO é erro.
   */
  async cancelCharge(chargeId: string): Promise<{
    success: boolean
    message: string
    charge_id: string
    status: string
    payment_status?: string
  }> {
    let updated: ChargeRecord
    try {
      updated = await pb.collection('charges').update<ChargeRecord>(chargeId, {
        status: 'cancelada',
      })
    } catch (err) {
      const raw = err instanceof Error ? err.message : ''
      throw new Error(
        isNotFoundError(err)
          ? 'Cobrança não encontrada — ela pode já ter sido cancelada ou removida.'
          : translateBackendMessage(raw) || 'Não foi possível cancelar a cobrança.',
      )
    }

    // Pagamento(s) vinculado(s) — quando existirem de verdade
    let paymentStatus: string | undefined
    try {
      const payments = await pb.collection('payments').getList<PaymentRecord>(1, 50, {
        filter: `charge_id = "${chargeId}"`,
      })
      for (const pmt of payments.items) {
        if (pmt.status !== 'cancelado') {
          await pb.collection('payments').update(pmt.id, { status: 'cancelado' })
        }
      }
      if (payments.items.length > 0) paymentStatus = 'cancelado'
    } catch (err) {
      // Falha ao cancelar o pagamento vinculado não desfaz a cobrança cancelada
      console.error('Failed to cancel linked payment(s)', err)
    }

    return {
      success: true,
      message: paymentStatus
        ? 'A cobrança e o pagamento vinculado foram cancelados.'
        : 'A cobrança foi cancelada.',
      charge_id: updated.id,
      status: 'cancelada',
      payment_status: paymentStatus,
    }
  },

  async refundCharge(chargeId: string): Promise<void> {
    await pb.collection('charges').update(chargeId, { status: 'cancelada' })
    const payments = await pb.collection('payments').getList<PaymentRecord>(1, 1, {
      filter: `charge_id = "${chargeId}"`,
    })
    if (payments.items.length > 0) {
      await pb.collection('payments').update(payments.items[0].id, {
        status: 'reembolsado',
      })
    }
  },

  // Payments
  async getPayments(): Promise<PaymentRecord[]> {
    return pb.collection('payments').getFullList<PaymentRecord>({
      sort: '-created',
      expand: 'student_id,plan_id,charge_id',
    })
  },
  async createPayment(data: Partial<PaymentRecord>): Promise<PaymentRecord> {
    return pb.collection('payments').create<PaymentRecord>(data)
  },
  async updatePayment(id: string, data: Partial<PaymentRecord>): Promise<PaymentRecord> {
    return pb.collection('payments').update<PaymentRecord>(id, data)
  },

  // Transactions
  async getTransactions(): Promise<TransactionRecord[]> {
    return pb.collection('transactions').getFullList<TransactionRecord>({
      sort: '-date',
    })
  },
  async createTransaction(data: Partial<TransactionRecord>): Promise<TransactionRecord> {
    return pb.collection('transactions').create<TransactionRecord>(data)
  },
  async deleteTransaction(id: string): Promise<boolean> {
    return this._deleteTolerant('transactions', id)
  },

  // Settings
  async getSettings(): Promise<Record<string, string>> {
    const list = await pb.collection('settings').getFullList<SettingRecord>()
    const map: Record<string, string> = {}
    list.forEach((item) => {
      map[item.key] = item.value || ''
    })
    return map
  },
  async updateSetting(key: string, value: string): Promise<void> {
    try {
      const existing = await pb
        .collection('settings')
        .getFirstListItem<SettingRecord>(`key = "${key}"`)
      await pb.collection('settings').update(existing.id, { value })
    } catch (_) {
      await pb.collection('settings').create({ key, value })
    }
  },

  // ============================================================
  // NFS-e (Focus NFe) — configuração e teste de conexão
  // ============================================================

  /**
   * GET /backend/v1/nfse/test-connection (hook nfse_settings.js)
   * Testa o token da Focus NFe NO SERVIDOR (o token nunca trafega para outros
   * destinos nem é exposto na resposta). Com `token` informado, testa o valor
   * colado ainda não salvo; sem, lê o token salvo nos settings do ambiente.
   */
  async testNfseConnection(params?: {
    environment?: 'homologacao' | 'producao'
    token?: string
  }): Promise<{
    success: boolean
    environment: string
    environment_label: string
    token_source: string
    endpoint: string
    http_status: number
    message: string
  }> {
    const url = new URL(`${pb.baseUrl}/backend/v1/nfse/test-connection`)
    if (params?.environment) url.searchParams.set('environment', params.environment)
    if (params?.token) url.searchParams.set('token', params.token)
    const headers: Record<string, string> = {}
    if (pb.authStore.token) headers.Authorization = `Bearer ${pb.authStore.token}`
    const response = await fetch(url.toString(), { method: 'GET', headers })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message || `Erro HTTP ${response.status} ao testar a conexão`)
    }
    return data
  },

  /**
   * POST /backend/v1/nfse/reemitir/{id} (hook nfse_emit.js)
   * Reemite a NFS-e de uma cobrança QUITADA com nota pendente/erro/não
   * solicitada (mesmo ref na Focus — nunca gera nota duplicada). Devolve o
   * status resultante; sucesso=false chega com HTTP 200 + message legível.
   */
  async reemitirNfse(chargeId: string): Promise<{
    success: boolean
    nfse_status?: string
    numero?: string
    rps?: string
    codigo_verificador?: string
    data_emissao?: string
    pdf_url?: string
    message: string
  }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (pb.authStore.token) headers.Authorization = `Bearer ${pb.authStore.token}`
    const response = await fetch(
      `${pb.baseUrl}/backend/v1/nfse/reemitir/${encodeURIComponent(chargeId)}`,
      { method: 'POST', headers },
    )
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message || `Erro HTTP ${response.status} ao reemitir a NFS-e`)
    }
    return data
  },

  /**
   * POST /backend/v1/nfse/consultar/{id} (hook nfse_emit.js)
   * Consulta o status da nota junto ao provedor ATIVO (Focus NFe ou Emitfy) e
   * atualiza a cobrança: 'processando' pode virar 'emitida' (número, data e
   * código verificador) ou 'erro' com a mensagem de rejeição do provedor.
   * sucesso=false chega com HTTP 200 + message legível.
   */
  async consultarNfse(chargeId: string): Promise<{
    success: boolean
    nfse_status?: string
    numero?: string
    rps?: string
    codigo_verificador?: string
    data_emissao?: string
    pdf_url?: string
    message: string
  }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (pb.authStore.token) headers.Authorization = `Bearer ${pb.authStore.token}`
    const response = await fetch(
      `${pb.baseUrl}/backend/v1/nfse/consultar/${encodeURIComponent(chargeId)}`,
      { method: 'POST', headers },
    )
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message || `Erro HTTP ${response.status} ao consultar a NFS-e`)
    }
    return data
  },

  // ============================================================
  // Autocadastro do aluno por link seguro (sem login)
  // Rotas servidas pelo hook pocketbase/hooks/student_update_link.js
  // ============================================================

  /**
   * POST /backend/v1/students/{id}/update-link
   * Gera (ou regenera) o token de atualização do aluno com validade de 5 dias.
   * Gerar um novo INVALIDA o anterior (servidor mantém 1 token ativo por aluno).
   */
  async generateUpdateLink(studentId: string): Promise<{
    token: string
    expires_at: string
  }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (pb.authStore.token) headers.Authorization = `Bearer ${pb.authStore.token}`
    const response = await fetch(
      `${pb.baseUrl}/backend/v1/students/${encodeURIComponent(studentId)}/update-link`,
      { method: 'POST', headers },
    )
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message || `Erro HTTP ${response.status} ao gerar o link de atualização`)
    }
    return data
  },

  /**
   * DELETE /backend/v1/students/{id}/update-link
   * Revoga os tokens ativos do aluno — o link para de funcionar imediatamente.
   */
  async revokeUpdateLink(studentId: string): Promise<{ success: boolean; revoked: number }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (pb.authStore.token) headers.Authorization = `Bearer ${pb.authStore.token}`
    const response = await fetch(
      `${pb.baseUrl}/backend/v1/students/${encodeURIComponent(studentId)}/update-link`,
      { method: 'DELETE', headers },
    )
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      throw new Error(data.message || `Erro HTTP ${response.status} ao revogar o link`)
    }
    return data
  },

  // ============================================================
  // Atualizações do próprio aluno (painel "Atualizações" de /alunos)
  // ============================================================

  /**
   * FILA DE PENDÊNCIAS: alunos que se atualizaram pelo próprio link seguro
   * (/atualizar/TOKEN) e cuja atualização ainda NÃO foi lida pelo admin
   * (atualizacao_vista_pelo_admin = false — quem já foi lido, ou teve a
   * assinatura registrada, sai da lista). O campo atualizado_pelo_aluno_em é
   * gravado pelo hook de servidor student_update_link.js. Ordenado do mais
   * recente ao mais antigo. Mesmo critério do countUnseenStudentUpdates.
   */
  async getStudentUpdates(): Promise<StudentRecord[]> {
    return pb.collection('students').getFullList<StudentRecord>({
      sort: '-atualizado_pelo_aluno_em',
      filter: 'atualizado_pelo_aluno_em != "" && atualizacao_vista_pelo_admin = false',
    })
  },

  /**
   * Contagem de atualizações de aluno AINDA NÃO VISTAS pelo admin
   * (atualizacao_vista_pelo_admin = false — limpo pelo markStudentUpdatesSeen).
   * Falha silenciosa: badge simplesmente não aparece se a consulta falhar.
   */
  async countUnseenStudentUpdates(): Promise<number> {
    try {
      const rows = await pb.collection('students').getFullList<StudentRecord>({
        filter: 'atualizado_pelo_aluno_em != "" && atualizacao_vista_pelo_admin = false',
        fields: 'id',
      })
      return rows.length
    } catch (_) {
      return 0
    }
  },

  /**
   * Marca as atualizações indicadas como vistas pelo admin — chamado ao abrir a
   * lista "Atualizações" de /alunos (ou um detalhe por ela). Falha silenciosa:
   * o badge simplesmente não zera nesta tentativa.
   */
  async markStudentUpdatesSeen(studentIds: string[]): Promise<void> {
    if (!studentIds || studentIds.length === 0) return
    try {
      const requests = studentIds.map((id) => ({
        method: 'PATCH',
        url: '/api/collections/students/records/' + id,
        body: { atualizacao_vista_pelo_admin: true },
      }))
      await pb.send('/api/batch', {
        method: 'POST',
        body: JSON.stringify({ requests }),
      })
      return
    } catch (_) {
      // Batch indisponível: marca um a um para não perder a sinalização.
    }
    for (let i = 0; i < studentIds.length; i++) {
      try {
        await pb.collection('students').update(studentIds[i], {
          atualizacao_vista_pelo_admin: true,
        })
      } catch {
        /* intentionally ignored */
      }
    }
  },
}
