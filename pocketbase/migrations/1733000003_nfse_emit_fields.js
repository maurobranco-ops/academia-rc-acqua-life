// pocketbase/migrations/1733000003_nfse_emit_fields.js
//
// Campos da NFS-e na quitação (Parte 1/2 — backend):
//   • charges.nfse_status: acrescenta "nao_solicitada" e "processando" aos
//     valores existentes (pendente | pendente_credenciais | enviando |
//     emitida | erro) e inclui a própria "enviando" já presente. Vazio =
//     ainda não processada. "nao_solicitada" é a marca deixada quando a
//     quitação foi em ESPÉCIE (a Parte 2 pergunta ao usuário se deseja emitir).
//   • charges.nfse_rps: número do RPS devolvido pela Focus (ex.: "1").
//   • charges.nfse_data_emissao: data/hora de emissão da nota (texto ISO).
//   • charges.nfse_codigo_verificador: código de verificação da nota.
//   • charges.nfse_erro: mensagem legível do último erro (status pendente/erro).
// nfse_number, nfse_pdf_url e nfse_message já existem (migration 0036) e
// continuam em uso (numero da nota, url do PDF, mensagem de status).
migrate(
  (app) => {
    const charges = app.findCollectionByNameOrId('charges')

    const statusField = charges.fields.getByName('nfse_status')
    if (statusField) {
      const values = statusField.values || []
      const wanted = [
        'pendente',
        'pendente_credenciais',
        'enviando',
        'emitida',
        'erro',
        'nao_solicitada',
        'processando',
      ]
      let changed = false
      for (let i = 0; i < wanted.length; i++) {
        if (values.indexOf(wanted[i]) < 0) {
          values.push(wanted[i])
          changed = true
        }
      }
      if (changed) statusField.set('values', values)
    }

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
