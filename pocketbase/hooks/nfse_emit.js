/// <reference path="../pb_data/types.d.ts" />
//
// Emissão de NFS-e na quitação de cobranças (Focus NFe) — RC Acqua Life.
// Parte 1/2 do recurso (backend apenas; Parte 2 = tela de Cobranças).
//
// QUANDO EMITE (hook onRecordUpdate em charges):
//   • a cobrança acabou de ficar status='paga' (transição em_aberto/vencida
//     → paga) E tem forma de pagamento DIFERENTE de espécie;
//   • valor (amount, já líquido de desconto) > 0;
//   • cobrança cancelada NUNCA emite.
// ESPÉCIE: não emite automaticamente — grava nfse_status='nao_solicitada'
// (a Parte 2 pergunta ao usuário se deseja emitir; a rota de reemissão
// também emite notas para essas cobranças).
//
// COMO EMITE: POST {base}/v2/nfse?ref={id da cobrança} (Focus NFe v2, Basic
// Auth com o token) e corpo JSON no formato documentado:
//   • prestador: CNPJ/IM/codigo_municipio salvos na aba NFS-e (settings
//     nfse_prestador_cnpj, nfse_prestador_inscricao_municipal,
//     nfse_prestador_codigo_municipio — a aba atual grava razao_social/cnae/
//     regime; cnpj/im/codigo_municipio ficam pendentes na Parte 2);
//   • tomador: responsável do aluno (razao_social, cpf, email, endereco);
//   • servico: item_lista_servico, cnae, codigo_tributario_municipio,
//     discriminacao ("Mensalidade <aluno>") e valor_servicos.
// ref = id da cobrança: a mesma cobrança nunca gera duas notas (a Focus
// devolve a nota existente quando o ref já foi emitido — reemissão segura).
// Ambiente pelo SELETOR da aba NFS-e (settings nfse_ambiente):
//   homologacao → https://homologacao.focusnfe.com.br
//   producao    → https://api.focusnfe.com.br
// Resposta imediata da Focus (201): status processando_autorizacao + numero_rps.
// A autorização sai DEPOIS (processamento assíncrono) — a Parte 2 consulta
// GET /v2/nfse/{ref} para obter numero, codigo_verificador, data_emissao e PDF.
// Enquanto isso, a nota fica nfse_status='pendente' (ou 'erro' em falha).
//
// CONTRATO DE FALHA: falha na nota NUNCA trava a quitação — o hook nunca
// lança nem retorna erro para o update original; em falha grava
// nfse_status='erro' (ou 'pendente' em falha de rede) e nfse_erro com
// mensagem legível em português.
//
// REEMISSÃO: rota autenticada POST /backend/v1/nfse/reemitir/{id} — para
// cobrança quitada com nfse_status pendente|erro|nao_solicitada, envia a
// emissão de novo (mesmo ref) e devolve o resultado JSON.
//
// Regras do JSVM (goja): SEM optional chaining; helpers EMBUTIDOS em cada
// callback (top-level não é visível dentro de callbacks); $http.send com
// body: JSON.stringify(obj) e status HTTP em resp.statusCode; nunca setar
// propriedades custom em Record; filtro de settings com aspas simples
// (value = "..." quebra o parser do PocketBase).

// ==== hook: quitação de cobrança (onRecordUpdate em charges) ================
onRecordUpdate((e) => {
  var record = e.record

  // ==== helpers embutidos (invisíveis fora do callback) =====================
  function trim(v) {
    return String(v === undefined || v === null ? '' : v).trim()
  }

  function sanitizeStatus(value) {
    var n = Number(value)
    if (isNaN(n) || n < 0) return 0
    n = Math.floor(n)
    if (n > 999) n = n % 1000
    return n
  }

  function settingsValue(appRef, key) {
    try {
      var recs = appRef.findRecordsByFilter('settings', "key = '" + key + "'", '', 1, 0)
      if (recs.length > 0) return trim(recs[0].getString('value'))
    } catch (err) {
      console.log('[nfse-emit] settings ' + key + ': ' + err)
    }
    return ''
  }

  // Basic Auth do JSVM: btoa não existe no goja — Base64 manual
  // (mesma implementação do nfse_settings.js).
  function base64Encode(input) {
    var base64chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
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

  // Erro de rede do $http.send traduzido em português (mesma regra do
  // nfse_settings.js — o texto bruto vai entre parênteses).
  function networkErrorToMessage(err) {
    var raw = trim(err)
    var low = raw.toLowerCase()
    var motivo = ''
    if (low.indexOf('timeout') >= 0 || low.indexOf('deadline') >= 0) {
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

  // Primeira mensagem legível de um corpo da Focus (objeto com "errors" em
  // forma de mapa {campo: [msgs]}, mensagem direta ou texto cru).
  function focusErrorToMessage(raw) {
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
        var keys = Object.keys(parsed.errors)
        for (var k = 0; k < keys.length; k++) {
          var val = parsed.errors[keys[k]]
          if (Array.isArray(val) && val.length > 0) return keys[k] + ': ' + String(val[0])
          if (val) return keys[k] + ': ' + String(val)
        }
      }
    }
    var short = trim(raw)
    if (short.length > 300) short = short.substring(0, 300)
    return short
  }

  function onlyDigits(v) {
    return trim(v).replace(/[^0-9]/g, '')
  }

  // Grava os campos da nota na cobrança (nunca lança — gravação é best-effort
  // e não pode mascarar a falha que está sendo registrada).
  function saveChargeFields(rec) {
    try {
      e.app.save(rec)
    } catch (errSave) {
      console.log('[nfse-emit] falha ao gravar campos da nota em ' + rec.id + ': ' + errSave)
    }
  }

  // ==== início da emissão ===================================================
  var chargeId = record.id
  var status = record.getString('status')

  // Só reage à transição para "paga" (quitação). As regravações do próprio
  // hook (nfse_status/nfse_*) não mudam o status da cobrança, então não
  // re-disparam; por segurança, ignora updates em que o status não mudou.
  var originalStatus = record.original().getString('status')
  if (status !== 'paga' || originalStatus === 'paga') {
    e.next()
    return
  }

  var paidMethod = record.getString('paid_method')
  var amount = record.getFloat('amount')

  // Guardas: valor zero ou espécie (cancelada também cai aqui — cancelada
  // nunca passa por "paga", mas a guarda dupla não custa nada).
  if (!(amount > 0) || status === 'cancelada') {
    e.next()
    return
  }

  // Quitação em ESPÉCIE: marca nao_solicitada e nunca emite automaticamente.
  if (paidMethod === 'especie') {
    if (record.getString('nfse_status') === '') {
      record.set('nfse_status', 'nao_solicitada')
      // Sem save() aqui: o e.next() do update original já grava o record com
      // os campos setados neste handler.
    }
    e.next()
    return
  }

  // ==== ambiente e token pelo seletor da aba NFS-e ==========================
  var ambiente = settingsValue(e.app, 'nfse_ambiente')
  var environment = ambiente === 'producao' ? 'producao' : 'homologacao'
  var baseUrl =
    environment === 'producao'
      ? 'https://api.focusnfe.com.br'
      : 'https://homologacao.focusnfe.com.br'
  var envLabel = environment === 'producao' ? 'produção' : 'homologação'
  var tokenKey =
    environment === 'producao' ? 'nfse_focus_token_producao' : 'nfse_focus_token_homologacao'
  var token = settingsValue(e.app, tokenKey)
  if (token === '') {
    // Sem token configurado: pendente_credenciais, legível, SEM travar nada.
    record.set('nfse_status', 'pendente_credenciais')
    record.set(
      'nfse_erro',
      'Token da Focus NFe não configurado para o ambiente de ' + envLabel + '.',
    )
    e.next()
    return
  }

  // ==== prestador (aba NFS-e de /configuracoes) ============================
  var prestadorCnpj = onlyDigits(settingsValue(e.app, 'nfse_prestador_cnpj'))
  var prestadorIM = onlyDigits(settingsValue(e.app, 'nfse_prestador_inscricao_municipal'))
  var prestadorCodMun = onlyDigits(settingsValue(e.app, 'nfse_prestador_codigo_municipio'))

  if (prestadorCnpj === '') {
    record.set('nfse_status', 'pendente_credenciais')
    record.set(
      'nfse_erro',
      'CNPJ do prestador não configurado — preencha a aba NFS-e em /configuracoes.',
    )
    e.next()
    return
  }

  // ==== tomador: responsável do aluno ======================================
  var studentName = ''
  var guardianName = ''
  var guardianCpf = ''
  var guardianEmail = ''
  var guardianCep = ''
  var guardianLogradouro = ''
  var guardianNumero = ''
  var guardianComplemento = ''
  var guardianBairro = ''
  var guardianCodMunicipio = ''
  var guardianUf = ''
  var chargeDescription = record.getString('description')
  try {
    var student = e.app.findRecordById('students', record.getString('student_id'))
    studentName = student.getString('name')
    guardianName = student.getString('guardian_name')
    guardianCpf = student.getString('guardian_cpf')
    guardianEmail = student.getString('guardian_email')
    guardianCep = student.getString('cep')
    guardianLogradouro = student.getString('street')
    guardianNumero = student.getString('street_number')
    guardianComplemento = student.getString('complement')
    guardianBairro = student.getString('neighborhood')
    guardianCodMunicipio = student.getString('codigo_municipio')
    guardianUf = student.getString('uf')
  } catch (errStudent) {
    console.log('[nfse-emit] aluno da cobrança ' + chargeId + ': ' + errStudent)
  }
  if (guardianName === '') guardianName = studentName
  if (guardianName === '') guardianName = 'Consumidor Final'

  // Discriminação da nota: descrição da cobrança com o aluno.
  var discriminacao = chargeDescription
  if (studentName !== '' && discriminacao.indexOf(studentName) < 0) {
    discriminacao = discriminacao + ' — Aluno: ' + studentName
  }
  if (discriminacao === '') discriminacao = 'Mensalidade academia'

  // ==== montagem do corpo (formato v2 da Focus NFe) ========================
  var payload = {
    data_emissao: new Date().toISOString().substring(0, 10),
    // indDest (obrigatório no XSD nacional desde 24/11/2026): '0' = o
    // destinatário é o próprio tomador (emitimos para o responsável que paga).
    indicador_destinatario: '0',
    prestador: {
      cnpj: prestadorCnpj,
    },
    tomador: {
      razao_social: guardianName,
      cpf: onlyDigits(guardianCpf),
      email: guardianEmail,
      endereco: {
        logradouro: guardianLogradouro,
        numero: guardianNumero,
        complemento: guardianComplemento,
        bairro: guardianBairro,
        cep: onlyDigits(guardianCep),
        uf: guardianUf,
      },
    },
    servico: {
      item_lista_servico: settingsValue(e.app, 'nfse_prestador_item_lista_servico'),
      cnae: settingsValue(e.app, 'nfse_prestador_cnae'),
      discriminacao: discriminacao,
      iss_retido: 'false',
      valor_servicos: amount,
    },
  }
  if (prestadorIM !== '') payload.prestador.inscricao_municipal = prestadorIM
  if (prestadorCodMun !== '') payload.prestador.codigo_municipio = prestadorCodMun
  if (guardianCodMunicipio !== '') payload.tomador.endereco.codigo_municipio = guardianCodMunicipio

  // Marca ENVIANDO antes de chamar a Focus (estado visível na tela; se a
  // requisição cair no meio, fica claro que a nota ficou a caminho).
  record.set('nfse_status', 'enviando')
  record.set('nfse_erro', '')

  var basic = 'Basic ' + base64Encode(token + ':')
  var url = baseUrl + '/v2/nfse?ref=' + encodeURIComponent('nfse-charge-' + chargeId)

  try {
    var resp = $http.send({
      url: url,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: basic,
      },
      body: JSON.stringify(payload),
      timeout: 30000,
    })
    var httpStatus = sanitizeStatus(resp ? resp.statusCode : 0)
    var rawBody = resp && resp.raw ? String(resp.raw) : ''

    var parsed = null
    try {
      parsed = JSON.parse(rawBody)
    } catch (errParse) {
      parsed = null
    }
    var focusStatus = parsed && typeof parsed === 'object' ? trim(parsed.status) : ''
    var focusNumeroRps =
      parsed &&
      typeof parsed === 'object' &&
      parsed.numero_rps !== undefined &&
      parsed.numero_rps !== null
        ? String(parsed.numero_rps)
        : ''
    var focusNumero =
      parsed && typeof parsed === 'object' && parsed.numero !== undefined && parsed.numero !== null
        ? String(parsed.numero)
        : ''
    var focusCodVerif =
      parsed &&
      typeof parsed === 'object' &&
      parsed.codigo_verificador !== undefined &&
      parsed.codigo_verificador !== null
        ? String(parsed.codigo_verificador)
        : ''
    var focusDataEmissao =
      parsed &&
      typeof parsed === 'object' &&
      parsed.data_emissao !== undefined &&
      parsed.data_emissao !== null
        ? String(parsed.data_emissao)
        : ''
    var focusPdf =
      parsed &&
      typeof parsed === 'object' &&
      parsed.caminho_pdf_nota_fiscal !== undefined &&
      parsed.caminho_pdf_nota_fiscal !== null
        ? String(parsed.caminho_pdf_nota_fiscal)
        : ''

    var errMessage = ''
    if (httpStatus >= 400 || httpStatus === 0) {
      errMessage = focusErrorToMessage(rawBody)
      if (errMessage === '') {
        errMessage =
          'A Focus NFe respondeu ' + (httpStatus === 0 ? 'sem status HTTP' : httpStatus) + '.'
      }
      if (
        parsed &&
        typeof parsed === 'object' &&
        (focusStatus === 'erro_autorizacao' || focusStatus === 'erro')
      ) {
        var sefazMsg = trim(parsed.mensagem_sefaz || parsed.erro_sefaz || '')
        if (sefazMsg !== '') errMessage = 'A prefeitura recusou a nota: ' + sefazMsg
      }
    }

    if (
      focusStatus === 'autorizado' ||
      (httpStatus < 400 && httpStatus !== 0 && focusNumero !== '')
    ) {
      // AUTORIZADA: grava dados da nota.
      record.set('nfse_status', 'emitida')
      record.set('nfse_number', focusNumero)
      record.set('nfse_rps', focusNumeroRps)
      record.set('nfse_codigo_verificador', focusCodVerif)
      record.set('nfse_data_emissao', focusDataEmissao)
      record.set(
        'nfse_message',
        'NFS-e ' +
          (focusNumero !== '' ? 'nº ' + focusNumero : '') +
          ' emitida no ambiente de ' +
          envLabel +
          '.',
      )
      record.set('nfse_erro', '')
    } else if (focusStatus === 'processando_autorizacao' || focusStatus === 'processando') {
      // A Focus ACEITOU e está processando (201): pendente — a consulta da
      // Parte 2 (GET /v2/nfse/{ref}) traz numero/PDF quando autorizar.
      record.set('nfse_status', 'pendente')
      record.set('nfse_rps', focusNumeroRps)
      record.set('nfse_message', 'A Focus NFe aceitou a nota e está processando a autorização.')
      record.set('nfse_erro', '')
    } else {
      // ERRO: legível, gravado — a quitação NUNCA é desfeita.
      if (errMessage === '') {
        errMessage = 'A Focus NFe respondeu sem status de autorização (' + httpStatus + ').'
        if (focusStatus !== '') errMessage = errMessage + ' Status devolvido: ' + focusStatus + '.'
      }
      record.set('nfse_status', 'erro')
      record.set('nfse_erro', errMessage.substring(0, 500))
      record.set('nfse_message', 'Falha na emissão da NFS-e.')
    }
  } catch (errHttp) {
    // Rede/DNS/timeout: nota PENDENTE (a Focus pode ter recebido o envio —
    // o ref fixo evita nota duplicada na reemissão).
    record.set('nfse_status', 'pendente')
    record.set('nfse_message', 'Emissão da NFS-e não concluída (falha de rede).')
    record.set('nfse_erro', networkErrorToMessage(errHttp).substring(0, 500))
  }

  console.log(
    '[nfse-emit] charge=' +
      chargeId +
      ' status=' +
      record.getString('nfse_status') +
      ' msg=' +
      (record.getString('nfse_erro') !== '' ? record.getString('nfse_erro') : 'ok'),
  )
  e.next()
}, 'charges')

// ==== rota autenticada: reemissão manual ====================================
routerAdd('POST', '/backend/v1/nfse/reemitir/{id}', (e) => {
  // ==== helpers embutidos (invisíveis fora do callback) =====================
  function trim(v) {
    return String(v === undefined || v === null ? '' : v).trim()
  }

  function sanitizeStatus(value) {
    var n = Number(value)
    if (isNaN(n) || n < 0) return 0
    n = Math.floor(n)
    if (n > 999) n = n % 1000
    return n
  }

  function settingsValue(appRef, key) {
    try {
      var recs = appRef.findRecordsByFilter('settings', "key = '" + key + "'", '', 1, 0)
      if (recs.length > 0) return trim(recs[0].getString('value'))
    } catch (err) {
      console.log('[nfse-emit] settings ' + key + ': ' + err)
    }
    return ''
  }

  // Basic Auth do JSVM: btoa não existe no goja — Base64 manual
  // (mesma implementação do nfse_settings.js).
  function base64Encode(input) {
    var base64chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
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

  function networkErrorToMessage(err) {
    var raw = trim(err)
    var low = raw.toLowerCase()
    var motivo = ''
    if (low.indexOf('timeout') >= 0 || low.indexOf('deadline') >= 0) {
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

  function focusErrorToMessage(raw) {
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
        var keys = Object.keys(parsed.errors)
        for (var k = 0; k < keys.length; k++) {
          var val = parsed.errors[keys[k]]
          if (Array.isArray(val) && val.length > 0) return keys[k] + ': ' + String(val[0])
          if (val) return keys[k] + ': ' + String(val)
        }
      }
    }
    var short = trim(raw)
    if (short.length > 300) short = short.substring(0, 300)
    return short
  }

  function onlyDigits(v) {
    return trim(v).replace(/[^0-9]/g, '')
  }

  // Grava a cobrança SEM disparar o hook de quitação (status não muda, mas
  // e.next() do hook só roda no update via requisição — save() direto na rota
  // dispara onRecordUpdate de novo; como status não muda, o hook cai no caminho
  // "status não mudou" e não reemite — seguro).
  function saveCharge(rec) {
    try {
      e.app.save(rec)
      return true
    } catch (errSave) {
      console.log('[nfse-emit] falha ao gravar campos da nota em ' + rec.id + ': ' + errSave)
      return false
    }
  }

  // ==== fim dos helpers =====================================================

  try {
    const info = e.requestInfo()
    if (!info.auth || info.auth.id === '') {
      return e.json(401, { success: false, message: 'Autenticação necessária.' })
    }

    var chargeId = String(e.request.pathValue('id') || '').trim()
    if (chargeId === '') {
      return e.json(400, { success: false, message: 'id da cobrança é obrigatório.' })
    }

    var charge = null
    try {
      charge = e.app.findRecordById('charges', chargeId)
    } catch (errFind) {
      return e.json(404, { success: false, message: 'Cobrança não encontrada.' })
    }

    var chargeStatus = charge.getString('status')
    if (chargeStatus === 'cancelada') {
      return e.json(400, { success: false, message: 'Cobrança cancelada não emite nota.' })
    }
    if (chargeStatus !== 'paga') {
      return e.json(400, {
        success: false,
        message:
          'Só cobranças QUITADAS podem ter nota reemitida (status atual: ' + chargeStatus + ').',
      })
    }

    var amount = charge.getFloat('amount')
    if (!(amount > 0)) {
      return e.json(400, { success: false, message: 'Cobrança com valor zero não emite nota.' })
    }

    var current = charge.getString('nfse_status')
    if (current === 'emitida') {
      return e.json(400, {
        success: false,
        message: 'Esta cobrança já tem nota emitida (nº ' + charge.getString('nfse_number') + ').',
      })
    }
    if (current === 'enviando') {
      return e.json(409, {
        success: false,
        message:
          'Já existe uma emissão em andamento para esta cobrança. Aguarde e tente novamente.',
      })
    }

    // ==== ambiente e token pelo seletor da aba NFS-e ========================
    var ambiente = settingsValue(e.app, 'nfse_ambiente')
    var environment = ambiente === 'producao' ? 'producao' : 'homologacao'
    var baseUrl =
      environment === 'producao'
        ? 'https://api.focusnfe.com.br'
        : 'https://homologacao.focusnfe.com.br'
    var envLabel = environment === 'producao' ? 'produção' : 'homologação'
    var tokenKey =
      environment === 'producao' ? 'nfse_focus_token_producao' : 'nfse_focus_token_homologacao'
    var token = settingsValue(e.app, tokenKey)
    if (token === '') {
      return e.json(400, {
        success: false,
        message:
          'Token da Focus NFe não configurado para o ambiente de ' +
          envLabel +
          '. Configure na aba NFS-e de /configuracoes.',
      })
    }

    // ==== prestador ==========================================================
    var prestadorCnpj = onlyDigits(settingsValue(e.app, 'nfse_prestador_cnpj'))
    var prestadorIM = onlyDigits(settingsValue(e.app, 'nfse_prestador_inscricao_municipal'))
    var prestadorCodMun = onlyDigits(settingsValue(e.app, 'nfse_prestador_codigo_municipio'))
    if (prestadorCnpj === '') {
      return e.json(400, {
        success: false,
        message: 'CNPJ do prestador não configurado — preencha a aba NFS-e em /configuracoes.',
      })
    }

    // ==== tomador ============================================================
    var studentName = ''
    var guardianName = ''
    var guardianCpf = ''
    var guardianEmail = ''
    var guardianCep = ''
    var guardianLogradouro = ''
    var guardianNumero = ''
    var guardianComplemento = ''
    var guardianBairro = ''
    var guardianCodMunicipio = ''
    var guardianUf = ''
    var chargeDescription = charge.getString('description')
    try {
      var student = e.app.findRecordById('students', charge.getString('student_id'))
      studentName = student.getString('name')
      guardianName = student.getString('guardian_name')
      guardianCpf = student.getString('guardian_cpf')
      guardianEmail = student.getString('guardian_email')
      guardianCep = student.getString('cep')
      guardianLogradouro = student.getString('street')
      guardianNumero = student.getString('street_number')
      guardianComplemento = student.getString('complement')
      guardianBairro = student.getString('neighborhood')
      guardianCodMunicipio = student.getString('codigo_municipio')
      guardianUf = student.getString('uf')
    } catch (errStudent) {
      console.log('[nfse-emit] aluno da cobrança ' + chargeId + ': ' + errStudent)
    }
    if (guardianName === '') guardianName = studentName
    if (guardianName === '') guardianName = 'Consumidor Final'

    var discriminacao = chargeDescription
    if (studentName !== '' && discriminacao.indexOf(studentName) < 0) {
      discriminacao = discriminacao + ' — Aluno: ' + studentName
    }
    if (discriminacao === '') discriminacao = 'Mensalidade academia'

    // ==== corpo da nota (formato v2 da Focus NFe) ===========================
    var payload = {
      data_emissao: new Date().toISOString().substring(0, 10),
      // indDest (obrigatório no XSD nacional desde 24/11/2026): '0' = o
      // destinatário é o próprio tomador (emitimos para o responsável que paga).
      indicador_destinatario: '0',
      prestador: {
        cnpj: prestadorCnpj,
      },
      tomador: {
        razao_social: guardianName,
        cpf: onlyDigits(guardianCpf),
        email: guardianEmail,
        endereco: {
          logradouro: guardianLogradouro,
          numero: guardianNumero,
          complemento: guardianComplemento,
          bairro: guardianBairro,
          cep: onlyDigits(guardianCep),
          uf: guardianUf,
        },
      },
      servico: {
        item_lista_servico: settingsValue(e.app, 'nfse_prestador_item_lista_servico'),
        cnae: settingsValue(e.app, 'nfse_prestador_cnae'),
        discriminacao: discriminacao,
        iss_retido: 'false',
        valor_servicos: amount,
      },
    }
    if (prestadorIM !== '') payload.prestador.inscricao_municipal = prestadorIM
    if (prestadorCodMun !== '') payload.prestador.codigo_municipio = prestadorCodMun
    if (guardianCodMunicipio !== '')
      payload.tomador.endereco.codigo_municipio = guardianCodMunicipio

    // Marca enviando e persiste ANTES da chamada externa (se a rota morrer no
    // meio, a cobrança fica com a marca visível na tela da Parte 2).
    charge.set('nfse_status', 'enviando')
    charge.set('nfse_erro', '')
    saveCharge(charge)

    var basic = 'Basic ' + base64Encode(token + ':')
    var url = baseUrl + '/v2/nfse?ref=' + encodeURIComponent('nfse-charge-' + chargeId)

    var resp = null
    var httpStatus = 0
    var rawBody = ''
    try {
      resp = $http.send({
        url: url,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: basic,
        },
        body: JSON.stringify(payload),
        timeout: 30000,
      })
      httpStatus = sanitizeStatus(resp ? resp.statusCode : 0)
      rawBody = resp && resp.raw ? String(resp.raw) : ''
    } catch (errHttp) {
      // Rede/DNS/timeout: nota PENDENTE (o ref fixo evita nota duplicada).
      charge.set('nfse_status', 'pendente')
      charge.set('nfse_message', 'Emissão da NFS-e não concluída (falha de rede).')
      charge.set('nfse_erro', networkErrorToMessage(errHttp).substring(0, 500))
      saveCharge(charge)
      console.log('[nfse-reemitir] charge=' + chargeId + ' rede: ' + errHttp)
      return e.json(200, {
        success: false,
        nfse_status: 'pendente',
        message:
          'Falha de rede ao chamar a Focus NFe. A nota ficou PENDENTE — tente reemitir mais tarde.',
      })
    }

    var parsed = null
    try {
      parsed = JSON.parse(rawBody)
    } catch (errParse) {
      parsed = null
    }
    var focusStatus = parsed && typeof parsed === 'object' ? trim(parsed.status) : ''
    var focusNumeroRps =
      parsed &&
      typeof parsed === 'object' &&
      parsed.numero_rps !== undefined &&
      parsed.numero_rps !== null
        ? String(parsed.numero_rps)
        : ''
    var focusNumero =
      parsed && typeof parsed === 'object' && parsed.numero !== undefined && parsed.numero !== null
        ? String(parsed.numero)
        : ''
    var focusCodVerif =
      parsed &&
      typeof parsed === 'object' &&
      parsed.codigo_verificador !== undefined &&
      parsed.codigo_verificador !== null
        ? String(parsed.codigo_verificador)
        : ''
    var focusDataEmissao =
      parsed &&
      typeof parsed === 'object' &&
      parsed.data_emissao !== undefined &&
      parsed.data_emissao !== null
        ? String(parsed.data_emissao)
        : ''
    var focusPdf =
      parsed &&
      typeof parsed === 'object' &&
      parsed.caminho_pdf_nota_fiscal !== undefined &&
      parsed.caminho_pdf_nota_fiscal !== null
        ? String(parsed.caminho_pdf_nota_fiscal)
        : ''

    var errMessage = ''
    if (httpStatus >= 400 || httpStatus === 0) {
      errMessage = focusErrorToMessage(rawBody)
      if (errMessage === '') {
        errMessage =
          'A Focus NFe respondeu ' + (httpStatus === 0 ? 'sem status HTTP' : httpStatus) + '.'
      }
      if (
        parsed &&
        typeof parsed === 'object' &&
        (focusStatus === 'erro_autorizacao' || focusStatus === 'erro')
      ) {
        var sefazMsg = trim(parsed.mensagem_sefaz || parsed.erro_sefaz || '')
        if (sefazMsg !== '') errMessage = 'A prefeitura recusou a nota: ' + sefazMsg
      }
    }

    if (
      focusStatus === 'autorizado' ||
      (httpStatus < 400 && httpStatus !== 0 && focusNumero !== '')
    ) {
      charge.set('nfse_status', 'emitida')
      charge.set('nfse_number', focusNumero)
      charge.set('nfse_rps', focusNumeroRps)
      charge.set('nfse_codigo_verificador', focusCodVerif)
      charge.set('nfse_data_emissao', focusDataEmissao)
      charge.set(
        'nfse_message',
        'NFS-e ' +
          (focusNumero !== '' ? 'nº ' + focusNumero : '') +
          ' emitida no ambiente de ' +
          envLabel +
          '.',
      )
      charge.set('nfse_erro', '')
      saveCharge(charge)
      console.log('[nfse-reemitir] charge=' + chargeId + ' autorizada nº ' + focusNumero)
      return e.json(200, {
        success: true,
        nfse_status: 'emitida',
        numero: focusNumero,
        rps: focusNumeroRps,
        codigo_verificador: focusCodVerif,
        data_emissao: focusDataEmissao,
        pdf_url: focusPdf,
        message:
          'NFS-e emitida com sucesso' +
          (focusNumero !== '' ? ' (nº ' + focusNumero + ')' : '') +
          ' no ambiente de ' +
          envLabel +
          '.',
      })
    }

    if (focusStatus === 'processando_autorizacao' || focusStatus === 'processando') {
      charge.set('nfse_status', 'pendente')
      charge.set('nfse_rps', focusNumeroRps)
      charge.set('nfse_message', 'A Focus NFe aceitou a nota e está processando a autorização.')
      charge.set('nfse_erro', '')
      saveCharge(charge)
      console.log('[nfse-reemitir] charge=' + chargeId + ' processando')
      return e.json(200, {
        success: true,
        nfse_status: 'pendente',
        rps: focusNumeroRps,
        message:
          'A Focus NFe aceitou a nota e está processando a autorização. Ela será consultada em instantes.',
      })
    }

    // ERRO: legível, gravado — a rota devolve 200 com success=false.
    if (errMessage === '') {
      errMessage = 'A Focus NFe respondeu sem status de autorização (' + httpStatus + ').'
      if (focusStatus !== '') errMessage = errMessage + ' Status devolvido: ' + focusStatus + '.'
    }
    charge.set('nfse_status', 'erro')
    charge.set('nfse_erro', errMessage.substring(0, 500))
    charge.set('nfse_message', 'Falha na emissão da NFS-e.')
    saveCharge(charge)
    console.log('[nfse-reemitir] charge=' + chargeId + ' erro: ' + errMessage)
    return e.json(200, {
      success: false,
      nfse_status: 'erro',
      http_status: httpStatus,
      message: errMessage,
    })
  } catch (errFatal) {
    // Rede de segurança: NENHUM erro inesperado pode quebrar a serialização
    // JSON — sempre devolve um JSON legível para a tela.
    console.log('[nfse-reemitir] erro inesperado: ' + errFatal)
    return e.json(200, {
      success: false,
      message:
        'Erro inesperado ao reemitir a nota. Detalhe técnico: ' + trim(errFatal).substring(0, 300),
    })
  }
})
