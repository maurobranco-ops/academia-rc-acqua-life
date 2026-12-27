/// <reference path="../pb_data/types.d.ts" />
//
// Emissão de NFS-e na quitação de cobranças — RC Acqua Life.
// Dois provedores, escolhidos pela settings `provedor_nfse` (focus | emitfy;
// padrão focus). A Focus NFe continua sendo o provedor padrão e NÃO teve
// nenhum comportamento alterado; a Emitfy é o provedor alternativo.
//
// QUANDO EMITE (hook onRecordUpdate em charges):
//   • a cobrança acabou de ficar status='paga' (transição em_aberto/vencida
//     → paga) E tem forma de pagamento DIFERENTE de espécie;
//   • valor efetivamente pago (valorEfetivamentePago — amount com o desconto
//     de pontualidade refletido) > 0;
//   • cobrança cancelada NUNCA emite.
// ESPÉCIE: não emite automaticamente — grava nfse_status='nao_solicitada'
// (a tela pergunta ao usuário; a rota de reemissão também emite).
//
// PROVEDOR FOCUS (inalterado): POST {base}/v2/nfse?ref=nfse-charge-{id}
// (Basic Auth com o token; indicador_destinatario='0'; codigo_municipio
// 2501707 na aba NFS-e). Ambiente pelo seletor nfse_ambiente.
// Resposta 201 processando_autorizacao → nfse_status='pendente'.
//
// PROVEDOR EMITFY (docs.emitfy.com):
//   POST {base}/companies/{companyId}/nfse
//   base = https://sandbox-api.emitfy.com/v1 (padrão) ou
//          https://api.emitfy.com/v1 (emitfy_ambiente=producao)
//   Headers X-Api-Key, X-Api-Secret e Idempotency-Key='nfse-charge-'+id
//   (mesma referência fixa: repetir não duplica a nota).
//   Corpo: serviceDescription, amount, cityServiceCode (settings
//   emitfy_codigo_servico_municipal), federalServiceCode (item LC 116, 6
//   dígitos — settings emitfy_item_lc116; campo da EMITFY, distinto do
//   nfse_prestador_item_lista_servico da Focus; vazio = NÃO enviado e a
//   Emitfy usa o padrão do cadastro da empresa), nbs (código NBS de 9
//   dígitos da reforma — settings emitfy_nbs, exigido pela Emissor
//   Nacional; doc da Emitfy: campo canônico `nbs`, alias legado `nbsCode`),
//   iss.rate (emitfy_iss_aliquota) e borrower {name, taxId (CPF), email,
//   address {street, number, complement, district, city, state, zipcode}} do
//   responsável — address montado campo a campo, só quando não vazio, SEM
//   cityCode/ibge (a API da Emitfy devolve 422 quando eles vão no corpo).
//   Resposta 200 = nota na FILA → nfse_status='pendente' e o id da Emitfy em
//   nfse_provider_id. A autorização NÃO volta no POST: a consulta
//   POST /backend/v1/nfse/consultar/{id} faz GET {base}/companies/{companyId}
//   /nfse/{nfse_provider_id} e atualiza número, código verificador, data e erro.
//
// CONTRATO DE FALHA: falha na nota NUNCA trava a quitação — o hook nunca
// lança nem retorna erro para o update original; em falha grava
// nfse_status='erro' (ou 'pendente' em falha de rede) e nfse_erro com
// mensagem legível em português, incluindo o status HTTP.
//
// REEMISSÃO: rota autenticada POST /backend/v1/nfse/reemitir/{id} — despacha
// para o mesmo provedor da quitação.
//
// Regras do JSVM (goja): SEM optional chaining; helpers EMBUTIDOS em cada
// callback (top-level não é visível dentro de callbacks); $http.send com
// body: JSON.stringify(obj) e status HTTP em resp.statusCode; nunca setar
// propriedades custom em Record; filtro de settings com aspas simples.
// Nenhum segredo (token, API key/secret) é escrito em log.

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

  // Erro de rede do $http.send traduzido em português (Focus).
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

  // ==== helpers da Emitfy ===================================================
  function parseJsonSafe(raw) {
    try {
      var v = JSON.parse(raw)
      return v && typeof v === 'object' ? v : null
    } catch (errParse) {
      return null
    }
  }

  // Mensagem do envelope de erro da Emitfy: {success:false, error:{message}}.
  function emitfyErrorMessage(parsed, raw) {
    if (parsed) {
      if (parsed.error && parsed.error.message) return String(parsed.error.message)
      if (parsed.message) return String(parsed.message)
    }
    var short = trim(raw)
    if (short.length > 300) short = short.substring(0, 300)
    return short
  }

  function emitfyNetworkMessage(err) {
    var raw = trim(err)
    if (raw.length > 300) raw = raw.substring(0, 300)
    return 'Falha de rede ao contatar a Emitfy. Detalhe técnico: ' + raw
  }

  function onlyDigits(v) {
    return trim(v).replace(/[^0-9]/g, '')
  }

  // Fallback de endereço legado: quando os campos estruturados (migration
  // 0016) estão vazios e `students.address` (texto do Bubble) existe, faz o
  // parse do texto — MESMA lógica da migration 1733000009 — e devolve só os
  // campos que faltam. NÃO sobrescreve campo preenchido.
  function parseLegacyAddress(raw) {
    var res = {
      cep: '',
      street: '',
      streetNumber: '',
      complement: '',
      neighborhood: '',
      city: '',
      uf: '',
    }
    var text = trim(raw)
    if (text === '') return res
    var UFS = ',AC,AL,AP,AM,BA,CE,DF,ES,GO,MA,MT,MS,MG,PA,PB,PR,PE,PI,RJ,RN,RS,RO,RR,SC,SP,SE,TO,'
    var cepMatch = text.match(/(\d{5})[-\s]?(\d{3})/)
    if (cepMatch) {
      res.cep = cepMatch[1] + cepMatch[2]
      text = text.replace(/,?\s*CEP:?\s*\d{5}-?\d{3}/i, '')
      text = text.replace(/[,\s]+\d{5}-?\d{3}\s*$/, '')
      text = text.trim()
    }
    var segments = text.split(',')
    var cityIdx = -1
    for (var s = 0; s < segments.length; s++) {
      var segTrim = segments[s].trim()
      var mSlash = segTrim.match(/^(.+?)\s*\/\s*([A-Za-z]{2})$/)
      var mDash = segTrim.match(/^(.+?)\s+[-–]\s*([A-Za-z]{2})$/)
      var mCity = mSlash || mDash
      if (mCity && mCity[1].trim() !== '') {
        var ufCand = mCity[2].toUpperCase()
        if (UFS.indexOf(',' + ufCand + ',') >= 0) {
          res.city = mCity[1].trim()
          res.uf = ufCand
          cityIdx = s
          break
        }
      }
    }
    if (cityIdx >= 0) {
      text = segments.slice(0, cityIdx).join(',')
    }
    var numIdx = -1
    var mMarker = text.match(/[Nn][.\s]?[º°]/)
    if (mMarker) {
      numIdx = mMarker.index
    } else {
      var mNo = text.match(/\b[Nn][oO]\.?\s+(?=\d)/)
      if (mNo) numIdx = mNo.index
    }
    if (numIdx >= 0) {
      res.street = text
        .substring(0, numIdx)
        .replace(/[,;\s]+$/, '')
        .trim()
      var resto = text.substring(numIdx)
      resto = resto.replace(/^[Nn][.\s]?[º°]\s*/, '')
      resto = resto.replace(/^[Nn][oO]\.?\s+/, '')
      resto = resto.trim()
      if (/^s\/?n/i.test(resto)) {
        res.streetNumber = 's/n'
        resto = resto.replace(/^s\/?n[.\sº°]*/i, '')
      } else {
        var mNum = resto.match(/^([0-9]+[A-Za-z]?)/)
        if (mNum) {
          res.streetNumber = mNum[1]
          resto = resto.substring(mNum[1].length)
        }
      }
      var mComp = resto.match(/^\s*[-–]\s*([^,]+)/)
      if (mComp && mComp[1].trim() !== '') {
        var compCandidate = mComp[1].trim()
        var compLower = compCandidate.toLowerCase()
        var isComp =
          /^(casa|apt|apto|apartamento|sala|bloco|quadra|lote|fundos|andar|sl|km|torre)/.test(
            compLower,
          ) || compCandidate.length <= 15
        if (isComp) {
          res.complement = compCandidate
          resto = resto.substring(mComp[0].length)
        }
      }
      resto = resto.replace(/^[\s,;\-–]+/, '')
      if (resto.trim() !== '') {
        var nb = resto.split(',')[0].trim()
        if (nb !== '') res.neighborhood = nb
      }
    } else {
      var parts = text.split(',')
      res.street = parts[0].replace(/[,;\s]+$/, '').trim()
      if (parts.length > 1) {
        var mNumSeg = parts[1].match(/^\s*([0-9]{1,6}[A-Za-z]?)\s*([-–]\s*[^,]+)?$/)
        if (mNumSeg) {
          res.streetNumber = mNumSeg[1]
          if (mNumSeg[2]) res.complement = mNumSeg[2].replace(/^[-–]\s*/, '').trim()
          if (parts.length > 2 && parts[2].trim() !== '') res.neighborhood = parts[2].trim()
        } else if (parts[1].trim() !== '') {
          res.neighborhood = parts[1].trim()
        }
      }
    }
    return res
  }

  // Credenciais da Emitfy POR AMBIENTE: o conjunto é escolhido pelo ambiente
  // salvo (emitfy_ambiente → prefixo emitfy_sandbox_/emitfy_prod_). Se o
  // conjunto do ambiente ativo estiver incompleto, cai no FALLBACK das chaves
  // legadas compartilhadas (emitfy_api_key/api_secret/company_id — migração
  // 1733000008 as manteve; o formulário grava só nas chaves por ambiente).
  // complete=false ⇒ o chamador bloqueia o envio com mensagem clara.
  function emitfyCredFor(appRef, env) {
    var prefix = env === 'producao' ? 'emitfy_prod_' : 'emitfy_sandbox_'
    var apiKey = trim(settingsValue(appRef, prefix + 'api_key'))
    var apiSecret = trim(settingsValue(appRef, prefix + 'api_secret'))
    var companyId = trim(settingsValue(appRef, prefix + 'company_id'))
    if (apiKey !== '' && apiSecret !== '' && companyId !== '') {
      return {
        complete: true,
        apiKey: apiKey,
        apiSecret: apiSecret,
        companyId: companyId,
        source: 'ambiente',
      }
    }
    var lgKey = trim(settingsValue(appRef, 'emitfy_api_key'))
    var lgSecret = trim(settingsValue(appRef, 'emitfy_api_secret'))
    var lgCompany = trim(settingsValue(appRef, 'emitfy_company_id'))
    if (lgKey !== '' && lgSecret !== '' && lgCompany !== '') {
      return {
        complete: true,
        apiKey: lgKey,
        apiSecret: lgSecret,
        companyId: lgCompany,
        source: 'legado',
      }
    }
    return {
      complete: false,
      apiKey: apiKey,
      apiSecret: apiSecret,
      companyId: companyId,
      source: 'incompleto',
    }
  }

  // ==== início da emissão ===================================================
  var chargeId = record.id
  var status = record.getString('status')

  // Só reage à transição para "paga" (quitação). As regravações do próprio
  // hook não mudam o status da cobrança, então não re-disparam.
  var originalStatus = record.original().getString('status')
  if (status !== 'paga' || originalStatus === 'paga') {
    e.next()
    return
  }

  var paidMethod = record.getString('paid_method')
  var amount = record.getFloat('amount')

  // Guardas: valor zero ou cancelada nunca emitem.
  if (!(amount > 0) || status === 'cancelada') {
    e.next()
    return
  }

  // Quitação em ESPÉCIE: marca nao_solicitada e nunca emite automaticamente.
  if (paidMethod === 'especie') {
    if (record.getString('nfse_status') === '') {
      record.set('nfse_status', 'nao_solicitada')
    }
    e.next()
    return
  }

  // ==== tomador e discriminação (compartilhados pelos dois provedores) ====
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
  var guardianCity = ''
  var guardianAddressLegacy = ''
  var guardianPhone = ''
  var guardianWhatsapp = ''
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
    guardianCity = student.getString('city')
    guardianAddressLegacy = student.getString('address')
    guardianPhone = student.getString('guardian_phone')
    guardianWhatsapp = student.getString('whatsapp')
  } catch (errStudent) {
    console.log('[nfse-emit] aluno da cobrança ' + chargeId + ': ' + errStudent)
  }

  // Fallback de endereço: alunos importados do Bubble têm o endereço apenas
  // no texto legado students.address (campos estruturados da migration 0016
  // vazios). Parseia o texto e completa SOMENTE os campos vazios — nunca
  // sobrescreve o que veio estruturado. Mesmo parse do backfill (migration
  // 1733000009). Helper EMBUTIDO no callback (goja: top-level invisível).
  if (guardianAddressLegacy !== '') {
    var addrFallback =
      guardianCep === '' ||
      guardianLogradouro === '' ||
      guardianNumero === '' ||
      guardianBairro === '' ||
      guardianCity === '' ||
      guardianUf === ''
    if (addrFallback) {
      var parsedAddr = parseLegacyAddress(guardianAddressLegacy)
      if (guardianCep === '' && parsedAddr.cep !== '') guardianCep = parsedAddr.cep
      if (guardianLogradouro === '' && parsedAddr.street !== '') {
        guardianLogradouro = parsedAddr.street
      }
      if (guardianNumero === '' && parsedAddr.streetNumber !== '') {
        guardianNumero = parsedAddr.streetNumber
      }
      if (guardianComplemento === '' && parsedAddr.complement !== '') {
        guardianComplemento = parsedAddr.complement
      }
      if (guardianBairro === '' && parsedAddr.neighborhood !== '') {
        guardianBairro = parsedAddr.neighborhood
      }
      if (guardianCity === '' && parsedAddr.city !== '') guardianCity = parsedAddr.city
      if (guardianUf === '' && parsedAddr.uf !== '') guardianUf = parsedAddr.uf
      console.log('[nfse-emit] fallback endereço legado charge=' + chargeId + ' aplicado')
    }
  }

  if (guardianName === '') guardianName = studentName
  if (guardianName === '') guardianName = 'Consumidor Final'

  // Discriminação da nota: descrição da cobrança com o aluno.
  var discriminacao = chargeDescription
  if (studentName !== '' && discriminacao.indexOf(studentName) < 0) {
    discriminacao = discriminacao + ' — Aluno: ' + studentName
  }
  if (discriminacao === '') discriminacao = 'Mensalidade academia'

  // ==== despacho pelo provedor ============================================
  var provedor = settingsValue(e.app, 'provedor_nfse') === 'emitfy' ? 'emitfy' : 'focus'

  if (provedor === 'emitfy') {
    var emEnv = settingsValue(e.app, 'emitfy_ambiente') === 'producao' ? 'producao' : 'sandbox'
    var emCred = emitfyCredFor(e.app, emEnv)
    var emKey = emCred.apiKey
    var emSecret = emCred.apiSecret
    var emCompany = emCred.companyId
    console.log(
      '[nfse-emit] emitfy charge=' +
        chargeId +
        ' credenciais ambiente=' +
        emEnv +
        ' origem=' +
        emCred.source,
    )
    var emBase =
      emEnv === 'producao' ? 'https://api.emitfy.com/v1' : 'https://sandbox-api.emitfy.com/v1'
    var emCityCode = trim(settingsValue(e.app, 'emitfy_codigo_servico_municipal'))
    var emRateRaw = trim(settingsValue(e.app, 'emitfy_iss_aliquota')).replace(',', '.')
    var emRate = Number(emRateRaw)
    // Item LC 116 (cTribNac, 6 dígitos) — settings emitfy_item_lc116, campo da
    // EMITFY (federalServiceCode). NÃO é o nfse_prestador_item_lista_servico,
    // que é campo da Focus (o valor '122051200' salvo lá é um NBS inválido
    // aqui). Opcional: vazio = não enviar (Emitfy usa o padrão da empresa).
    var emItem = onlyDigits(settingsValue(e.app, 'emitfy_item_lc116')).substring(0, 6)
    var emNbs = onlyDigits(settingsValue(e.app, 'emitfy_nbs'))
    // Ambiente ativo sem credenciais (nem fallback legado): BLOQUEIA com
    // mensagem clara — nada é enviado à Emitfy.
    var emCredLabel = emEnv === 'producao' ? 'Produção' : 'Sandbox'
    if (!emCred.complete) {
      record.set('nfse_status', 'pendente_credenciais')
      record.set(
        'nfse_erro',
        'Emitfy não configurada: preencha as credenciais do ambiente ' +
          emCredLabel +
          ' (API key, API secret e company ID) em /configuracoes.',
      )
      console.log(
        '[nfse-emit] emitfy charge=' +
          chargeId +
          ' credenciais ' +
          emEnv +
          ' incompletas — envio bloqueado',
      )
      e.next()
      return
    }
    var emMissing = []
    if (emCityCode === '') emMissing.push('código do serviço municipal')
    if (emNbs === '') emMissing.push('código NBS (9 dígitos)')
    if (emRateRaw === '' || !(emRate >= 0)) emMissing.push('alíquota do ISS')
    if (emMissing.length > 0) {
      record.set('nfse_status', 'pendente_credenciais')
      record.set(
        'nfse_erro',
        'Emitfy não configurada: falta ' + emMissing.join(', ') + '. Preencha em /configuracoes.',
      )
      e.next()
      return
    }

    var emBody = {
      serviceDescription: discriminacao,
      amount: amount,
      cityServiceCode: emCityCode,
      // Código NBS de 9 dígitos (Emissor Nacional / reforma) — settings
      // emitfy_nbs; doc da Emitfy: campo canônico `nbs`.
      nbs: emNbs,
      iss: { rate: emRate, isWithheld: false },
      borrower: {
        name: guardianName,
        email: guardianEmail,
      },
    }
    var emCpf = onlyDigits(guardianCpf)
    if (emCpf !== '') emBody.borrower.taxId = emCpf
    // Telefone do responsável: guardian_phone, senão whatsapp; só dígitos e só
    // quando não vazio (campo omitido do borrower caso contrário).
    var emPhone = onlyDigits(guardianPhone)
    if (emPhone === '') emPhone = onlyDigits(guardianWhatsapp)
    if (emPhone !== '') emBody.borrower.phone = emPhone
    var emPhoneLog = emPhone !== '' ? 'sim' : 'nao'
    // federalServiceCode (item LC 116) só quando preenchido — sem ele a Emitfy
    // usa o item cadastrado na empresa.
    if (emItem !== '') emBody.federalServiceCode = emItem

    // Endereço do tomador no borrower.address — mesma fonte do caminho Focus
    // (students: cep/street/street_number/complement/neighborhood/city/uf,
    // migration 0016). Cada campo só quando não vazio; CEP só dígitos. SEM
    // cityCode/ibge: a API da Emitfy devolve 422 com eles no corpo.
    var emAddress = {}
    if (guardianLogradouro !== '') emAddress.street = guardianLogradouro
    if (guardianNumero !== '') emAddress.number = guardianNumero
    if (guardianComplemento !== '') emAddress.complement = guardianComplemento
    if (guardianBairro !== '') emAddress.district = guardianBairro
    if (guardianCity !== '') emAddress.city = guardianCity
    if (guardianUf !== '') emAddress.state = guardianUf
    var emCep = onlyDigits(guardianCep)
    if (emCep !== '') emAddress.zipcode = emCep
    var emAddressKeys = Object.keys(emAddress)
    if (emAddressKeys.length > 0) emBody.borrower.address = emAddress
    // Observabilidade do item e do endereço no log do hook (sem segredos):
    // 'fsc=-' confirma que federalServiceCode NÃO foi enviado; 'address=nao'
    // indica cadastro do responsável sem endereço estruturado (migration 0016).
    var emFscLog = emItem !== '' ? emItem : '-'
    var emAddrLog = emAddressKeys.length > 0 ? 'sim' : 'nao'

    record.set('nfse_status', 'enviando')
    record.set('nfse_erro', '')

    try {
      var emResp = $http.send({
        url: emBase + '/companies/' + emCompany + '/nfse',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'X-Api-Key': emKey,
          'X-Api-Secret': emSecret,
          'Idempotency-Key': 'nfse-charge-' + chargeId,
        },
        body: JSON.stringify(emBody),
        timeout: 30000,
      })
      var emHttp = sanitizeStatus(emResp ? emResp.statusCode : 0)
      var emRaw = emResp && emResp.raw ? String(emResp.raw) : ''
      var emParsed = parseJsonSafe(emRaw)
      if (emHttp >= 400 || emHttp === 0 || !emParsed || emParsed.success !== true) {
        var emMsg = emitfyErrorMessage(emParsed, emRaw)
        if (emMsg === '') emMsg = 'resposta sem detalhe'
        record.set('nfse_status', 'erro')
        record.set('nfse_message', 'Falha na emissão da NFS-e.')
        record.set(
          'nfse_erro',
          ('Emitfy respondeu HTTP ' + emHttp + ': ' + emMsg).substring(0, 500),
        )
      } else {
        // 200 = nota NA FILA: a autorização vem pela consulta.
        var emId = emParsed.data && emParsed.data.id !== undefined ? String(emParsed.data.id) : ''
        record.set('nfse_status', 'pendente')
        record.set('nfse_provider_id', emId)
        record.set('nfse_message', 'A Emitfy aceitou a nota e está processando a autorização.')
        record.set('nfse_erro', '')
      }
    } catch (emErr) {
      // Rede/timeout: PENDENTE (a Idempotency-Key evita nota duplicada).
      record.set('nfse_status', 'pendente')
      record.set('nfse_message', 'Emissão da NFS-e não concluída (falha de rede).')
      record.set('nfse_erro', emitfyNetworkMessage(emErr).substring(0, 500))
    }

    console.log(
      '[nfse-emit] emitfy charge=' +
        chargeId +
        ' status=' +
        record.getString('nfse_status') +
        ' fsc=' +
        emFscLog +
        ' address=' +
        emAddrLog +
        ' phone=' +
        emPhoneLog +
        ' msg=' +
        (record.getString('nfse_erro') !== '' ? record.getString('nfse_erro') : 'ok'),
    )
    e.next()
    return
  }

  // ==== PROVEDOR FOCUS (comportamento inalterado) ==========================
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

    var parsed = parseJsonSafe(rawBody)
    var focusStatus = parsed ? trim(parsed.status) : ''
    var focusNumeroRps =
      parsed && parsed.numero_rps !== undefined && parsed.numero_rps !== null
        ? String(parsed.numero_rps)
        : ''
    var focusNumero =
      parsed && parsed.numero !== undefined && parsed.numero !== null ? String(parsed.numero) : ''
    var focusCodVerif =
      parsed && parsed.codigo_verificador !== undefined && parsed.codigo_verificador !== null
        ? String(parsed.codigo_verificador)
        : ''
    var focusDataEmissao =
      parsed && parsed.data_emissao !== undefined && parsed.data_emissao !== null
        ? String(parsed.data_emissao)
        : ''

    var errMessage = ''
    if (httpStatus >= 400 || httpStatus === 0) {
      errMessage = focusErrorToMessage(rawBody)
      if (errMessage === '') {
        errMessage =
          'A Focus NFe respondeu ' + (httpStatus === 0 ? 'sem status HTTP' : httpStatus) + '.'
      }
      if (parsed && (focusStatus === 'erro_autorizacao' || focusStatus === 'erro')) {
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
      // A Focus ACEITOU e está processando (201): pendente.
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

  // Basic Auth do JSVM: btoa não existe no goja — Base64 manual.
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

  // ==== helpers da Emitfy ===================================================
  function parseJsonSafe(raw) {
    try {
      var v = JSON.parse(raw)
      return v && typeof v === 'object' ? v : null
    } catch (errParse) {
      return null
    }
  }

  function emitfyErrorMessage(parsed, raw) {
    if (parsed) {
      if (parsed.error && parsed.error.message) return String(parsed.error.message)
      if (parsed.message) return String(parsed.message)
    }
    var short = trim(raw)
    if (short.length > 300) short = short.substring(0, 300)
    return short
  }

  function emitfyNetworkMessage(err) {
    var raw = trim(err)
    if (raw.length > 300) raw = raw.substring(0, 300)
    return 'Falha de rede ao contatar a Emitfy. Detalhe técnico: ' + raw
  }

  function onlyDigits(v) {
    return trim(v).replace(/[^0-9]/g, '')
  }

  // Grava a cobrança SEM disparar nova emissão (o status não muda, então o
  // hook de quitação cai no caminho "status não mudou" — seguro).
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

    // ==== tomador e discriminação (compartilhados pelos dois provedores) ====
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
    var guardianCity = ''
    var guardianAddressLegacy = ''
    var guardianPhone = ''
    var guardianWhatsapp = ''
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
      guardianCity = student.getString('city')
      guardianAddressLegacy = student.getString('address')
      guardianPhone = student.getString('guardian_phone')
      guardianWhatsapp = student.getString('whatsapp')
    } catch (errStudent) {
      console.log('[nfse-reemitir] aluno da cobrança ' + chargeId + ': ' + errStudent)
    }

    // Fallback de endereço: mesmo parse do texto legado (ver hook de quitação)
    // — completa SOMENTE os campos vazios, nunca sobrescreve. Helper embutido.
    if (guardianAddressLegacy !== '') {
      var addrFallback2 =
        guardianCep === '' ||
        guardianLogradouro === '' ||
        guardianNumero === '' ||
        guardianBairro === '' ||
        guardianCity === '' ||
        guardianUf === ''
      if (addrFallback2) {
        var parsedAddr2 = parseLegacyAddress(guardianAddressLegacy)
        if (guardianCep === '' && parsedAddr2.cep !== '') guardianCep = parsedAddr2.cep
        if (guardianLogradouro === '' && parsedAddr2.street !== '') {
          guardianLogradouro = parsedAddr2.street
        }
        if (guardianNumero === '' && parsedAddr2.streetNumber !== '') {
          guardianNumero = parsedAddr2.streetNumber
        }
        if (guardianComplemento === '' && parsedAddr2.complement !== '') {
          guardianComplemento = parsedAddr2.complement
        }
        if (guardianBairro === '' && parsedAddr2.neighborhood !== '') {
          guardianBairro = parsedAddr2.neighborhood
        }
        if (guardianCity === '' && parsedAddr2.city !== '') guardianCity = parsedAddr2.city
        if (guardianUf === '' && parsedAddr2.uf !== '') guardianUf = parsedAddr2.uf
        console.log('[nfse-reemitir] fallback endereço legado charge=' + chargeId + ' aplicado')
      }
    }

    // ==== parse do endereço legado (embutido — igual à migration 1733000009) ==
    function parseLegacyAddress(raw) {
      var result = {
        cep: '',
        street: '',
        streetNumber: '',
        complement: '',
        neighborhood: '',
        city: '',
        uf: '',
      }
      var text = String(raw === undefined || raw === null ? '' : raw).trim()
      if (text === '') return result

      var UFS = ',AC,AL,AP,AM,BA,CE,DF,ES,GO,MA,MT,MS,MG,PA,PB,PR,PE,PI,RJ,RN,RS,RO,RR,SC,SP,SE,TO,'

      // CEP: primeiro grupo de 8 dígitos, com ou sem hífen.
      var cepMatch = text.match(/(\d{5})[-\s]?(\d{3})/)
      if (cepMatch) {
        result.cep = cepMatch[1] + cepMatch[2]
        text = text.replace(/,?\s*CEP:?\s*\d{5}-?\d{3}/i, '')
        text = text.replace(/[,\s]+\d{5}-?\d{3}\s*$/, '')
        text = text.trim()
      }

      // Cidade/UF: "Cidade/UF" ou "Cidade - UF" (UF = par válido da lista).
      var segments = text.split(',')
      var cityIdx = -1
      for (var s = segments.length - 1; s >= 0; s--) {
        var segTrim = segments[s].trim()
        var mSlash = segTrim.match(/^(.+?)\s*\/\s*([A-Za-z]{2})$/)
        var mDash = segTrim.match(/^(.+?)\s+[-–]\s*([A-Za-z]{2})$/)
        var mCity = mSlash || mDash
        if (mCity && mCity[1].trim() !== '') {
          var ufCand = mCity[2].toUpperCase()
          if (UFS.indexOf(',' + ufCand + ',') >= 0) {
            result.city = mCity[1].trim()
            result.uf = ufCand
            cityIdx = s
            break
          }
        }
      }
      if (cityIdx >= 0) {
        text = segments.slice(0, cityIdx).join(',')
      }

      // Logradouro + número + complemento + bairro.
      var numIdx = -1
      var mMarker = text.match(/[Nn][.\s]?[º°]/)
      if (mMarker) {
        numIdx = mMarker.index
      } else {
        var mNo = text.match(/\b[Nn][oO]\.?\s+(?=\d)/)
        if (mNo) numIdx = mNo.index
      }

      if (numIdx >= 0) {
        result.street = text
          .substring(0, numIdx)
          .replace(/[,;\s]+$/, '')
          .trim()
        var resto = text.substring(numIdx)
        resto = resto.replace(/^[Nn][.\s]?[º°]\s*/, '')
        resto = resto.replace(/^[Nn][oO]\.?\s+/, '')
        resto = resto.trim()
        if (/^s\/?n/i.test(resto)) {
          result.streetNumber = 's/n'
          resto = resto.replace(/^s\/?n[.\sº°]*/i, '')
        } else {
          var mNum = resto.match(/^([0-9]+[A-Za-z]?)/)
          if (mNum) {
            result.streetNumber = mNum[1]
            resto = resto.substring(mNum[1].length)
          }
        }
        var mComp = resto.match(/^\s*[-–]\s*([^,]+)/)
        if (mComp && mComp[1].trim() !== '') {
          var compCandidate = mComp[1].trim()
          var compLower = compCandidate.toLowerCase()
          var isComp =
            /^(casa|apt|apto|apartamento|sala|bloco|quadra|lote|fundos|andar|sl|km|torre)/.test(
              compLower,
            ) || compCandidate.length <= 15
          if (isComp) {
            result.complement = compCandidate
            resto = resto.substring(mComp[0].length)
          }
        }
        resto = resto.replace(/^[\s,;\-–]+/, '')
        if (result.neighborhood === '' && resto.trim() !== '') {
          var nb = resto.split(',')[0].trim()
          if (nb !== '') result.neighborhood = nb
        }
      } else {
        var parts = text.split(',')
        result.street = parts[0].replace(/[,;\s]+$/, '').trim()
        if (parts.length > 1) {
          var mNumSeg = parts[1].match(/^\s*([0-9]{1,6}[A-Za-z]?)\s*([-–]\s*[^,]+)?$/)
          if (mNumSeg) {
            result.streetNumber = mNumSeg[1]
            if (mNumSeg[2] && result.complement === '') {
              result.complement = mNumSeg[2].replace(/^[-–]\s*/, '').trim()
            }
            if (parts.length > 2 && parts[2].trim() !== '') {
              result.neighborhood = parts[2].trim()
            }
          } else if (parts[1].trim() !== '') {
            result.neighborhood = parts[1].trim()
          }
        }
      }

      return result
    }

    if (guardianName === '') guardianName = studentName
    if (guardianName === '') guardianName = 'Consumidor Final'

    var discriminacao = chargeDescription
    if (studentName !== '' && discriminacao.indexOf(studentName) < 0) {
      discriminacao = discriminacao + ' — Aluno: ' + studentName
    }
    if (discriminacao === '') discriminacao = 'Mensalidade academia'

    // ==== despacho pelo provedor ============================================
    var provedor = settingsValue(e.app, 'provedor_nfse') === 'emitfy' ? 'emitfy' : 'focus'

    if (provedor === 'emitfy') {
      var emEnv = settingsValue(e.app, 'emitfy_ambiente') === 'producao' ? 'producao' : 'sandbox'
      // Credenciais do ambiente salvo (Sandbox/Produção) — helper embutido
      // (JSVM: funções top-level não são visíveis dentro de routerAdd).
      function emitfyCredFor(appRef, env) {
        var prefix = env === 'producao' ? 'emitfy_prod_' : 'emitfy_sandbox_'
        var key1 = trim(settingsValue(appRef, prefix + 'api_key'))
        var secret1 = trim(settingsValue(appRef, prefix + 'api_secret'))
        var company1 = trim(settingsValue(appRef, prefix + 'company_id'))
        if (key1 !== '' && secret1 !== '' && company1 !== '') {
          return {
            complete: true,
            apiKey: key1,
            apiSecret: secret1,
            companyId: company1,
            source: 'ambiente',
          }
        }
        var lgKey = trim(settingsValue(appRef, 'emitfy_api_key'))
        var lgSecret = trim(settingsValue(appRef, 'emitfy_api_secret'))
        var lgCompany = trim(settingsValue(appRef, 'emitfy_company_id'))
        if (lgKey !== '' && lgSecret !== '' && lgCompany !== '') {
          return {
            complete: true,
            apiKey: lgKey,
            apiSecret: lgSecret,
            companyId: lgCompany,
            source: 'legado',
          }
        }
        return {
          complete: false,
          apiKey: key1,
          apiSecret: secret1,
          companyId: company1,
          source: 'incompleto',
        }
      }
      var emCred = emitfyCredFor(e.app, emEnv)
      var emKey = emCred.apiKey
      var emSecret = emCred.apiSecret
      var emCompany = emCred.companyId
      var emBase =
        emEnv === 'producao' ? 'https://api.emitfy.com/v1' : 'https://sandbox-api.emitfy.com/v1'
      var emCityCode = trim(settingsValue(e.app, 'emitfy_codigo_servico_municipal'))
      var emRateRaw = trim(settingsValue(e.app, 'emitfy_iss_aliquota')).replace(',', '.')
      var emRate = Number(emRateRaw)
      // Item LC 116 (cTribNac, 6 dígitos) — settings emitfy_item_lc116, campo
      // da EMITFY (federalServiceCode). NÃO é o
      // nfse_prestador_item_lista_servico, que é campo da Focus. Opcional:
      // vazio = não enviar (Emitfy usa o padrão da empresa).
      var emItem = onlyDigits(settingsValue(e.app, 'emitfy_item_lc116')).substring(0, 6)
      var emNbs = onlyDigits(settingsValue(e.app, 'emitfy_nbs'))
      var emMissing = []
      var emCredLabel = emEnv === 'producao' ? 'Produção' : 'Sandbox'
      if (!emCred.complete) {
        emMissing.push(
          'credenciais do ambiente ' + emCredLabel + ' (API key, API secret e company ID)',
        )
      }
      if (emCityCode === '') emMissing.push('código do serviço municipal')
      if (emNbs === '') emMissing.push('código NBS (9 dígitos)')
      if (emRateRaw === '' || !(emRate >= 0)) emMissing.push('alíquota do ISS')
      if (emMissing.length > 0) {
        return e.json(400, {
          success: false,
          message:
            'Emitfy não configurada: falta ' +
            emMissing.join(', ') +
            '. Preencha em /configuracoes.',
        })
      }

      var emBody = {
        serviceDescription: discriminacao,
        amount: amount,
        cityServiceCode: emCityCode,
        // Código NBS de 9 dígitos (Emissor Nacional / reforma) — settings
        // emitfy_nbs; doc da Emitfy: campo canônico `nbs`.
        nbs: emNbs,
        iss: { rate: emRate, isWithheld: false },
        borrower: {
          name: guardianName,
          email: guardianEmail,
        },
      }
      var emCpf = onlyDigits(guardianCpf)
      if (emCpf !== '') emBody.borrower.taxId = emCpf
      // Telefone do responsável: guardian_phone, senão whatsapp; só dígitos e
      // só quando não vazio (campo omitido do borrower caso contrário).
      var emPhone = onlyDigits(guardianPhone)
      if (emPhone === '') emPhone = onlyDigits(guardianWhatsapp)
      if (emPhone !== '') emBody.borrower.phone = emPhone
      var emPhoneLog = emPhone !== '' ? 'sim' : 'nao'
      // federalServiceCode (item LC 116) só quando preenchido — sem ele a
      // Emitfy usa o item cadastrado na empresa.
      if (emItem !== '') emBody.federalServiceCode = emItem

      // Endereço do tomador no borrower.address — mesma fonte do caminho
      // Focus (students: cep/street/street_number/complement/neighborhood/
      // city/uf, migration 0016). Cada campo só quando não vazio; CEP só
      // dígitos. SEM cityCode/ibge: a API da Emitfy devolve 422 com eles.
      var emAddress = {}
      if (guardianLogradouro !== '') emAddress.street = guardianLogradouro
      if (guardianNumero !== '') emAddress.number = guardianNumero
      if (guardianComplemento !== '') emAddress.complement = guardianComplemento
      if (guardianBairro !== '') emAddress.district = guardianBairro
      if (guardianCity !== '') emAddress.city = guardianCity
      if (guardianUf !== '') emAddress.state = guardianUf
      var emCep = onlyDigits(guardianCep)
      if (emCep !== '') emAddress.zipcode = emCep
      var emAddressKeys = Object.keys(emAddress)
      if (emAddressKeys.length > 0) emBody.borrower.address = emAddress
      // Observabilidade no log (sem segredos): 'fsc=-' confirma que
      // federalServiceCode NÃO foi enviado; 'address=nao' indica cadastro do
      // responsável sem endereço estruturado (migration 0016).
      var emFscLog = emItem !== '' ? emItem : '-'
      var emAddrLog = emAddressKeys.length > 0 ? 'sim' : 'nao'
      console.log(
        '[nfse-reemitir] emitfy charge=' +
          chargeId +
          ' credenciais ambiente=' +
          emEnv +
          ' origem=' +
          emCred.source,
      )

      charge.set('nfse_status', 'enviando')
      charge.set('nfse_erro', '')
      saveCharge(charge)

      var emResp = null
      try {
        emResp = $http.send({
          url: emBase + '/companies/' + emCompany + '/nfse',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            'X-Api-Key': emKey,
            'X-Api-Secret': emSecret,
            'Idempotency-Key': 'nfse-charge-' + chargeId,
          },
          body: JSON.stringify(emBody),
          timeout: 30000,
        })
      } catch (emErr) {
        // Rede/timeout: PENDENTE (a Idempotency-Key evita nota duplicada).
        charge.set('nfse_status', 'pendente')
        charge.set('nfse_message', 'Emissão da NFS-e não concluída (falha de rede).')
        charge.set('nfse_erro', emitfyNetworkMessage(emErr).substring(0, 500))
        saveCharge(charge)
        console.log('[nfse-reemitir] emitfy charge=' + chargeId + ' rede: ' + emErr)
        return e.json(200, {
          success: false,
          nfse_status: 'pendente',
          message:
            'Falha de rede ao chamar a Emitfy. A nota ficou PENDENTE — tente reemitir mais tarde.',
        })
      }

      var emHttp = sanitizeStatus(emResp ? emResp.statusCode : 0)
      var emRaw = emResp && emResp.raw ? String(emResp.raw) : ''
      var emParsed = parseJsonSafe(emRaw)
      if (emHttp >= 400 || emHttp === 0 || !emParsed || emParsed.success !== true) {
        var emMsg = emitfyErrorMessage(emParsed, emRaw)
        if (emMsg === '') emMsg = 'resposta sem detalhe'
        var emErrText = ('Emitfy respondeu HTTP ' + emHttp + ': ' + emMsg).substring(0, 500)
        charge.set('nfse_status', 'erro')
        charge.set('nfse_erro', emErrText)
        charge.set('nfse_message', 'Falha na emissão da NFS-e.')
        saveCharge(charge)
        console.log('[nfse-reemitir] emitfy charge=' + chargeId + ' erro: ' + emErrText)
        return e.json(200, {
          success: false,
          nfse_status: 'erro',
          http_status: emHttp,
          message: emErrText,
        })
      }

      // 200 = nota NA FILA: a autorização vem pela consulta de status.
      var emId = emParsed.data && emParsed.data.id !== undefined ? String(emParsed.data.id) : ''
      charge.set('nfse_status', 'pendente')
      charge.set('nfse_provider_id', emId)
      charge.set('nfse_message', 'A Emitfy aceitou a nota e está processando a autorização.')
      charge.set('nfse_erro', '')
      saveCharge(charge)
      console.log(
        '[nfse-reemitir] emitfy charge=' +
          chargeId +
          ' na fila fsc=' +
          emFscLog +
          ' address=' +
          emAddrLog +
          ' phone=' +
          emPhoneLog,
      )
      return e.json(200, {
        success: true,
        nfse_status: 'pendente',
        message:
          'A Emitfy aceitou a nota e está processando a autorização. Use a consulta para atualizar o status.',
      })
    }

    // ==== PROVEDOR FOCUS (comportamento inalterado) ==========================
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

    // Marca enviando e persiste ANTES da chamada externa.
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

    var parsed = parseJsonSafe(rawBody)
    var focusStatus = parsed ? trim(parsed.status) : ''
    var focusNumeroRps =
      parsed && parsed.numero_rps !== undefined && parsed.numero_rps !== null
        ? String(parsed.numero_rps)
        : ''
    var focusNumero =
      parsed && parsed.numero !== undefined && parsed.numero !== null ? String(parsed.numero) : ''
    var focusCodVerif =
      parsed && parsed.codigo_verificador !== undefined && parsed.codigo_verificador !== null
        ? String(parsed.codigo_verificador)
        : ''
    var focusDataEmissao =
      parsed && parsed.data_emissao !== undefined && parsed.data_emissao !== null
        ? String(parsed.data_emissao)
        : ''
    var focusPdf =
      parsed &&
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
      if (parsed && (focusStatus === 'erro_autorizacao' || focusStatus === 'erro')) {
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

// ==== rota autenticada: consulta de status na Emitfy ========================
// POST /backend/v1/nfse/consultar/{id}: lê a nota na Emitfy pelo
// nfse_provider_id e atualiza número, código verificador, data e erro.
routerAdd('POST', '/backend/v1/nfse/consultar/{id}', (e) => {
  // ==== helpers embutidos ===================================================
  function trim(v) {
    return String(v === undefined || v === null ? '' : v).trim()
  }

  function strOf(v) {
    return v === undefined || v === null ? '' : String(v)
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
      console.log('[nfse-consultar] settings ' + key + ': ' + err)
    }
    return ''
  }

  function parseJsonSafe(raw) {
    try {
      var v = JSON.parse(raw)
      return v && typeof v === 'object' ? v : null
    } catch (errParse) {
      return null
    }
  }

  function emitfyErrorMessage(parsed, raw) {
    if (parsed) {
      if (parsed.error && parsed.error.message) return String(parsed.error.message)
      if (parsed.message) return String(parsed.message)
    }
    var short = trim(raw)
    if (short.length > 300) short = short.substring(0, 300)
    return short
  }

  function saveCharge(rec) {
    try {
      e.app.save(rec)
      return true
    } catch (errSave) {
      console.log('[nfse-consultar] falha ao gravar ' + rec.id + ': ' + errSave)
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

    var provId = trim(charge.getString('nfse_provider_id'))
    if (provId === '') {
      return e.json(400, {
        success: false,
        message: 'Esta cobrança não tem nota enviada à Emitfy para consultar.',
      })
    }

    // Credenciais do ambiente salvo (Sandbox/Produção) — helper embutido
    // (JSVM: funções top-level não são visíveis dentro de routerAdd).
    function emitfyCredFor(appRef, env) {
      var prefix = env === 'producao' ? 'emitfy_prod_' : 'emitfy_sandbox_'
      var key1 = trim(settingsValue(appRef, prefix + 'api_key'))
      var secret1 = trim(settingsValue(appRef, prefix + 'api_secret'))
      var company1 = trim(settingsValue(appRef, prefix + 'company_id'))
      if (key1 !== '' && secret1 !== '' && company1 !== '') {
        return {
          complete: true,
          apiKey: key1,
          apiSecret: secret1,
          companyId: company1,
          source: 'ambiente',
        }
      }
      var lgKey = trim(settingsValue(appRef, 'emitfy_api_key'))
      var lgSecret = trim(settingsValue(appRef, 'emitfy_api_secret'))
      var lgCompany = trim(settingsValue(appRef, 'emitfy_company_id'))
      if (lgKey !== '' && lgSecret !== '' && lgCompany !== '') {
        return {
          complete: true,
          apiKey: lgKey,
          apiSecret: lgSecret,
          companyId: lgCompany,
          source: 'legado',
        }
      }
      return {
        complete: false,
        apiKey: key1,
        apiSecret: secret1,
        companyId: company1,
        source: 'incompleto',
      }
    }
    var emEnv = settingsValue(e.app, 'emitfy_ambiente') === 'producao' ? 'producao' : 'sandbox'
    var emCred = emitfyCredFor(e.app, emEnv)
    var emKey = emCred.apiKey
    var emSecret = emCred.apiSecret
    var emCompany = emCred.companyId
    var emCredLabel = emEnv === 'producao' ? 'Produção' : 'Sandbox'
    if (!emCred.complete) {
      return e.json(400, {
        success: false,
        message:
          'Credenciais da Emitfy não configuradas: preencha as credenciais do ambiente ' +
          emCredLabel +
          ' em /configuracoes.',
      })
    }
    console.log('[nfse-consultar] credenciais ambiente=' + emEnv + ' origem=' + emCred.source)
    var emBase =
      emEnv === 'producao' ? 'https://api.emitfy.com/v1' : 'https://sandbox-api.emitfy.com/v1'

    var resp = null
    try {
      resp = $http.send({
        url: emBase + '/companies/' + emCompany + '/nfse/' + encodeURIComponent(provId),
        method: 'GET',
        headers: {
          accept: 'application/json',
          'X-Api-Key': emKey,
          'X-Api-Secret': emSecret,
        },
        timeout: 30000,
      })
    } catch (errNet) {
      console.log('[nfse-consultar] charge=' + chargeId + ' rede: ' + errNet)
      return e.json(200, {
        success: false,
        message: 'Falha de rede ao consultar a Emitfy: ' + trim(errNet).substring(0, 300),
      })
    }

    var httpStatus = sanitizeStatus(resp ? resp.statusCode : 0)
    var rawBody = resp && resp.raw ? String(resp.raw) : ''
    var parsed = parseJsonSafe(rawBody)
    if (
      httpStatus >= 400 ||
      httpStatus === 0 ||
      !parsed ||
      parsed.success !== true ||
      !parsed.data
    ) {
      var cMsg = emitfyErrorMessage(parsed, rawBody)
      return e.json(200, {
        success: false,
        http_status: httpStatus,
        message: 'Emitfy respondeu HTTP ' + httpStatus + ' na consulta: ' + cMsg,
      })
    }

    var data = parsed.data
    var st = trim(data.status)

    if (st === 'authorized') {
      var fiscal = data.fiscal && typeof data.fiscal === 'object' ? data.fiscal : {}
      var numero = strOf(fiscal.number) || strOf(fiscal.numero)
      var verif =
        strOf(fiscal.verificationCode) ||
        strOf(fiscal.verification_code) ||
        strOf(fiscal.codigoVerificacao)
      charge.set('nfse_status', 'emitida')
      charge.set('nfse_number', numero)
      charge.set('nfse_codigo_verificador', verif)
      charge.set('nfse_data_emissao', strOf(data.emissionDate))
      charge.set(
        'nfse_message',
        'NFS-e ' + (numero !== '' ? 'nº ' + numero + ' ' : '') + 'emitida pela Emitfy.',
      )
      charge.set('nfse_erro', '')
      saveCharge(charge)
      return e.json(200, {
        success: true,
        nfse_status: 'emitida',
        numero: numero,
        message: 'NFS-e autorizada' + (numero !== '' ? ' (nº ' + numero + ')' : '') + '.',
      })
    }

    if (st === 'rejected' || st === 'cancelled') {
      var motivo = strOf(data.rejectionReason) || strOf(data.message) || 'sem motivo informado'
      var erroTxt = ('Emitfy: nota ' + st + ' — ' + motivo).substring(0, 500)
      charge.set('nfse_status', 'erro')
      charge.set('nfse_erro', erroTxt)
      charge.set('nfse_message', 'Falha na emissão da NFS-e.')
      saveCharge(charge)
      return e.json(200, { success: false, nfse_status: 'erro', message: erroTxt })
    }

    // Ainda na fila/processando: mantém pendente.
    charge.set('nfse_status', 'pendente')
    charge.set('nfse_message', 'A Emitfy ainda processa a nota (status: ' + st + ').')
    saveCharge(charge)
    return e.json(200, {
      success: true,
      nfse_status: 'pendente',
      message: 'A Emitfy ainda está processando a nota (status: ' + st + ').',
    })
  } catch (errFatal) {
    console.log('[nfse-consultar] erro inesperado: ' + errFatal)
    return e.json(200, {
      success: false,
      message:
        'Erro inesperado ao consultar a nota. Detalhe técnico: ' + trim(errFatal).substring(0, 300),
    })
  }
})
