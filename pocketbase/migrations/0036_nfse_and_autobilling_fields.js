// pocketbase/migrations/0036_nfse_and_autobilling_fields.js
migrate(
  (app) => {
    const charges = app.findCollectionByNameOrId('charges')

    // ---- Parte 2: quitação com forma de pagamento --------------------
    // Competência de referência (AAAA-MM) usada pela geração automática
    // diária para a checagem anti-duplicidade por aluno + mês.
    if (!charges.fields.getByName('reference_month')) {
      charges.fields.add(new TextField({ name: 'reference_month' }))
    }

    // Data da quitação (pura, AAAA-MM-DD) e forma de pagamento recebida.
    if (!charges.fields.getByName('paid_date')) {
      charges.fields.add(new DateField({ name: 'paid_date' }))
    }
    if (!charges.fields.getByName('paid_method')) {
      charges.fields.add(
        new SelectField({
          name: 'paid_method',
          maxSelect: 1,
          values: ['especie', 'pix', 'cartao'],
        }),
      )
    }

    // ---- Parte 3: NFS-e via Focus NFe ----------------------------------
    // pendente | pendente_credenciais | enviando | emitida | erro
    if (!charges.fields.getByName('nfse_status')) {
      charges.fields.add(
        new SelectField({
          name: 'nfse_status',
          maxSelect: 1,
          values: ['pendente', 'pendente_credenciais', 'enviando', 'emitida', 'erro'],
        }),
      )
    }
    if (!charges.fields.getByName('nfse_number')) {
      charges.fields.add(new TextField({ name: 'nfse_number' }))
    }
    if (!charges.fields.getByName('nfse_pdf_url')) {
      charges.fields.add(new TextField({ name: 'nfse_pdf_url' }))
    }
    if (!charges.fields.getByName('nfse_message')) {
      charges.fields.add(new TextField({ name: 'nfse_message' }))
    }

    app.save(charges)

    // ---- settings: dados do prestador exigidos pela NFS-e --------------
    const settings = app.findCollectionByNameOrId('settings')
    if (!settings.fields.getByName('nfse_prestador_cnpj')) {
      settings.fields.add(new TextField({ name: 'nfse_prestador_cnpj' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_razao_social' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_inscricao_municipal' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_cnae' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_item_lista_servico' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_codigo_municipio' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_uf' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_cep' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_logradouro' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_bairro' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_email' }))
      settings.fields.add(new TextField({ name: 'nfse_prestador_telefone' }))
    }
    app.save(settings)
  },
  (app) => {
    try {
      const charges = app.findCollectionByNameOrId('charges')
      const fields = [
        'reference_month',
        'paid_date',
        'paid_method',
        'nfse_status',
        'nfse_number',
        'nfse_pdf_url',
        'nfse_message',
      ]
      for (let i = 0; i < fields.length; i++) {
        if (charges.fields.getByName(fields[i])) charges.fields.removeByName(fields[i])
      }
      app.save(charges)

      const settings = app.findCollectionByNameOrId('settings')
      const sfields = [
        'nfse_prestador_cnpj',
        'nfse_prestador_razao_social',
        'nfse_prestador_inscricao_municipal',
        'nfse_prestador_cnae',
        'nfse_prestador_item_lista_servico',
        'nfse_prestador_codigo_municipio',
        'nfse_prestador_uf',
        'nfse_prestador_cep',
        'nfse_prestador_logradouro',
        'nfse_prestador_bairro',
        'nfse_prestador_email',
        'nfse_prestador_telefone',
      ]
      for (let j = 0; j < sfields.length; j++) {
        if (settings.fields.getByName(sfields[j])) settings.fields.removeByName(sfields[j])
      }
      app.save(settings)
    } catch (_) {}
  },
)
