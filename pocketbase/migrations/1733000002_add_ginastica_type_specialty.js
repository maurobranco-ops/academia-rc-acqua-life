// 1733000002_add_ginastica_type_specialty.js
// RC Acqua Life — "Ginástica" substitui "Funcional" na nomenclatura da UI.
//
// - classes.type: passa a aceitar também 'ginastica'. O valor antigo
//   'funcional' continua na lista para que turmas já gravadas com ele
//   sigam carregando/salvando (a exibição como "Ginástica" é feita na UI).
// - instructors.specialty: adiciona 'ginastica' como opção (além de
//   natacao/hidroginastica/ambos, que continuam válidos).
//
// Roda em goja: sem optional chaining.

migrate(
  (app) => {
    const classes = app.findCollectionByNameOrId('classes')
    const typeField = classes.fields.getByName('type')
    if (typeField) {
      typeField.values = ['natacao', 'hidroginastica', 'funcional', 'ginastica']
      typeField.maxSelect = 1
    }
    app.save(classes)

    const instructors = app.findCollectionByNameOrId('instructors')
    const specialtyField = instructors.fields.getByName('specialty')
    if (specialtyField) {
      specialtyField.values = ['natacao', 'hidroginastica', 'ambos', 'ginastica']
      specialtyField.maxSelect = 1
    }
    app.save(instructors)
  },
  (app) => {
    try {
      const classes = app.findCollectionByNameOrId('classes')
      const typeField = classes.fields.getByName('type')
      if (typeField) {
        typeField.values = ['natacao', 'hidroginastica', 'funcional']
      }
      app.save(classes)

      const instructors = app.findCollectionByNameOrId('instructors')
      const specialtyField = instructors.fields.getByName('specialty')
      if (specialtyField) {
        specialtyField.values = ['natacao', 'hidroginastica', 'ambos']
      }
      app.save(instructors)
    } catch (_) {}
  },
)
