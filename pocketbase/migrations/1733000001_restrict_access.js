// 1733000001_restrict_access.js
// RC Acqua Life — restringe acesso a dados de alunos e finanças.
//
// - `users`: criação de conta só para o e-mail autorizado (signup fechado).
//   A coleção `users` não tem campo `role`, então o controle de papel usa
//   o e-mail do administrador.
// - `students`, `payments`, `charges`, `transactions`: listar e visualizar
//   só para o administrador. Create/update/delete continuam como estavam.
//
// Não altera /matricula (enrollment_requests) nem o link de atualização de
// ficha (hooks /backend/v1/update-link, que rodam como superusuário).
//
// Roda em goja: sem optional chaining.

migrate(
  (app) => {
    const users = app.findCollectionByNameOrId('users')
    users.createRule =
      "@request.auth.id != '' && @request.auth.email = 'maurobranco@incidesolar.com.br'"
    app.save(users)

    const students = app.findCollectionByNameOrId('students')
    students.listRule =
      "@request.auth.id != '' && @request.auth.email = 'maurobranco@incidesolar.com.br'"
    students.viewRule =
      "@request.auth.id != '' && @request.auth.email = 'maurobranco@incidesolar.com.br'"
    app.save(students)

    const payments = app.findCollectionByNameOrId('payments')
    payments.listRule =
      "@request.auth.id != '' && @request.auth.email = 'maurobranco@incidesolar.com.br'"
    payments.viewRule =
      "@request.auth.id != '' && @request.auth.email = 'maurobranco@incidesolar.com.br'"
    app.save(payments)

    const charges = app.findCollectionByNameOrId('charges')
    charges.listRule =
      "@request.auth.id != '' && @request.auth.email = 'maurobranco@incidesolar.com.br'"
    charges.viewRule =
      "@request.auth.id != '' && @request.auth.email = 'maurobranco@incidesolar.com.br'"
    app.save(charges)

    const transactions = app.findCollectionByNameOrId('transactions')
    transactions.listRule =
      "@request.auth.id != '' && @request.auth.email = 'maurobranco@incidesolar.com.br'"
    transactions.viewRule =
      "@request.auth.id != '' && @request.auth.email = 'maurobranco@incidesolar.com.br'"
    app.save(transactions)
  },
  (app) => {
    // Rollback: restaura list/view para "usuário autenticado" (regra original).
    // O createRule do users NÃO é reaberto no rollback: reabrir o cadastro
    // público é justamente o problema corrigido por esta migração.
    const restore = ['students', 'payments', 'charges', 'transactions']
    for (const name of restore) {
      const col = app.findCollectionByNameOrId(name)
      col.listRule = "@request.auth.id != ''"
      col.viewRule = "@request.auth.id != ''"
      app.save(col)
    }
  },
)
