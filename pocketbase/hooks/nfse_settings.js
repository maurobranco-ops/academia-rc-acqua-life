/// <reference path="../pb_data/types.d.ts" />
//
// NFS-e (Focus NFe) — teste de conexão com o token salvo nos settings.
// RC Acqua Life — rota GET /backend/v1/nfse/test-connection (aba "Nota Fiscal
// (NFS-e)" de /configuracoes).
//
//   • LÊ o token dos settings (nunca o devolve) e chama a Focus NFe DO SERVIDOR:
//       - com token, em HOMOLOGAÇÃO: GET {base}/v2/nfse/{referencia-inexistente}
//         com Basic Auth (usuário = token, senha vazia). Em homologação a rota
//         /v2/empresas NÃO existe (só há em produção) e respondia "Not Found"
//         mesmo com token válido. Interpretação:
//           401 → token RECUSADO (inválido/outro ambiente);
//           404 COM corpo JSON (ex. {"codigo":"registro_nao_encontrado"}) → o
//                servidor AUTENTICOU o token (a referência é que não existe)
//                → conexão OK;
//           outro status → erro legível com status + corpo.
//       - com token, em PRODUÇÃO: GET https://api.focusnfe.com.br/v2/empresas
//         (base correta conforme a doc — NÃO focusnfe.com.br).
//         200 → token aceito; 401 → token recusado; outro status → erro legível.
//       - sem token: GET {base}/v2/ceps?codigo_ibge=2508509&logradouro=Centro
//         (Bayeux-PB) — endpoint público de leitura, só para confirmar que a
//         Focus NFe está acessível (rede/DNS) de dentro do backend.
//   • Ambiente: homologacao → https://homologacao.focusnfe.com.br
//               producao   → https://api.focusnfe.com.br
//
// CONTRATO COM O FRONTEND (src/components/NfseSettingsTab.tsx): a resposta SEMPRE
// tem success/environment/environment_label/token_source/endpoint/http_status/
// message preenchidos, com http_status NUMÉRICO (0 quando a Focus não respondeu
// com um HTTP válido — nunca NaN/undefined, que quebravam a serialização JSON
// com "unsupported value: NaN" e deixavam a tela com "ambiente de undefined").
// Qualquer falha (rede recusada, timeout, DNS, TLS, erro inesperado do hook)
// vira uma MENSAGEM LEGÍVEL dentro de um JSON 200 — a rota nunca "estoura".
//
// Regras do JSVM (goja): SEM optional chaining; helpers EMBUTIDOS no callback;
// $http.send exige body stringificado (mesmo em GET) e timeout em milissegundos.
// Filtro de settings com aspas simples: value = "..." quebra o parser do PocketBase.

routerAdd('GET', '/backend/v1/nfse/test-connection', (e) => {
  // ==== helpers embutidos (invisíveis fora do callback) ======================

  function trim(v) {
    return String(v === undefined || v === null ? '' : v).trim()
  }

  // http_status SANITIZADO: NaN/undefined/negativo/estouro → 0. Nunca um valor
  // não numérico entra na resposta (era isso que quebrava o e.json com
  // "unsupported value: NaN" quando a Focus falhava sem status HTTP válido).
  function sanitizeStatus(value) {
    var n = Number(value)
    if (isNaN(n) || n < 0) return 0
    n = Math.floor(n)
    if (n > 999) n = n % 1000
    return n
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

  // Traduz o erro cru do $http.send (goja/Go) em português claro. O texto bruto
  // vai junto (entre parênteses) para não mascarar o erro real da Focus.
  function networkErrorToMessage(err) {
    var raw = trim(err)
    var low = raw.toLowerCase()
    var motivo = ''
    if (
      low.indexOf('timeout') >= 0 ||
      low.indexOf('tempo limite') >= 0 ||
      low.indexOf('deadline') >= 0
    ) {
      motivo = 'Tempo limite esgotado (timeout) — a Focus NFe não respondeu a tempo.'
    } else if (
      low.indexOf('refused') >= 0 ||
      low.indexOf('recusad') >= 0 ||
      low.indexOf('connection reset') >= 0
    ) {
      motivo = 'Conexão recusada — o servidor da Focus NFe não aceitou a conexão.'
    } else if (
      low.indexOf('no such host') >= 0 ||
      low.indexOf('dns') >= 0 ||
      low.indexOf('lookup') >= 0
    ) {
      motivo = 'Host não encontrado (DNS) — não foi possível resolver o endereço da Focus NFe.'
    } else if (
      low.indexOf('x509') >= 0 ||
      low.indexOf('certificate') >= 0 ||
      low.indexOf('tls') >= 0 ||
      low.indexOf('ssl') >= 0
    ) {
      motivo = 'Falha de certificado/TLS na conexão com a Focus NFe.'
    } else if (
      low.indexOf('proxy') >= 0 ||
      low.indexOf('route') >= 0 ||
      low.indexOf('unreachable') >= 0
    ) {
      motivo = 'Rede inacessível — o servidor não conseguiu alcançar a Focus NFe.'
    } else {
      motivo = 'Falha de rede/conexão ao contatar a Focus NFe.'
    }
    var detail = raw
    if (detail.length > 300) detail = detail.substring(0, 300)
    if (detail !== '') return motivo + ' Detalhe técnico: ' + detail
    return motivo
  }

  // ==== fim dos helpers =====================================================

  try {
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
        result.http_status = sanitizeStatus(resp ? resp.statusCode : 0)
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
            focusResponseToMessage(result.http_status, resp ? resp.raw : '')
        }
      } catch (errNoToken) {
        result.http_status = 0
        result.message = networkErrorToMessage(errNoToken) + ' (ambiente de ' + envLabel + ')'
      }
      if (result.message === '') {
        result.message = 'Resposta vazia da Focus NFe no ambiente de ' + envLabel + '.'
      }
      return e.json(200, result)
    }

    // ==== teste real ====
    // HOMOLOGAÇÃO: /v2/empresas não existe lá — valida o token com uma
    // referência de NFS-e que não existe (404 com JSON = autenticou).
    // PRODUÇÃO: GET /v2/empresas na base correta api.focusnfe.com.br.
    var testPath =
      environment === 'producao' ? '/v2/empresas' : '/v2/nfse/teste-conexao-inexistente'
    result.endpoint = baseUrl + testPath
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
      result.http_status = sanitizeStatus(resp ? resp.statusCode : 0)
      const focusDetail = focusResponseToMessage(result.http_status, resp ? resp.raw : '')
      // Corpo JSON? Em homologação, 404 COM corpo JSON significa que o servidor
      // autenticou o token (a referência consultada é que não existe).
      var rawBody = resp && resp.raw ? String(resp.raw) : ''
      var parsedBody = null
      try {
        parsedBody = JSON.parse(rawBody)
      } catch (errParse) {
        parsedBody = null
      }
      var hasJsonBody = parsedBody !== null && typeof parsedBody === 'object'
      if (result.http_status === 200) {
        result.success = true
        result.message =
          'Token aceito pela Focus NFe no ambiente de ' +
          envLabel +
          ' (GET ' +
          testPath +
          ' respondeu 200).'
      } else if (environment === 'homologacao' && result.http_status === 404 && hasJsonBody) {
        // O servidor da Focus aceitou a autenticação — o token é VÁLIDO; o 404
        // é só da referência inexistente consultada para o teste.
        result.success = true
        result.message =
          'Conexão OK com a Focus NFe no ambiente de Homologação (token aceito).' +
          (focusDetail !== '' ? ' Detalhe da Focus: ' + focusDetail : '')
      } else if (result.http_status === 401) {
        result.message =
          'Token RECUSADO pela Focus NFe (401): token inválido, sem permissão ou de outro ' +
          'ambiente. Confira se o token pertence ao ambiente de ' +
          envLabel +
          ' e se foi colado por completo.' +
          (focusDetail !== '' ? ' Detalhe da Focus: ' + focusDetail : '')
      } else if (result.http_status === 0) {
        // Resposta sem HTTP válido (não deveria ocorrer sem exceção, mas cobre
        // qualquer forma estranha de retorno do $http.send).
        result.message =
          'A Focus NFe não retornou um status HTTP válido no ambiente de ' +
          envLabel +
          '.' +
          (focusDetail !== '' ? ' Detalhe: ' + focusDetail : '')
      } else {
        result.message =
          'A Focus NFe respondeu ' +
          result.http_status +
          ' no ambiente de ' +
          envLabel +
          '. Detalhe: ' +
          (focusDetail !== '' ? focusDetail : 'sem corpo na resposta.')
      }
    } catch (errHttp) {
      result.http_status = 0
      result.message = networkErrorToMessage(errHttp) + ' (ambiente de ' + envLabel + ')'
    }

    if (result.message === '') {
      result.message = 'Resposta vazia da Focus NFe no ambiente de ' + envLabel + '.'
    }
    return e.json(200, result)
  } catch (errFatal) {
    // Rede de segurança: NENHUM erro inesperado do hook pode quebrar a
    // serialização JSON — sempre devolve um JSON legível para a tela.
    return e.json(200, {
      success: false,
      environment: 'homologacao',
      environment_label: 'Homologação',
      token_source: 'desconhecido',
      endpoint: '',
      http_status: 0,
      message:
        'Erro inesperado ao testar a conexão com a Focus NFe. Detalhe técnico: ' +
        trim(errFatal).substring(0, 300),
    })
  }
})
