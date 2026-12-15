/// <reference path="../pb_data/types.d.ts" />
//
// Propagação de valores de planos — RC Acqua Life.
//
// POST /backend/v1/plans/propagate-fees
// Chamada pelo frontend ao SALVAR um plano em /configuracoes (após o update do
// plano — inclusive quando o preço salvo é IGUAL ao anterior, para curar
// defasagem de dados de antes da propagação existir).
//
// Em vez de confiar apenas no old_price do corpo, detecta o valor mais comum
// (moda) de monthly_fee entre os alunos ATIVOS do plano e o trata como "valor
// padrão antigo":
//   - alunos que pagavam a moda passam a pagar o novo valor cheio do plano;
//   - plano Família: também trata (moda − 10) como padrão de desconto família —
//     quem pagava moda−10 passa a pagar (novo valor − 10); quem tinha
//     mensalidade ABAIXO de R$ 100 NÃO recebe o desconto família e fica com o
//     novo valor cheio do plano;
//   - old_price do corpo da requisição é apenas FALLBACK, quando não há alunos
//     suficientes para detectar um padrão;
//   - NÃO altera isentos (fee_suspended, situation 'isento', mensalidade 0) e
//     preserva valores personalizados (diferentes da moda e moda−10);
//   - discounted_fee é recalculado junto (valor pago até o vencimento).
//
// Regras do JSVM (goja): SEM optional chaining; helpers EMBUTIDOS no callback;
// nunca setar propriedades custom em Record do PocketBase (usar variáveis);
// lookup maps com new Map() (.get/.set, nunca objeto indexado por variável);
// leitura somente com findRecordsByFilter (filtro literal, sort literal, limite).

routerAdd('POST', '/backend/v1/plans/propagate-fees', (e) => {
  // ==== helpers embutidos (invisíveis fora do callback) ======================
  function feeEquals(a, b) {
    return Math.abs(Number(a) - Number(b)) < 0.005
  }

  const info = e.requestInfo()
  if (!info.auth || info.auth.id === '') {
    return e.json(401, { success: false, message: 'Autenticação necessária.' })
  }

  let body = {}
  try {
    if (info.body) body = info.body
  } catch (_) {
    body = {}
  }

  const planIdRaw = String(body.plan_id || '')
  const planId = planIdRaw.replace(/'/g, '')
  const oldPriceBody = Number(body.old_price)
  const newPrice = Number(body.new_price)

  if (planId === '') {
    return e.json(400, { success: false, message: 'plan_id é obrigatório.' })
  }
  if (isNaN(newPrice) || newPrice < 0) {
    return e.json(400, {
      success: false,
      message: 'new_price deve ser um número válido (>= 0).',
    })
  }

  let plan = null
  try {
    plan = e.app.findRecordById('plans', planId)
  } catch (_) {
    return e.json(404, { success: false, message: 'Plano não encontrado.' })
  }

  const planName = (plan.getString('name') || '').toLowerCase()
  const isFamilyPlan = planName.indexOf('fam') >= 0
  const FAMILY_DISCOUNT = 10

  // Alunos ATIVOS do plano (paginado, sem findAllRecords/$app.db()).
  let students = []
  let offset = 0
  const PAGE = 500
  while (true) {
    let page = []
    try {
      page = e.app.findRecordsByFilter(
        'students',
        "status = 'ativo' && plan_id = '" + planId + "'",
        'name',
        PAGE,
        offset,
      )
    } catch (err) {
      return e.json(500, { success: false, message: 'Falha ao listar alunos: ' + err })
    }
    for (let p = 0; p < page.length; p++) students.push(page[p])
    if (page.length < PAGE || students.length >= 10000) break
    offset += PAGE
  }

  // ==== detecção do padrão (moda) entre os alunos ativos ====================
  // Contagem por valor de mensalidade (isentos ficam fora da moda).
  const feeCounts = new Map() // chave "x.xx" → { count, value }
  const distinctFees = []
  for (let i = 0; i < students.length; i++) {
    const st = students[i]
    if (st.getBool('fee_suspended')) continue
    const situation = (st.getString('situation') || '').toLowerCase()
    if (situation === 'isento') continue
    const f = st.getFloat('monthly_fee')
    if (!(f > 0)) continue
    const key = f.toFixed(2)
    if (!feeCounts.has(key)) {
      feeCounts.set(key, { count: 0, value: f })
      distinctFees.push(f)
    }
    const entry = feeCounts.get(key)
    entry.count = entry.count + 1
  }

  // Moda simples: valor mais comum (empate → valor MAIOR, que costuma ser o
  // valor cheio do plano; o desconto família continua coberto pela regra −10).
  let modeFee = 0
  let modeCount = 0
  for (let i = 0; i < distinctFees.length; i++) {
    const f = distinctFees[i]
    const c = feeCounts.get(f.toFixed(2)).count
    if (c > modeCount || (c === modeCount && f > modeFee)) {
      modeFee = f
      modeCount = c
    }
  }

  // No plano Família, a moda pode recair no valor com desconto: agrupa os
  // pares (valor cheio, valor cheio − 10) e escolhe o par mais comum.
  if (isFamilyPlan && distinctFees.length > 0) {
    let pairFee = modeFee
    let pairScore = -1
    for (let i = 0; i < distinctFees.length; i++) {
      const f = distinctFees[i]
      const full = feeCounts.get(f.toFixed(2)).count
      const discountedKey = (f - FAMILY_DISCOUNT).toFixed(2)
      const discounted = feeCounts.has(discountedKey) ? feeCounts.get(discountedKey).count : 0
      const score = full + discounted
      if (score > pairScore || (score === pairScore && f > pairFee)) {
        pairFee = f
        pairScore = score
      }
    }
    modeFee = pairFee
  }

  // old_price do corpo é fallback quando a detecção não encontra padrão.
  const oldStandard =
    modeCount > 0 ? modeFee : isNaN(oldPriceBody) || oldPriceBody < 0 ? 0 : oldPriceBody

  const summary = {
    success: true,
    plan: plan.getString('name'),
    detected_pattern: oldStandard,
    detected_from_students: modeCount,
    used_fallback_old_price: modeCount === 0,
    updated: 0,
    skipped_isento: 0,
    skipped_custom: 0,
    details: [],
  }

  for (let i = 0; i < students.length; i++) {
    const st = students[i]

    // Isentos: nunca alterados (mensalidade suspensa, situação isento ou R$ 0).
    if (st.getBool('fee_suspended')) {
      summary.skipped_isento++
      continue
    }
    const situation = (st.getString('situation') || '').toLowerCase()
    if (situation === 'isento') {
      summary.skipped_isento++
      continue
    }
    const fee = st.getFloat('monthly_fee')
    if (!(fee > 0)) {
      summary.skipped_isento++
      continue
    }

    let newFee = 0
    let hasFamilyDiscount = false

    if (isFamilyPlan) {
      const oldDiscounted = oldStandard - FAMILY_DISCOUNT
      if (oldStandard > 0 && feeEquals(fee, oldStandard)) {
        // Pagava o valor cheio do plano → passa a pagar o novo valor cheio.
        newFee = newPrice
      } else if (oldDiscounted > 0 && feeEquals(fee, oldDiscounted)) {
        // Desconto família: (padrão antigo − 10) → (novo valor − 10).
        newFee = newPrice - FAMILY_DISCOUNT
        hasFamilyDiscount = true
      } else if (fee < 100) {
        // Regra do usuário: no plano Família, mensalidade abaixo de R$ 100
        // não recebe desconto família — fica com o novo valor cheio.
        newFee = newPrice
      } else {
        // Valor personalizado (acima do padrão): preservado.
        summary.skipped_custom++
        continue
      }
    } else {
      if (!(oldStandard > 0) || !feeEquals(fee, oldStandard)) {
        // Valor personalizado: preservado.
        summary.skipped_custom++
        continue
      }
      newFee = newPrice
    }

    if (newFee < 0) newFee = 0
    if (feeEquals(fee, newFee)) continue // nada a mudar

    st.set('monthly_fee', newFee)
    // discounted_fee = valor pago até o vencimento (desconto família quando
    // aplicável; sem desconto nos demais casos).
    st.set('discounted_fee', hasFamilyDiscount ? newFee : newPrice)
    try {
      e.app.save(st)
    } catch (errSave) {
      summary.details.push({
        name: st.getString('name'),
        error: String(errSave),
      })
      continue
    }
    summary.updated++
    summary.details.push({
      id: st.id,
      name: st.getString('name'),
      from: fee,
      to: newFee,
    })
  }

  return e.json(200, summary)
})
