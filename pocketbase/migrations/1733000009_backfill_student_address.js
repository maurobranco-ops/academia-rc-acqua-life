// Backfill do endereço legado dos alunos importados do Bubble — RC Acqua Life.
//
// Os alunos importados via CSV do Bubble têm o endereço apenas no campo de
// texto legado `students.address` (ex.: "Rua Manoel Nunes dos Santos, Nº 378
// - casa B, Jardim Aeroporto, Bayeux/PB, CEP 58113-600") e os campos
// estruturados da migration 0016 (cep/street/street_number/complement/
// neighborhood/city/uf) vazios — o que fazia o hook nfse_emit.js registrar
// address=nao e as NFS-e saírem sem endereço do tomador.
//
// Idempotente: só toca em aluno com `address` (legado) não vazio e campos
// estruturados vazios; NUNCA sobrescreve campo já preenchido e só grava o
// que o parse extrair de fato. Reexecutar não muda nada (na segunda volta os
// campos já não estão mais vazios).
//
// Regras de parse:
//   • CEP: primeiro grupo de 8 dígitos, com ou sem hífen (ex.: 58113-600 /
//     58113600).
//   • cidade e UF: padrão "Cidade/UF" (também "Cidade - PB"); UF validada
//     contra a lista oficial de UFs.
//   • número: após marcador Nº/N°/nº/N.º (ou "No 378" com dígitos); tolera
//     "s/n" (sem número). Fallback sem marcador: segmento puramente numérico
//     depois do logradouro ("Rua X, 378, ...").
//   • logradouro = texto antes do número (sem vírgula final).
//   • complemento: trecho depois do número separado por "-" (ex.: "casa B").
//   • bairro: trecho entre o número (e/ou complemento) e a cidade.
// Sem optional chaining (goja/JSVM). Down é no-op (backfill não é reversível
// sem perder dados que o próprio aluno/matricula tenha preenchido depois).
migrate(
  (app) => {
    var students = app.findCollectionByNameOrId('students')

    var records
    try {
      records = app.findRecordsByFilter('students', "address != ''", '', 0, 0)
    } catch (errFind) {
      console.log('[backfill-enderecos] alunos com address legado: ' + errFind)
      return
    }

    var updated = 0
    var skipped = 0

    for (var i = 0; i < records.length; i++) {
      var rec = records[i]
      var legacy = String(rec.getString('address') || '').trim()
      if (legacy === '') continue

      // Campos estruturados atuais — o backfill só completa os VAZIOS.
      var cepAtual = String(rec.getString('cep') || '').trim()
      var streetAtual = String(rec.getString('street') || '').trim()
      var numeroAtual = String(rec.getString('street_number') || '').trim()
      var complAtual = String(rec.getString('complement') || '').trim()
      var bairroAtual = String(rec.getString('neighborhood') || '').trim()
      var cityAtual = String(rec.getString('city') || '').trim()
      var ufAtual = String(rec.getString('uf') || '').trim()

      if (
        cepAtual !== '' &&
        streetAtual !== '' &&
        numeroAtual !== '' &&
        bairroAtual !== '' &&
        cityAtual !== '' &&
        ufAtual !== ''
      ) {
        skipped++
        continue
      }

      var parsed = parseLegacyAddress(legacy)

      // Só grava o que o parse extraiu de fato — e somente no campo vazio.
      var changed = false
      if (cepAtual === '' && parsed.cep !== '') {
        rec.set('cep', parsed.cep)
        changed = true
      }
      if (streetAtual === '' && parsed.street !== '') {
        rec.set('street', parsed.street)
        changed = true
      }
      if (numeroAtual === '' && parsed.streetNumber !== '') {
        rec.set('street_number', parsed.streetNumber)
        changed = true
      }
      if (complAtual === '' && parsed.complement !== '') {
        rec.set('complement', parsed.complement)
        changed = true
      }
      if (bairroAtual === '' && parsed.neighborhood !== '') {
        rec.set('neighborhood', parsed.neighborhood)
        changed = true
      }
      if (cityAtual === '' && parsed.city !== '') {
        rec.set('city', parsed.city)
        changed = true
      }
      if (ufAtual === '' && parsed.uf !== '') {
        rec.set('uf', parsed.uf)
        changed = true
      }

      if (!changed) {
        skipped++
        continue
      }
      try {
        app.save(rec)
        updated++
      } catch (errSave) {
        console.log('[backfill-enderecos] falha ao gravar aluno ' + rec.id + ': ' + errSave)
      }
    }

    console.log(
      '[backfill-enderecos] alunos atualizados: ' +
        updated +
        ' (ignorados já preenchidos/sem extração: ' +
        skipped +
        ')',
    )

    // ==== parse do endereço legado (embutido — goja/JSVM) =====================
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

      // --- CEP: primeiro grupo de 8 dígitos, com ou sem hífen ---------------
      var cepMatch = text.match(/(\d{5})[-\s]?(\d{3})/)
      if (cepMatch) {
        result.cep = cepMatch[1] + cepMatch[2]
        // Remove o trecho do CEP ("CEP 58113-600" ou um CEP no fim) para o
        // parse do resto não confundir dígitos com número da casa.
        text = text.replace(/,?\s*CEP:?\s*\d{5}-?\d{3}/i, '')
        text = text.replace(/[,\s]+\d{5}-?\d{3}\s*$/, '')
        text = text.trim()
      }

      // --- cidade/UF: "Cidade/UF" (ou "Cidade - UF") ------------------------
      var segments = text.split(',')
      var cityIdx = -1
      for (var s = segments.length - 1; s >= 0; s--) {
        var segTrim = segments[s].trim()
        var mSlash = segTrim.match(/^(.+?)\s*\/\s*([A-Za-z]{2})$/)
        var mDash = segTrim.match(/^(.+?)\s+[-–]\s*([A-Za-z]{2})$/)
        var mCity = mSlash || mDash
        if (mCity && mCity[1].trim() !== '') {
          var ufCand = mCity[2].toUpperCase()
          // UF tem de ser um par válido da lista oficial — evita pegar
          // "Jardim Aeroporto" como cidade/UF.
          if (UFS.indexOf(',' + ufCand + ',') >= 0) {
            result.city = mCity[1].trim()
            result.uf = ufCand
            cityIdx = s
            break
          }
        }
      }
      if (cityIdx >= 0) {
        // Remove a cidade (e tudo depois dela) da análise do endereço.
        text = segments.slice(0, cityIdx).join(',')
      }

      // --- logradouro + número + complemento + bairro -----------------------
      var numIdx = -1
      var mMarker = text.match(/[Nn][.\s]?[º°]/)
      if (mMarker) {
        numIdx = mMarker.index
      } else {
        // Tolerância: "No 378"/"no. 378" — só com dígitos logo depois (o \b
        // impede casar o "no" de "Manoel").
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
          // "s/n", "s/nº" — sem número.
          result.streetNumber = 's/n'
          resto = resto.replace(/^s\/?n[.\sº°]*/i, '')
        } else {
          // Número = dígitos com sufixo de letra GRUDADO ("378A"); " - casa B"
          // NÃO entra aqui (fica como complemento).
          var mNum = resto.match(/^([0-9]+[A-Za-z]?)/)
          if (mNum) {
            result.streetNumber = mNum[1]
            resto = resto.substring(mNum[1].length)
          }
        }
        // Complemento: trecho depois do número separado por "-" (ex.:
        // " - casa B", " - apto 101") — mas NÃO o começo do bairro.
        var mComp = resto.match(/^\s*[-–]\s*([^,]+)/)
        if (mComp && mComp[1].trim() !== '') {
          var compCandidate = mComp[1].trim()
          // Heurística de complemento vs. bairro: complemento costuma começar
          // com casa/apto/sala/bloco/... ou ser curto.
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
        // O que sobrou entre o número/complemento e a cidade é o bairro.
        resto = resto.replace(/^[\s,;\-–]+/, '')
        if (result.neighborhood === '' && resto.trim() !== '') {
          var nb = resto.split(',')[0].trim()
          if (nb !== '') result.neighborhood = nb
        }
      } else {
        // Sem marcador de número: "Rua X, 378, Jardim Aeroporto" — segmento
        // puramente numérico logo após o logradouro é o número.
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
  },
  (app) => {
    // Down: no-op — não há como saber quais valores vieram do parse e quais
    // foram preenchidos depois pelo app; reverter apagaria dado válido.
    console.log('[backfill-enderecos] down: no-op')
  },
)
