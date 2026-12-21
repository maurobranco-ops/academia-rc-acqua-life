// pocketbase/hooks/nfse_settings.js
// RC Acqua Life — NFS-e (Focus NFe): teste de conexão com o token salvo nos settings.
//
// GET /backend/v1/nfse/test-connection?environment=homologacao|producao[&token=...]
//   - Autenticado (usuário da academia). LÊ o token dos settings (nunca devolve
//     o token na resposta) e chama a Focus NFe DO SERVIDOR:
//       • com token: GET {base}/v2/empresas com Basic Auth (usuário = token, senha vazia).
//         200 → token aceito; 401 → token recusado; outro status → erro.
//       • sem token: GET {base}/v2/ceps?codigo_ibge=2508509&logradouro=Centro
//         (Bayeux-PB) — endpoint público de leitura, usado só para confirmar
//         que a Focus NFe está acessível (rede/DNS) de dentro do backend.
//   - Ambiente: homologacao → https://homologacao.focusnfe.com.br
//               producao   → https://api.focusnfe.com.br
//
// Regras do JSVM (goja): SEM optional chaining; helpers EMBUTIDOS no callback;
// $http.send exige body stringificado (mesmo em GET) e timeout em milissegundos.
// Filtro de settings com aspas simples: value = "..." quebra o parser do PocketBase.

routerAdd('GET', '/backend/v1/nfse/test-connection', (e) => {
  // ==== helpers embutidos (invisíveis fora do callback) ======================
  function trim(v) {
    return String(v === undefined || v === null ? '' : v).trim()
  }

  function settingsToken(app, env) {
    var key = env === 'producao' ? 'nfse_focus_token_producao' : 'nfse_focus_token_homologacao'
    try {
      var recs = app.findRecordsByFilter('settings', "key = '" + key + "'", '', 1, 0)
      if (recs.length > 0) return trim(recs[0].getString('value'))
    } catch (err) {
      console.log('[nfse-test] settings ' + key + ': ' + err)
    }
    return ''
  }

  function focusResponseToMessage(status, raw) {
    if (!raw) return ''
    var parsed = null
    try {
      parsed = JSON.parse(raw)
    } catch (errParsed) {
      parsed = null
    }
    if (parsed && typeof parsed === 'object') {
      var msg = parsed.mensagem || parsed.message || parsed.error || parsed.erro || ''
      if (msg) return String(msg)
      if (parsed.errors) {
        var first = parsed.errors[Object.keys(parsed.errors)[0]]
        if (first) return String(first)
      }
      if (Array.isArray(parsed) && parsed.length > 0 && parsed[0] && parsed[0].mensagem) {
        return String(parsed[0].mensagem)
      }
    }
    var short = trim(raw)
    if (short.length > 300) short = short.substring(0, 300)
    return short
  }

  // ==== fim dos helpers =====================================================

  const info = e.requestInfo()
  if (!info.auth || info.auth.id === '') {
    return e.json(401, { success: false, message: 'Autenticação necessária.' })
  }

  const envParam = trim(info.query ? info.query.environment : '')
  const environment = envParam === 'producao' ? 'producao' : 'homologacao'
  const baseUrl =
    environment === 'producao'
      ? 'https://api.focusnfe.com.br'
      : 'https://homologacao.focusnfe.com.br'
  const envLabel = environment === 'producao' ? 'Produção' : 'Homologação'

  const tokenParam = trim(info.query ? info.query.token : '')
  const hasTokenParam = tokenParam !== ''
  const token = hasTokenParam ? tokenParam : settingsToken(e.app, environment)

  const result = {
    success: false,
    environment: environment,
    environment_label: envLabel,
    token_source: hasTokenParam ? 'parametro' : 'settings',
    endpoint: '',
    http_status: 0,
    message: '',
  }

  if (token === '') {
    result.endpoint = baseUrl + '/v2/ceps?codigo_ibge=2508509&logradouro=Centro'
    try {
      const resp = $http.send({
        url: result.endpoint,
        method: 'GET',
        headers: { accept: 'application/json' },
        body: JSON.stringify({}),
        timeout: 15000,
      })
      result.http_status = resp.status % 1000
      if (result.http_status === 200) {
        result.success = true
        result.message =
          'A Focus NFe respondeu no ambiente de ' +
          envLabel +
          ', mas nenhum token está salvo nos settings. Cole o token e teste novamente.'
      } else {
        result.message =
          'A Focus NFe respondeu ' +
          result.http_status +
          ' no ambiente de ' +
          envLabel +
          ' para uma consulta sem token. Detalhe: ' +
          focusResponseToMessage(result.http_status, resp.raw)
      }
    } catch (errNoToken) {
      result.message = 'Falha de rede ao contatar a Focus NFe: ' + errNoToken
    }
    return e.json(200, result)
  }

  // ==== teste real: GET /v2/empresas com Basic Auth (usuário = token, senha vazia)
  result.endpoint = baseUrl + '/v2/empresas'
  // Basic Auth do JSVM: btoa não existe no goja — monta o Base64 manualmente.
  const base64chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  function base64Encode(input) {
    var str = String(input)
    var output = ''
    for (var i = 0; i < str.length; i += 3) {
      var b1 = str.charCodeAt(i)
      var b2 = i + 1 < str.length ? str.charCodeAt(i + 1) : NaN
      var b3 = i + 2 < str.length ? str.charCodeAt(i + 2) : NaN
      var enc1 = b1 >> 2
      var enc2 = ((b1 & 3) << 4) | (isNaN(b2) ? 0 : b2 >> 4)
      var enc3 = isNaN(b2) ? 64 : ((b2 & 15) << 2) | (isNaN(b3) ? 0 : b3 >> 6)
      var enc4 = isNaN(b3) ? 64 : b3 & 63
      output +=
        base64chars.charAt(enc1) +
        base64chars.charAt(enc2) +
        base64chars.charAt(enc3) +
        base64chars.charAt(enc4)
    }
    return output
  }
  const basic = 'Basic ' + base64Encode(token + ':')

  try {
    const resp = $http.send({
      url: result.endpoint,
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: basic,
      },
      body: JSON.stringify({}),
      timeout: 15000,
    })
    result.http_status = resp.status % 1000
    if (result.http_status === 200) {
      result.success = true
      result.message =
        'Token aceito pela Focus NFe no ambiente de ' +
        envLabel +
        ' (GET /v2/empresas respondeu 200).'
    } else if (result.http_status === 401) {
      result.message =
        'Token RECUSADO pela Focus NFe (401) no ambiente de ' +
        envLabel +
        '. Confira se o token pertence a este ambiente e se foi colado por completo. Detalhe: ' +
        focusResponseToMessage(result.http_status, resp.raw)
    } else {
      result.message =
        'A Focus NFe respondeu ' +
        result.http_status +
        ' no ambiente de ' +
        envLabel +
        '. Detalhe: ' +
        focusResponseToMessage(result.http_status, resp.raw)
    }
  } catch (errHttp) {
    result.message = 'Falha de rede ao contatar a Focus NFe: ' + errHttp
  }

  return e.json(200, result)
})
