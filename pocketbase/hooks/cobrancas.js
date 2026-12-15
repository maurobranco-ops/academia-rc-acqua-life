/// <reference path="../pb_data/types.d.ts" />
//
// Geração automática DIÁRIA de cobranças (mensalidades) — RC Acqua Life.
//
// Job agendado ("geracao-cobrancas-diaria", 05:30 UTC = 02:30 em João Pessoa
// UTC−3): para cada aluno ATIVO com due_day definido, quando HOJE + 7 DIAS
// corresponde ao dia de vencimento dele (due_day), cria a cobrança pendente do
// MÊS DE REFERÊNCIA do vencimento, com:
//   - valor cheio do plano (Integral R$ 110; Família R$ 100; Sábados R$ 75) —
//     monthly_fee do aluno quando > 0, senão monthly_price do plano;
//   - desconto família de R$ 10,00 por aluno quando o aluno pertence a uma
//     família com 2+ alunos ATIVOS com o mesmo responsável OU é do plano
//     Família (mesma regra de groupStudentsByGuardian/calculateStudentCharge
//     do frontend — src/lib/familyRules.ts), gravado em discount_amount
//     (aplicado quando pago até o vencimento, como já acontece na quitação);
//   - dedupe por aluno + reference_month: se já existe cobrança daquele aluno
//     naquele mês (reference_month = "AAAA-MM", criada pelo app ou por este
//     job), NÃO cria outra.
//
// A rota manual POST /backend/v1/recurring-billing/run-now aceita corpo JSON
// opcional:
//   { "target_date": "AAAA-MM-DD" }        — muda a data de referência da
//     janela (em vez de hoje+7): gera para quem vence exatamente nesse dia;
//   { "catch_up": true, "reference_month": "AAAA-MM" } — modo catch-up: gera
//     para TODOS os alunos ativos do mês de referência cujo vencimento já
//     passou (ou cai dentro de 7 dias a partir de hoje), um registro por
//     aluno/competência, com os mesmos salvaguardas (dedupe por
//     reference_month, isentos pulados, valores 110/100/90/75, payment
//     vinculado pendente e devido_at = vencimento real daquele mês).
//
// Regras do JSVM (goja): SEM optional chaining em nenhum caminho; funções
// top-level NÃO são visíveis dentro dos callbacks (cada callback roda em pool
// próprio) — todo o código auxiliar vai EMBUTIDO em cada callback; leitura de
// registros somente com findRecordsByFilter (filtro string literal, sort
// literal, limite); nunca $app.db() nem queries cruas.

cronAdd('geracao-cobrancas-diaria', '30 5 * * *', () => {
  // ==== helpers embutidos (invisíveis fora do callback) ======================
  function toPureDateJs(d) {
    const y = String(d.getUTCFullYear())
    let m = String(d.getUTCMonth() + 1)
    let day = String(d.getUTCDate())
    if (m.length < 2) m = '0' + m
    if (day.length < 2) day = '0' + day
    return y + '-' + m + '-' + day
  }

  function parsePureDateJs(pure) {
    if (!pure || pure.length < 10) return null
    const y = parseInt(pure.substring(0, 4), 10)
    const m = parseInt(pure.substring(5, 7), 10)
    const d = parseInt(pure.substring(8, 10), 10)
    if (isNaN(y) || isNaN(m) || isNaN(d)) return null
    return new Date(Date.UTC(y, m - 1, d))
  }

  function addDaysPureJs(pure, days) {
    const d = parsePureDateJs(pure)
    if (!d) return null
    return toPureDateJs(new Date(d.getTime() + days * 24 * 3600 * 1000))
  }

  function pad2Js(n) {
    let s = String(n)
    if (s.length < 2) s = '0' + s
    return s
  }

  function normalizeNameJs(name) {
    if (name === undefined || name === null) return ''
    return String(name).replace(/\s+/g, ' ').trim().toLowerCase()
  }

  const PLAN_INTEGRAL_FEE = 110
  const PLAN_FAMILIA_FEE = 100
  const PLAN_SABADOS_FEE = 75
  const FAMILY_DISCOUNT = 10
  const BATCH_LIMIT = 2000

  const app = $app
  const today = toPureDateJs(new Date())
  const targetDate = addDaysPureJs(today, 7)

  const summary = {
    targetDate: targetDate,
    processedCount: 0,
    createdCount: 0,
    alreadyIssuedCount: 0,
    skippedIsentoCount: 0,
    errors: [],
  }
  if (!targetDate) return

  const targetParts = parsePureDateJs(targetDate)
  if (!targetParts) return
  const targetDay = targetParts.getUTCDate()
  const referenceMonth = targetParts.getUTCFullYear() + '-' + pad2Js(targetParts.getUTCMonth() + 1)

  // Due date da cobrança: due_day do aluno, no mês de referência.
  const dueDateIso =
    targetParts.getUTCFullYear() +
    '-' +
    pad2Js(targetParts.getUTCMonth() + 1) +
    '-' +
    pad2Js(targetDay) +
    ' 00:00:00.000Z'

  // Planos (monthly_price por id)
  const planFeeMap = {}
  const planNameMap = {}
  try {
    const plans = app.findRecordsByFilter('plans', '', '-created', 500, 0)
    for (let p = 0; p < plans.length; p++) {
      planFeeMap[plans[p].id] = plans[p].getFloat('monthly_price')
      planNameMap[plans[p].id] = plans[p].getString('name')
    }
  } catch (err) {
    // sem planos, usa os valores fixos de tabela por nome
  }

  // Alunos ativos
  let students = []
  try {
    students = app.findRecordsByFilter('students', "status = 'ativo'", '-created', BATCH_LIMIT, 0)
  } catch (err) {
    console.log('[geracao-cobrancas-diaria] Falha ao listar alunos ativos: ' + err)
    return
  }

  // Agrupamento por responsável (mesma regra do frontend: nome do responsável
  // normalizado; sem responsável, grupo individual).
  // Chave de família por aluno vai em um OBJETO JS externo — goja não permite
  // setar propriedades em Records do PocketBase.
  const familyKeys = {}
  const guardianCounts = {}
  for (let i = 0; i < students.length; i++) {
    const g = normalizeNameJs(students[i].getString('guardian_name'))
    const key = g === '' ? '_individual_' + students[i].id : g
    familyKeys[students[i].id] = key
    if (guardianCounts[key] === undefined) guardianCounts[key] = 0
    guardianCounts[key]++
  }

  // Dedupe por aluno + reference_month — qualquer status, inclusive
  // cancelada/paga: uma cobrança por aluno/mês.
  const existingByStudent = {}
  try {
    const existing = app.findRecordsByFilter(
      'charges',
      "reference_month = '" + referenceMonth + "' && status != 'cancelada'",
      '-created',
      BATCH_LIMIT,
      0,
    )
    for (let c = 0; c < existing.length; c++) {
      existingByStudent[existing[c].getString('student_id')] = true
    }
  } catch (err) {
    // campo reference_month pode estar vazio em bases antigas — segue o fluxo
  }

  let chargesCol = null
  let paymentsCol = null
  try {
    chargesCol = app.findCollectionByNameOrId('charges')
    paymentsCol = app.findCollectionByNameOrId('payments')
  } catch (err) {
    console.log('[geracao-cobrancas-diaria] Falha ao carregar coleções: ' + err)
    return
  }

  for (let i = 0; i < students.length; i++) {
    const student = students[i]
    summary.processedCount++

    // Sem dia de vencimento definido: não participa da automação.
    const dueDay = student.getInt('due_day')
    if (!dueDay || dueDay <= 0) continue

    // Só gera quando hoje+7 cai exatamente no dia de vencimento do aluno.
    if (targetDay !== dueDay) continue

    // Isento (plano Isento ou fee_suspended): sem cobrança.
    const planId = student.getString('plan_id')
    const studentFee = student.getFloat('monthly_fee')
    const planFee = planFeeMap[planId] || 0
    let planName = planNameMap[planId]
    if (planName === undefined) {
      try {
        planName = app.findRecordById('plans', planId).getString('name')
      } catch (_) {
        planName = ''
      }
    }

    const feeSuspended = student.getBool('fee_suspended')
    const lname = planName.toLowerCase()
    const isIsento = feeSuspended || planFee === 0 || lname.indexOf('isento') >= 0
    if (isIsento) {
      summary.skippedIsentoCount++
      continue
    }

    // Dedupe por aluno + mês de referência.
    if (existingByStudent[student.id]) {
      summary.alreadyIssuedCount++
      continue
    }

    // Valor cheio: monthly_fee do aluno quando > 0, senão o do plano, senão o
    // valor de tabela conforme o nome do plano.
    let baseAmount = 0
    if (studentFee > 0) {
      baseAmount = studentFee
    } else if (planFee > 0) {
      baseAmount = planFee
    } else if (lname.indexOf('sab') >= 0) {
      baseAmount = PLAN_SABADOS_FEE
    } else if (lname.indexOf('fam') >= 0) {
      baseAmount = PLAN_FAMILIA_FEE
    } else {
      baseAmount = PLAN_INTEGRAL_FEE
    }

    // Plano Família (nome do plano) ou família com 2+ alunos ativos com o
    // mesmo responsável: desconto de R$ 10,00 por aluno pago até o vencimento.
    const isFamilyPlan =
      lname.indexOf('fam') >= 0 ||
      studentFee === PLAN_FAMILIA_FEE ||
      guardianCounts[familyKeys[student.id]] > 1
    const discount = isFamilyPlan ? FAMILY_DISCOUNT : 0

    const planLabel = planName !== '' ? planName : 'Integral'
    const description = 'Mensalidade ' + referenceMonth + ' — ' + planLabel

    try {
      const charge = new Record(chargesCol)
      charge.set('student_id', student.id)
      charge.set('description', description)
      charge.set('amount', baseAmount)
      charge.set('discount_amount', discount)
      charge.set('due_date', dueDateIso)
      charge.set('status', 'em_aberto')
      charge.set('reference_month', referenceMonth)
      app.save(charge)

      const payment = new Record(paymentsCol)
      payment.set('student_id', student.id)
      payment.set('charge_id', charge.id)
      payment.set('plan_id', planId)
      payment.set('amount', baseAmount)
      payment.set('discount_amount', discount)
      payment.set('due_date', dueDateIso)
      payment.set('status', 'pendente')
      app.save(payment)

      summary.createdCount++
    } catch (err) {
      summary.errors.push('Erro ao criar cobrança de ' + student.getString('name') + ': ' + err)
    }
  }

  console.log(
    '[geracao-cobrancas-diaria] alvo=' +
      summary.targetDate +
      ' processados=' +
      summary.processedCount +
      ' criados=' +
      summary.createdCount +
      ' jaEmitidos=' +
      summary.alreadyIssuedCount +
      ' isentos=' +
      summary.skippedIsentoCount +
      ' erros=' +
      summary.errors.length,
  )
  if (summary.errors.length > 0) {
    for (let j = 0; j < summary.errors.length; j++) {
      console.log('[geracao-cobrancas-diaria] ' + summary.errors[j])
    }
  }
})

// ---- Rota manual (executar agora, usada pelo botão "Executar agora") -------
routerAdd('POST', '/backend/v1/recurring-billing/run-now', (e) => {
  // ==== helpers embutidos (invisíveis fora do callback) ======================
  function toPureDateJs(d) {
    const y = String(d.getUTCFullYear())
    let m = String(d.getUTCMonth() + 1)
    let day = String(d.getUTCDate())
    if (m.length < 2) m = '0' + m
    if (day.length < 2) day = '0' + day
    return y + '-' + m + '-' + day
  }

  function parsePureDateJs(pure) {
    if (!pure || pure.length < 10) return null
    const y = parseInt(pure.substring(0, 4), 10)
    const m = parseInt(pure.substring(5, 7), 10)
    const d = parseInt(pure.substring(8, 10), 10)
    if (isNaN(y) || isNaN(m) || isNaN(d)) return null
    return new Date(Date.UTC(y, m - 1, d))
  }

  function addDaysPureJs(pure, days) {
    const d = parsePureDateJs(pure)
    if (!d) return null
    return toPureDateJs(new Date(d.getTime() + days * 24 * 3600 * 1000))
  }

  function pad2Js(n) {
    let s = String(n)
    if (s.length < 2) s = '0' + s
    return s
  }

  function normalizeNameJs(name) {
    if (name === undefined || name === null) return ''
    return String(name).replace(/\s+/g, ' ').trim().toLowerCase()
  }

  const PLAN_INTEGRAL_FEE = 110
  const PLAN_FAMILIA_FEE = 100
  const PLAN_SABADOS_FEE = 75
  const FAMILY_DISCOUNT = 10
  const BATCH_LIMIT = 2000

  const info = e.requestInfo()
  if (!info.auth || info.auth.id === '') {
    return e.json(401, { success: false, message: 'Autenticação necessária.' })
  }

  const app = e.app
  const today = toPureDateJs(new Date())

  // Corpo JSON opcional: { target_date, catch_up, reference_month }.
  // No JSVM o corpo chega como string JSON (info.body é []byte); parse
  // manual com JSON.parse, com fallback para objeto já decodificado.
  let body = {}
  try {
    if (info.body === undefined || info.body === null) {
      body = {}
    } else if (typeof info.body === 'string') {
      const trimmed = info.body.replace(/^\uFEFF/, '').trim()
      if (trimmed !== '') body = JSON.parse(trimmed)
      else body = {}
    } else {
      body = info.body
    }
  } catch (parseErr) {
    console.log('[run-now] corpo ignorado (não é JSON válido): ' + parseErr)
    body = {}
  }
  const catchUp = body.catch_up === true
  const targetDateParam = typeof body.target_date === 'string' ? body.target_date : ''
  const refMonthParam = typeof body.reference_month === 'string' ? body.reference_month : ''

  const summary = {
    mode: catchUp ? 'catch_up' : 'janela',
    targetDate: '',
    referenceMonth: '',
    processedCount: 0,
    createdCount: 0,
    alreadyIssuedCount: 0,
    skippedIsentoCount: 0,
    errors: [],
  }

  // Limite da janela: hoje + 7 dias. No catch-up, gera todo vencimento do mês
  // de referência até essa data (vencidos + os que caem na janela).
  const limitPure = addDaysPureJs(today, 7)

  let targetDate = ''
  let referenceMonth = ''
  let targetParts = null
  if (catchUp) {
    if (refMonthParam !== '') {
      if (!/^[0-9]{4}-[0-9]{2}$/.test(refMonthParam)) {
        return e.json(400, {
          success: false,
          message: 'reference_month inválido: use o formato "AAAA-MM" (ex.: "2026-12").',
        })
      }
      referenceMonth = refMonthParam
    } else {
      referenceMonth = today.substring(0, 7)
    }
    summary.targetDate = today
  } else {
    targetDate = targetDateParam !== '' ? targetDateParam : addDaysPureJs(today, 7)
    if (
      !targetDate ||
      !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(targetDate) ||
      !parsePureDateJs(targetDate)
    ) {
      return e.json(400, {
        success: false,
        message: 'target_date inválido: use o formato "AAAA-MM-DD" (ex.: "2026-12-05").',
      })
    }
    targetParts = parsePureDateJs(targetDate)
    referenceMonth = targetParts.getUTCFullYear() + '-' + pad2Js(targetParts.getUTCMonth() + 1)
  }
  summary.referenceMonth = referenceMonth

  const targetDay = catchUp ? 0 : targetParts.getUTCDate()

  // Último dia do mês de referência (due_day 29/30/31 em meses curtos).
  const refYear = parseInt(referenceMonth.substring(0, 4), 10)
  const refMonthNum = parseInt(referenceMonth.substring(5, 7), 10)
  const daysInRefMonth = new Date(Date.UTC(refYear, refMonthNum, 0)).getUTCDate()

  const planFeeMap = {}
  const planNameMap = {}
  try {
    const plans = app.findRecordsByFilter('plans', '', '-created', 500, 0)
    for (let p = 0; p < plans.length; p++) {
      planFeeMap[plans[p].id] = plans[p].getFloat('monthly_price')
      planNameMap[plans[p].id] = plans[p].getString('name')
    }
  } catch (err) {
    // sem planos, usa os valores fixos de tabela por nome
  }

  let students = []
  try {
    students = app.findRecordsByFilter('students', "status = 'ativo'", '-created', BATCH_LIMIT, 0)
  } catch (err) {
    return e.json(500, { success: false, message: 'Falha ao listar alunos: ' + err })
  }

  // Chave de família por aluno em objeto JS externo — goja não permite setar
  // propriedades em Records do PocketBase.
  const familyKeys = {}
  const guardianCounts = {}
  for (let i = 0; i < students.length; i++) {
    const g = normalizeNameJs(students[i].getString('guardian_name'))
    const key = g === '' ? '_individual_' + students[i].id : g
    familyKeys[students[i].id] = key
    if (guardianCounts[key] === undefined) guardianCounts[key] = 0
    guardianCounts[key]++
  }

  const existingByStudent = {}
  try {
    const existing = app.findRecordsByFilter(
      'charges',
      "reference_month = '" + referenceMonth + "' && status != 'cancelada'",
      '-created',
      BATCH_LIMIT,
      0,
    )
    for (let c = 0; c < existing.length; c++) {
      existingByStudent[existing[c].getString('student_id')] = true
    }
  } catch (err) {
    // campo reference_month pode estar vazio em bases antigas — segue o fluxo
  }

  let chargesCol = null
  let paymentsCol = null
  try {
    chargesCol = app.findCollectionByNameOrId('charges')
    paymentsCol = app.findCollectionByNameOrId('payments')
  } catch (err) {
    return e.json(500, { success: false, message: 'Falha ao carregar coleções: ' + err })
  }

  for (let i = 0; i < students.length; i++) {
    const student = students[i]
    summary.processedCount++

    const dueDay = student.getInt('due_day')
    if (!dueDay || dueDay <= 0) continue

    // Vencimento da competência: na janela normal é a data alvo exata; no
    // catch-up é o due_day composto no mês de referência (com clamp em meses
    // curtos), gerado somente se já venceu ou cai dentro da janela de 7 dias.
    let dueDatePure = ''
    if (catchUp) {
      const effDay = dueDay > daysInRefMonth ? daysInRefMonth : dueDay
      dueDatePure = referenceMonth + '-' + pad2Js(effDay)
      if (!limitPure || dueDatePure > limitPure) continue
    } else {
      if (targetDay !== dueDay) continue
      dueDatePure = targetDate
    }
    const dueDateIso = dueDatePure + ' 00:00:00.000Z'

    const planId = student.getString('plan_id')
    const studentFee = student.getFloat('monthly_fee')
    const planFee = planFeeMap[planId] || 0
    let planName = planNameMap[planId]
    if (planName === undefined) {
      try {
        planName = app.findRecordById('plans', planId).getString('name')
      } catch (_) {
        planName = ''
      }
    }

    const feeSuspended = student.getBool('fee_suspended')
    const lname = planName.toLowerCase()
    const isIsento = feeSuspended || planFee === 0 || lname.indexOf('isento') >= 0
    if (isIsento) {
      summary.skippedIsentoCount++
      continue
    }

    if (existingByStudent[student.id]) {
      summary.alreadyIssuedCount++
      continue
    }

    let baseAmount = 0
    if (studentFee > 0) {
      baseAmount = studentFee
    } else if (planFee > 0) {
      baseAmount = planFee
    } else if (lname.indexOf('sab') >= 0) {
      baseAmount = PLAN_SABADOS_FEE
    } else if (lname.indexOf('fam') >= 0) {
      baseAmount = PLAN_FAMILIA_FEE
    } else {
      baseAmount = PLAN_INTEGRAL_FEE
    }

    const isFamilyPlan =
      lname.indexOf('fam') >= 0 ||
      studentFee === PLAN_FAMILIA_FEE ||
      guardianCounts[familyKeys[student.id]] > 1
    const discount = isFamilyPlan ? FAMILY_DISCOUNT : 0

    const planLabel = planName !== '' ? planName : 'Integral'
    const description = 'Mensalidade ' + referenceMonth + ' — ' + planLabel

    try {
      const charge = new Record(chargesCol)
      charge.set('student_id', student.id)
      charge.set('description', description)
      charge.set('amount', baseAmount)
      charge.set('discount_amount', discount)
      charge.set('due_date', dueDateIso)
      charge.set('status', 'em_aberto')
      charge.set('reference_month', referenceMonth)
      app.save(charge)

      const payment = new Record(paymentsCol)
      payment.set('student_id', student.id)
      payment.set('charge_id', charge.id)
      payment.set('plan_id', planId)
      payment.set('amount', baseAmount)
      payment.set('discount_amount', discount)
      payment.set('due_date', dueDateIso)
      payment.set('status', 'pendente')
      app.save(payment)

      summary.createdCount++
    } catch (err) {
      summary.errors.push('Erro ao criar cobrança de ' + student.getString('name') + ': ' + err)
    }
  }

  const message =
    (catchUp ? 'Catch-up ' + referenceMonth : 'Cobranças de ' + summary.targetDate) +
    ': ' +
    summary.createdCount +
    ' criada(s), ' +
    summary.alreadyIssuedCount +
    ' já existente(s), ' +
    summary.skippedIsentoCount +
    ' isento(s), ' +
    summary.processedCount +
    ' aluno(s) avaliado(s).'

  return e.json(200, {
    success: true,
    summary: (catchUp ? 'catch_up=' : 'alvo=') + (catchUp ? referenceMonth : summary.targetDate),
    message: message,
    mode: catchUp ? 'catch_up' : 'janela',
    targetDueDate: summary.targetDate,
    referenceMonth: referenceMonth,
    processedCount: summary.processedCount,
    createdCount: summary.createdCount,
    alreadyIssuedCount: summary.alreadyIssuedCount,
    skippedIsentoCount: summary.skippedIsentoCount,
    errors: summary.errors,
  })
})
