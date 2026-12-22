/// <reference path="../pb_data/types.d.ts" />
// Migration 1733000004 — Nova atividade "Funcional" no formulário público de
// matrícula (/matricula): o select multi `activities` da collection
// enrollment_requests só aceitava natacao/hidroginastica, então um envio
// marcando Funcional era recusado com 400. Acrescenta 'funcional' aos valores
// aceitos e amplia maxSelect para 3. Idempotente.
migrate(
  (app) => {
    const req = app.findCollectionByNameOrId('enrollment_requests')
    const field = req.fields.getByName('activities')
    if (!field) {
      req.fields.add(
        new SelectField({
          name: 'activities',
          maxSelect: 3,
          values: ['natacao', 'hidroginastica', 'funcional'],
        }),
      )
      app.save(req)
      return
    }

    const currentValues = field.values || []
    const maxSelect = typeof field.maxSelect === 'number' ? field.maxSelect : 1
    const needsValues = !currentValues.includes('funcional')
    const needsMax = maxSelect < 3
    if (!needsValues && !needsMax) return

    // PocketBase não permite acrescentar valores ao select in-place com
    // segurança: remove e recria o campo com o mesmo nome (mesma técnica da
    // migration 0024, que já fez o mesmo para maxSelect 1 → 2).
    req.fields.removeByName('activities')
    req.fields.add(
      new SelectField({
        name: 'activities',
        maxSelect: needsMax ? 3 : maxSelect,
        values: needsValues ? [...currentValues, 'funcional'] : currentValues,
      }),
    )
    app.save(req)
  },
  (app) => {
    try {
      const req = app.findCollectionByNameOrId('enrollment_requests')
      req.fields.removeByName('activities')
      req.fields.add(
        new SelectField({
          name: 'activities',
          maxSelect: 2,
          values: ['natacao', 'hidroginastica'],
        }),
      )
      app.save(req)
    } catch (_) {}
  },
)
