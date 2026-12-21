// pocketbase/migrations/1733000003_nfse_emit_fields.js
//
// Campos da NFS-e na quitação (Parte 1/2 — backend):
//   • charges.nfse_status: recriado com a lista completa de valores
//     (pendente | pendente_credenciais | enviando | emitida | erro |
//     nao_solicitada). "nao_solicitada" é a marca deixada quando a quitação
//     foi em ESPÉCIE — a Parte 2 (tela) pergunta ao usuário se deseja emitir.
//   • charges.nfse_rps: número do RPS devolvido pela Focus (ex.: "1").
//   • charges.nfse_data_emissao: data/hora de emissão da nota (texto ISO).
//   • charges.nfse_codigo_verificador: código de verificação da nota.
//   • charges.nfse_erro: mensagem legível do último erro (status pendente/erro).
// nfse_number, nfse_pdf_url e nfse_message já existem (migration 0036) e
// continuam em uso (numero da nota, url do PDF, mensagem de status).
//
// Regras do JSVM (goja): SEM optional chaining; sem métodos de objeto host
// além dos documentados ("Object has no member 'set'/'get'"). O select é
// recriado (removeByName + add) no padrão da migration 0036 — os dados da
// coluna são preservados (select continua text no SQLite).
migrate(
  (app) => {
    const charges = app.findCollectionByNameOrId('charges')

    // nfse_status: recriado com a lista completa de valores (idempotente).
    const statusWanted = [
      'pendente',
      'pendente_credenciais',
      'enviando',
      'emitida',
      'erro',
      'nao_solicitada',
    ]
    const statusField = charges.fields.getByName('nfse_status')
    if (statusField) charges.fields.removeByName('nfse_status')
    charges.fields.add(
      new SelectField({
        name: 'nfse_status',
        maxSelect: 1,
        values: statusWanted,
      }),
    )

    const wantedText = [
      'nfse_rps',
      'nfse_data_emissao',
      'nfse_codigo_verificador',
      'nfse_erro',
      // Garante que nada falte mesmo em bases onde 0036 não rodou completa:
      'nfse_number',
      'nfse_pdf_url',
      'nfse_message',
    ]
    for (let i = 0; i < wantedText.length; i++) {
      if (!charges.fields.getByName(wantedText[i])) {
        charges.fields.add(new TextField({ name: wantedText[i] }))
      }
    }

    app.save(charges)
  },
  (app) => {
    try {
      const charges = app.findCollectionByNameOrId('charges')
      const remove = ['nfse_rps', 'nfse_data_emissao', 'nfse_codigo_verificador', 'nfse_erro']
      for (let i = 0; i < remove.length; i++) {
        if (charges.fields.getByName(remove[i])) charges.fields.removeByName(remove[i])
      }
      app.save(charges)
    } catch (_) {}
  },
)
