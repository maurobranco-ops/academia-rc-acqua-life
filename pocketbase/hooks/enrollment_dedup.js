// pocketbase/hooks/enrollment_dedup.js
// RC Acqua Life — Idempotência server-side contra duplicação de fichas do /matricula.
//
// Causa investigada: o guard de duplo envio do formulário público era baseado em
// STATE do React (if (submitting) return), que não atualiza no mesmo tick — dois
// cliques/touches rápidos no botão passavam pelos DOIS handlers e os DOIS
// pb.collection('enrollment_requests').create(...) partiam. O formulário agora
// também tem um guard síncrono (ref), mas o servidor é a última linha: quando
// chega um segundo create com o MESMO aluno (CPF/nascimento/nome), MESMO
// responsável (CPF) e created muito próximo (≤ 120s) do primeiro, ele é recusado
// com 400 e a mensagem pede para aguardar — o cliente não reenvia em loop.
//
// Regras de segurança do bloqueio (para NUNCA apagar/bloquear dado legítimo):
// - Compara student_cpf (ignorando pontuação) quando o CPF tem 11 dígitos; sem
//   CPF válido nos dois, cai para (nascimento + nome normalizado).
// - Responsável: mesmo guardian_cpf (ou mesmo nome normalizado quando um dos
//   CPFs está vazio) OU aluno é o próprio responsável nos dois.
// - Janela: 120 segundos entre created dos dois registros.
// - Nunca recusa create AUTENTICADO (aprovação/admin criando à mão em
//   /matriculas) — o dedupe só vale para o create público anônimo.
// Sem optional chaining (goja); helpers embutidos no callback.
//
onRecordCreate((e) => {
  var collectionName = ''
  try {
    if (e.record && e.record.collection && e.record.collection()) {
      collectionName = e.record.collection().name || ''
    }
  } catch (errColl) {
    collectionName = ''
  }
  if (!collectionName && e.collection && e.collection.name) {
    collectionName = e.collection.name
  }
  if (collectionName !== 'enrollment_requests') {
    return e.next()
  }
  // Só o create PÚBLICO (anônimo) do /matricula é deduplicado. O admin
  // autenticado criando à mão nunca é bloqueado.
  var authId = ''
  try {
    var info = e.requestInfo()
    if (info && info.auth && info.auth.id) authId = info.auth.id
  } catch (errAuth) {
    authId = ''
  }
  if (authId) {
    return e.next()
  }

  var onlyDigits = function (s) {
    return String(s || '').replace(/\D/g, '')
  }
  var normText = function (s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
  }

  var newCpf = onlyDigits(e.record.getString('student_cpf'))
  var newBirth = String(e.record.getString('student_birth_date') || '')
  var newName = normText(e.record.getString('student_name'))
  var newGuardianCpf = onlyDigits(e.record.getString('guardian_cpf'))
  var newGuardianName = normText(e.record.getString('guardian_name'))
  var newCreated = e.record.getDateTime('created').string()

  // Janela: created do novo registro vs created do candidato (ISO 8601 —
  // comparação lexicográfica vale como cronológica para o mesmo formato).
  var withinWindow = function (otherCreated) {
    return Math.abs(Date.parse(newCreated) - Date.parse(otherCreated)) <= 120000
  }

  var sameStudent = function (r) {
    var rCpf = onlyDigits(r.getString('student_cpf'))
    if (newCpf.length === 11 && rCpf.length === 11) return newCpf === rCpf
    var rBirth = String(r.getString('student_birth_date') || '')
    var rName = normText(r.getString('student_name'))
    return newBirth === rBirth && newName === rName
  }
  var sameGuardian = function (r) {
    var rGuardianCpf = onlyDigits(r.getString('guardian_cpf'))
    if (newGuardianCpf.length === 11 && rGuardianCpf.length === 11) {
      return newGuardianCpf === rGuardianCpf
    }
    return newGuardianName !== '' && newGuardianName === normText(r.getString('guardian_name'))
  }

  var existing = []
  try {
    existing = $app.findRecordsByFilter('enrollment_requests', "status != 'recusada'", '', 200, 0)
  } catch (errFind) {
    console.log('[enrollment-dedup] Erro ao buscar fichas existentes:', errFind)
    return e.next()
  }

  var now = new Date().toISOString()
  for (var i = 0; i < existing.length; i++) {
    var r = existing[i]
    var rCreated = r.getDateTime('created').string()
    if (!withinWindow(rCreated)) continue
    if (!sameStudent(r) || !sameGuardian(r)) continue

    // Duplicata: recusa o NOVO (o primeiro fica). 400 com mensagem clara em
    // português — o formulário mostra o banner vermelho padrão.
    console.log(
      '[enrollment-dedup] create público duplicado recusado: nova ficha de ' +
        newName +
        ' a ' +
        Math.round(Math.abs(Date.parse(newCreated) - Date.parse(rCreated)) / 1000) +
        's da ficha ' +
        r.id,
    )
    throw new BadRequestError(
      'Sua matrícula já foi recebida há pouco tempo — aguarde a confirmação de envio; não é necessário enviar novamente.',
    )
  }
  return e.next()
}, 'enrollment_requests')
