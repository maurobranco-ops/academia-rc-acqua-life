// GATILHO ONE-SHOT DESCARTÁVEL — corrige os dados da quitação da Ana Júlia
// (charge ks0aq2rncev0mdc: pago em dia 05/12/2026, venc. 10/12/2026, mas saiu
// sem o desconto de pontualidade de −R$ 10). Ajusta cobrança, pagamento e
// transação de receita para 110 com desconto 10.
// Cada passo grava seu resultado em settings.tmp_fix_anajulia_log para poder
// ser verificado depois (os logs de runtime têm cota nesta rodada).
// REMOVER este arquivo após a validação.
cronAdd('tmp-fix-anajulia-2', '* * * * *', () => {
  const app = $app

  // guarda: só executa 1 vez
  try {
    const flag = app.findFirstRecordByFilter('settings', "key = 'tmp_fix_anajulia_done2'")
    if (flag) {
      return
    }
  } catch (_) {
    // sem flag ainda — segue
  }

  // limpa o log da rodada anterior
  try {
    const oldLog = app.findFirstRecordByFilter('settings', "key = 'tmp_fix_anajulia_log'")
    if (oldLog) {
      app.delete(oldLog)
    }
  } catch (_) {
    // sem log anterior — segue
  }

  let logText = ''
  const log = function (msg) {
    logText = logText + msg + ' | '
    try {
      const col = app.findCollectionByNameOrId('settings')
      let rec = null
      try {
        rec = app.findFirstRecordByFilter('settings', "key = 'tmp_fix_anajulia_log'")
      } catch (_) {
        rec = null
      }
      if (!rec) {
        rec = new Record(col)
        rec.set('key', 'tmp_fix_anajulia_log')
      }
      rec.set('value', logText)
      app.save(rec)
    } catch (err) {
      console.log('[tmp-fix-anajulia] falha ao gravar log: ' + err)
    }
  }

  // 1) cobrança
  try {
    const charge = app.findRecordById('charges', 'ks0aq2rncev0mdc')
    charge.set('amount', 110)
    charge.set('discount_amount', 10)
    app.save(charge)
    log('charge=ok')
  } catch (err) {
    log('charge=ERRO:' + err)
    return
  }

  // 2) pagamento vinculado
  try {
    const payments = app.findRecordsByFilter('payments', "charge_id = 'ks0aq2rncev0mdc'", '', 10, 0)
    for (let i = 0; i < payments.length; i++) {
      const pmt = payments[i]
      pmt.set('amount', 110)
      pmt.set('discount_amount', 10)
      app.save(pmt)
    }
    log('payment=ok(' + payments.length + ')')
  } catch (err) {
    log('payment=ERRO:' + err)
    return
  }

  // 3) transação de receita correspondente
  try {
    const tx = app.findRecordById('transactions', '4fktkgqy2omovot')
    tx.set('amount', 110)
    tx.set(
      'notes',
      'Pagamento de cobrança #ks0aq2rncev0mdc (Desconto pontualidade R$ 10,00 aplicado)',
    )
    app.save(tx)
    log('transaction=ok')
  } catch (err) {
    log('transaction=ERRO:' + err)
    return
  }

  // marca guarda SÓ depois de tudo certo
  try {
    const col = app.findCollectionByNameOrId('settings')
    const rec = new Record(col)
    rec.set('key', 'tmp_fix_anajulia_done2')
    rec.set('value', '1')
    app.save(rec)
    log('done')
  } catch (err) {
    console.log('[tmp-fix-anajulia] falha ao gravar guarda: ' + err)
  }
})
