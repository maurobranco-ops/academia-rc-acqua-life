/// <reference path="../pb_data/types.d.ts" />
//
// Propagação de valores de planos — RC Acqua Life.
//
// POST /backend/v1/plans/propagate-fees
// Chamada pelo frontend ao SALVAR um plano em /configuracoes (após o update do
// plano). Propaga o novo monthly_price para os alunos ATIVOS daquele plano:
//   - alunos que pagavam o valor cheio ANTIGO do plano passam a pagar o novo
//     valor cheio;
//   - plano Família: quem pagava (valor antigo − 10, desconto família) passa a
//     pagar (novo valor − 10); quem tinha mensalidade ABAIXO de R$ 100 NÃO
//     recebe o desconto família e fica com o novo valor cheio do plano;
//   - NÃO altera isentos (fee_suspended, situation 'isento', mensalidade 0) e
//     preserva valores personalizados (diferentes do padrão do plano);
//   - discounted_fee é recalculado junto (valor pago até o vencimento).
//
// Regras do JSVM (goja): SEM optional chaining; helpers EMBUTIDOS no callback;
// nunca setar propriedades custom em Record do PocketBase (usar variáveis); leitura
// somente com findRecordsByFilter (filtro string literal, sort literal, limite).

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

  const planId = String(body.plan_id || '')
  const oldPrice = Number(body.old_price)
  const newPrice = Number(body.new_price)

  if (planId === '') {
    return e.json(400, { success: false, message: 'plan_id é obrigatório.' })
  }
  if (isNaN(oldPrice) || isNaN(newPrice) || oldPrice < 0 || newPrice < 0) {
    return e.json(400, {
      success: false,
      message: 'old_price e new_price devem ser números válidos (>= 0).',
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

  // Alunos ATIVOS do plano.
  let students = []
  try {
    students = e.app.findRecordsByFilter(
      'students',
      "status = 'ativo' && plan_id = '" + planId + "'",
      'name',
      2000,
      0,
    )
  } catch (err) {
    return e.json(500, { success: false, message: 'Falha ao listar alunos: ' + err })
  }

  const summary = {
    success: true,
    plan: plan.getString('name'),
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
      const oldDiscounted = oldPrice - FAMILY_DISCOUNT
      if (feeEquals(fee, oldPrice)) {
        // Pagava o valor cheio do plano → passa a pagar o novo valor cheio.
        newFee = newPrice
      } else if (feeEquals(fee, oldDiscounted)) {
        // Desconto família: (valor antigo − 10) → (novo valor − 10).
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
      if (!feeEquals(fee, oldPrice)) {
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
