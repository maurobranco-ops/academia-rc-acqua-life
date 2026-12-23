// pocketbase/migrations/1733000005_nfse_provider_emitfy_settings.js
//
// Provedor alternativo de NFS-e (Emitfy) — Parte 1/2 (backend).
// A coleção settings é chave/valor: aqui entram as chaves novas, criadas
// SOMENTE se ainda não existirem (nunca sobrescreve valor já salvo).
//   • provedor_nfse: focus | emitfy (padrão focus — Focus NFe segue ativa)
//   • emitfy_api_key, emitfy_api_secret, emitfy_company_id
//   • emitfy_ambiente: sandbox | producao (padrão sandbox)
//   • emitfy_codigo_servico_municipal: código municipal do serviço (cityServiceCode)
//   • emitfy_iss_aliquota: alíquota ISS em % (ex.: 2)
// Nenhuma chave da Focus NFe é alterada ou apagada.
//
// Regras do JSVM (goja): SEM optional chaining; registros via new Record.
migrate(
  (app) => {
    const settingsCol = app.findCollectionByNameOrId('settings')
    const defaults = {
      provedor_nfse: 'focus',
      emitfy_api_key: '',
      emitfy_api_secret: '',
      emitfy_company_id: '',
      emitfy_ambiente: 'sandbox',
      emitfy_codigo_servico_municipal: '',
      emitfy_iss_aliquota: '',
    }
    const keys = Object.keys(defaults)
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
        rec.set('value', defaults[key])
        app.save(rec)
      }
    }
  },
  (app) => {
    // Rollback não apaga registros: podem conter credenciais digitadas pelo
    // usuário. Mantém os dados (inofensivos sem o hook de Emitfy).
  },
)
