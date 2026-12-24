// 1733000007_dedup_enrollment_requests.js
// RC Acqua Life — limpeza idempotente de fichas de matrícula DUPLICADAS, causadas
// pelo duplo envio do formulário público /matricula (guard de submit state-based
// deixava passar dois creates no mesmo instante).
//
// Critério de igualdade FORTE (para NUNCA apagar dado legítimo — ex.: irmãos com
// nomes parecidos matriculados no mesmo dia):
// - Mesmo CPF do aluno (sem pontuação, 11 dígitos) OU (sem CPF válido nos dois)
//   mesma data de nascimento + mesmo nome normalizado (sem acentos, case/space-insensitive).
// - MESMO responsável: mesmo CPF do responsável (11 dígitos) OU mesmo nome do
//   responsável normalizado quando um dos CPFs está vazio.
// - Criados MUITO PRÓXIMOS: janela de 120 segundos entre os dois `created`.
// - Mantém o PRIMEIRO (created mais antigo); remove o(s) seguinte(s).
// No-op em banco vazio e quando não há pares que satisfaçam TODOS os critérios.
// Roda em goja: sem optional chaining; helpers dentro do callback.
migrate(
  (app) => {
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
    var ts = function (r) {
      var dt = r.getDateTime('created')
      return Date.parse(dt.string())
    }

    var rows = []
    try {
      rows = app.findRecordsByFilter('enrollment_requests', '', 'created', 500, 0)
    } catch (errFind) {
      console.log('[1733000007] Coleção enrollment_requests indisponível:', errFind)
      return
    }
    if (rows.length < 2) return

    var removed = 0
    // Índices já descartados (removidos ou já usados como "mantido").
    var dropped = {}
    for (var i = 0; i < rows.length; i++) {
      if (dropped[i]) continue
      var keep = rows[i]
      for (var j = i + 1; j < rows.length; j++) {
        if (dropped[j]) continue
        var cand = rows[j]
        // Janela de 120s entre os dois created.
        if (Math.abs(ts(cand) - ts(keep)) > 120000) continue
        // Mesmo aluno: CPF (quando os dois têm 11 dígitos) ou nascimento+nome.
        var keepCpf = onlyDigits(keep.getString('student_cpf'))
        var candCpf = onlyDigits(cand.getString('student_cpf'))
        var sameStudent =
          keepCpf.length === 11 && candCpf.length === 11
            ? keepCpf === candCpf
            : String(keep.getString('student_birth_date')) ===
                String(cand.getString('student_birth_date')) &&
              normText(keep.getString('student_name')) === normText(cand.getString('student_name'))
        if (!sameStudent) continue
        // Mesmo responsável: CPF (quando os dois têm 11 dígitos) ou nome
        // normalizado quando um dos CPFs está vazio.
        var keepG = onlyDigits(keep.getString('guardian_cpf'))
        var candG = onlyDigits(cand.getString('guardian_cpf'))
        var sameGuardian =
          keepG.length === 11 && candG.length === 11
            ? keepG === candG
            : normText(keep.getString('guardian_name')) !== '' &&
              normText(keep.getString('guardian_name')) ===
                normText(cand.getString('guardian_name'))
        if (!sameGuardian) continue

        // Par duplicado evidenciado: remove o mais NOVO (cand) e mantém keep.
        try {
          app.delete(cand)
          dropped[j] = true
          removed++
          console.log(
            '[1733000007] Ficha duplicada removida:',
            cand.id,
            '(mantida',
            keep.id,
            '—',
            normText(keep.getString('student_name')) + ')',
          )
        } catch (errDel) {
          console.log('[1733000007] Falha ao remover duplicata', cand.id, ':', errDel)
        }
      }
    }
    if (removed > 0) {
      console.log('[1733000007] Duplicatas removidas:', removed)
    } else {
      console.log('[1733000007] Nenhuma duplicata encontrada — no-op.')
    }
  },
  (app) => {
    // Down: duplicatas removidas não são restauráveis (a migração é corretiva).
  },
)
