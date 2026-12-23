// pocketbase/migrations/1733000006_charges_nfse_provider_id.js
//
// Campo charges.nfse_provider_id: id da nota no provedor alternativo (Emitfy),
// usado pela consulta de status POST /backend/v1/nfse/consultar/{id}.
// Idempotente: só adiciona se ainda não existir.
migrate(
  (app) => {
    const charges = app.findCollectionByNameOrId('charges')
    if (!charges.fields.getByName('nfse_provider_id')) {
      charges.fields.add(new TextField({ name: 'nfse_provider_id' }))
      app.save(charges)
    }
  },
  (app) => {
    const charges = app.findCollectionByNameOrId('charges')
    if (charges.fields.getByName('nfse_provider_id')) {
      charges.fields.removeByName('nfse_provider_id')
      app.save(charges)
    }
  },
)
