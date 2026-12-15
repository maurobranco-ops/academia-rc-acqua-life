// GATILHO ONE-SHOT DESCARTÁVEL — dispara o catch-up de dez/2026 60 segundos
// após o boot e remove a si mesmo (timeout). REMOVER este arquivo após a
// validação.
routerAdd('POST', '/backend/v1/_tmp_catchup_once', (e) => {
  return e.json(200, { ok: true })
})

cronAdd('tmp-catchup-once-2026-12', '* * * * *', () => {
  const app = $app

  // espera o minuto seguinte ao boot para não bater com o deploy
  const nowSec = Math.floor(Date.now() / 1000)
  const startSec = $os.getenv('TMP_START_SEC') || ''
  const start = parseInt(startSec, 10)
  if (isNaN(start) || nowSec < start + 60) {
    console.log('[tmp-once] aguardando (now=' + nowSec + ' start=' + startSec + ')')
    return
  }

  // guarda: só executa 1 vez
  try {
    const flag = app.findFirstRecordByFilter('settings', "key = 'tmp_catchup_once_done2'")
    if (flag) {
      console.log('[tmp-once] guarda ativa, saindo.')
      return
    }
  } catch (_) {
    // sem flag ainda — segue
  }

  // marca guarda ANTES de chamar, para rodar só uma vez mesmo que a chamada falhe
  try {
    const col = app.findCollectionByNameOrId('settings')
    const rec = new Record(col)
    rec.set('key', 'tmp_catchup_once_done2')
    rec.set('value_text', '1')
    app.save(rec)
  } catch (err) {
    console.log('[tmp-once] falha ao gravar guarda: ' + err)
    return
  }

  // conta admin semeada na migration 0002
  let admin = null
  try {
    admin = app.findAuthRecordByEmail('_pb_users_auth_', 'maurobranco@incidesolar.com.br')
  } catch (err) {
    console.log('[tmp-once] conta admin não encontrada: ' + err)
    return
  }

  let token = ''
  try {
    token = admin.newAuthToken()
  } catch (err) {
    console.log('[tmp-once] falha ao gerar token: ' + err)
    return
  }

  const selfUrl = $os.getenv('PB_INSTANCE_URL')
  if (!selfUrl) {
    console.log('[tmp-once] PB_INSTANCE_URL ausente.')
    return
  }

  try {
    const resp = $http.send({
      url: selfUrl + '/backend/v1/recurring-billing/run-now',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: token,
      },
      body: JSON.stringify({ catch_up: true, reference_month: '2026-12' }),
    })
    console.log('[tmp-once] status=' + resp.status + ' body=' + resp.raw)
  } catch (err) {
    console.log('[tmp-once] erro na chamada: ' + err)
    return
  }
})
