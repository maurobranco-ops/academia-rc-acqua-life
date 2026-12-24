// pocketbase/migrations/1733000008_emitfy_credentials_per_environment.js
//
// Credenciais da Emitfy POR AMBIENTE — RC Acqua Life.
// Até aqui API Key, API Secret e Company ID viviam em chaves compartilhadas
// (emitfy_api_key, emitfy_api_secret, emitfy_company_id). Passam a existir DOIS
// conjuntos, um por perfil:
//   Sandbox:   emitfy_sandbox_api_key / emitfy_sandbox_api_secret /
//              emitfy_sandbox_company_id
//   Produção:  emitfy_prod_api_key / emitfy_prod_api_secret /
//              emitfy_prod_company_id
// O ambiente ativo continua em emitfy_ambiente (sandbox | producao) e o hook
// nfse_emit.js escolhe o conjunto pela chave do ambiente salvo. Os demais dados
// (Item LC 116, NBS, código do serviço municipal, alíquota ISS) continuam
// COMPARTILHADOS entre os ambientes. Focus NFe: nenhuma chave tocada.
//
// Migração IDEMPOTENTE: cria cada chave nova SOMENTE se ainda não existir e,
// no primeiro apply, copia o valor das chaves legadas para o perfil SANDBOX
// (estamos em homologação). As chaves legadas NÃO são apagadas — ficam como
// fallback (o hook só as lê quando a chave do ambiente ativo está vazia).
//
// Regras do JSVM (goja): SEM optional chaining; registros via new Record.
migrate(
  (app) => {
    const settingsCol = app.findCollectionByNameOrId('settings')

    // Valor atual da chave legada (ou '') — usado para semear o Sandbox.
    function legacyValue(key) {
      try {
        const rec = app.findFirstRecordByData('settings', 'key', key)
        return String(rec.getString('value') || '')
      } catch (_) {
        return ''
      }
    }

    const seeds = {
      emitfy_sandbox_api_key: legacyValue('emitfy_api_key'),
      emitfy_sandbox_api_secret: legacyValue('emitfy_api_secret'),
      emitfy_sandbox_company_id: legacyValue('emitfy_company_id'),
      emitfy_prod_api_key: '',
      emitfy_prod_api_secret: '',
      emitfy_prod_company_id: '',
    }

    const keys = Object.keys(seeds)
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      let exists = true
      try {
        app.findFirstRecordByData('settings', 'key', key)
      } catch (_) {
        exists = false
      }
      if (!exists) {
        const rec = new Record(settingsCol)
        rec.set('key', key)
        rec.set('value', seeds[key])
        app.save(rec)
      }
    }
  },
  (app) => {
    // Rollback não apaga registros: podem conter credenciais digitadas pelo
    // usuário. Mantém os dados (inofensivos sem o hook de Emitfy).
  },
)
