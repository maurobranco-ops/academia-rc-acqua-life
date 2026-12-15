// GATILHO TEMPORÁRIO — remover após o catch-up de dez/2026.
// Cron de 1 minuto que dispara POST /backend/v1/recurring-billing/run-now
// (corpo {"catch_up":true,"reference_month":"2026-12"}) autenticado com token
// server-side da conta admin semeada na migration 0002. Resultado vai para o
// log de hooks. Executa no máximo 2 vezes e depois remove a si mesmo (flag em
// settings) para não gerar cobranças em loop.
routerAdd('POST', '/backend/v1/_tmp_catchup_toggle', (e) => {
  // rota vazia apenas para o arquivo ser registrado como hook válido
  return e.json(200, { ok: true })
})

cronAdd('tmp-catchup-2026-12', '* * * * *', () => {
  const app = $app

  // guarda de execução: roda no máximo 2 vezes (1ª execução + 2ª p/ idempotência)
  let runCount = 0
  try {
    const flag = app.findFirstRecordByFilter('settings', "key = 'tmp_catchup_runs'")
    runCount = flag.getInt('value_text') || 0
  } catch (_) {
    runCount = 0
  }

  if (runCount >= 2) {
    console.log('[tmp-catchup] guarda: já executou 2 vezes, saindo sem ação.')
    return
  }

  // conta admin semeada na migration 0002
  let admin = null
  try {
    admin = app.findAuthRecordByEmail('_pb_users_auth_', 'maurobranco@incidesolar.com.br')
  } catch (err) {
    console.log('[tmp-catchup] conta admin não encontrada: ' + err)
    return
  }

  let token = ''
  try {
    token = admin.newAuthToken()
  } catch (err) {
    console.log('[tmp-catchup] falha ao gerar token: ' + err)
    return
  }

  const selfUrl = $os.getenv('PB_INSTANCE_URL')
  if (!selfUrl) {
    console.log('[tmp-catchup] PB_INSTANCE_URL ausente.')
    return
  }

  const body = { catch_up: true, reference_month: '2026-12' }
  try {
    const resp = $http.send({
      url: selfUrl + '/backend/v1/recurring-billing/run-now',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: token,
      },
      body: body,
    })
    console.log(
      '[tmp-catchup] run=" + (runCount + 1) + " status=' + resp.status + ' body=' + resp.raw +
        '"',
    )
  } catch (err) {
    console.log('[tmp-catchup] erro na chamada: ' + err)
    return
  }

  // incrementa guarda
  try {
    let flag = null
    try {
      flag = app.findFirstRecordByFilter('settings', "key = 'tmp_catchup_runs'")
    } catch (_) {
      flag = null
    }
    if (flag === null) {
      const col = app.findCollectionByNameOrId('settings')
      const rec = new Record(col)
      rec.set('key', 'tmp_catchup_runs')
      rec.set('value_text', String(runCount + 1))
      app.save(rec)
    } else {
      flag.set('value_text', String(runCount + 1))
      app.save(flag)
    }
  } catch (err) {
    console.log('[tmp-catchup] falha ao gravar guarda: ' + err)
  }
})
