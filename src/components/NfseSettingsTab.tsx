import { useEffect, useState } from 'react'
import {
  FileText,
  Save,
  Eye,
  EyeOff,
  PlugZap,
  CheckCircle2,
  XCircle,
  Loader2,
  Info,
} from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { academyService } from '@/services/academy'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { useToast } from '@/hooks/use-toast'

/** Só dígitos (usado ao salvar CNPJ/IM/código município sem máscara). */
function onlyDigitsNfse(raw: string): string {
  return String(raw || '').replace(/\D/g, '')
}

export type NfseProvider = 'focus' | 'emitfy'

/** Chaves de settings usadas pela aba NFS-e (coleção settings, key/value). */
export const NFSE_SETTINGS = {
  provedor: 'provedor_nfse',
  environment: 'nfse_ambiente',
  tokenHomologacao: 'nfse_focus_token_homologacao',
  tokenProducao: 'nfse_focus_token_producao',
  // Credenciais da Emitfy POR AMBIENTE (Sandbox/Produção) — lidas PELO MESMO
  // NOME pelo hook de emissão (pocketbase/hooks/nfse_emit.js), que escolhe o
  // conjunto pelo ambiente salvo (emitfy_ambiente). Não renomear.
  emitfySandboxApiKey: 'emitfy_sandbox_api_key',
  emitfySandboxApiSecret: 'emitfy_sandbox_api_secret',
  emitfySandboxCompanyId: 'emitfy_sandbox_company_id',
  emitfyProdApiKey: 'emitfy_prod_api_key',
  emitfyProdApiSecret: 'emitfy_prod_api_secret',
  emitfyProdCompanyId: 'emitfy_prod_company_id',
  emitfyAmbiente: 'emitfy_ambiente',
  emitfyCodigoServicoMunicipal: 'emitfy_codigo_servico_municipal',
  emitfyIssAliquota: 'emitfy_iss_aliquota',
  // Código NBS de 9 dígitos (reforma/Emissor Nacional) — lido PELO MESMO
  // NOME pelo hook de emissão (pocketbase/hooks/nfse_emit.js). Não renomear.
  emitfyNbs: 'emitfy_nbs',
  // Item da LC 116 (cTribNac, 6 dígitos, ex.: 060401 = natação) — lido PELO
  // MESMO NOME pelo hook de emissão (pocketbase/hooks/nfse_emit.js) como
  // federalServiceCode. Campo da Emitfy; o itemListaServico abaixo é da Focus.
  emitfyItemLc116: 'emitfy_item_lc116',
  razaoSocial: 'nfse_prestador_razao_social',
  cnae: 'nfse_prestador_cnae',
  regimeTributario: 'nfse_prestador_regime_tributario',
  // Dados que a Focus NFe pede no cadastro do emitente — lidos PELO MESMO
  // NOME pelo hook de emissão (pocketbase/hooks/nfse_emit.js). Não renomear.
  cnpj: 'nfse_prestador_cnpj',
  inscricaoMunicipal: 'nfse_prestador_inscricao_municipal',
  codigoMunicipio: 'nfse_prestador_codigo_municipio',
  itemListaServico: 'nfse_prestador_item_lista_servico',
} as const

/** Máscara pt-BR de CNPJ: 00.000.000/0000-00 (só dígitos, máx. 14). */
export function maskCnpjNfse(raw: string): string {
  const d = raw.replace(/\D/g, '').slice(0, 14)
  let out = d
  if (d.length > 2) out = d.slice(0, 2) + '.' + d.slice(2)
  if (d.length > 5) out = d.slice(0, 2) + '.' + d.slice(2, 5) + '.' + d.slice(5)
  if (d.length > 8)
    out = d.slice(0, 2) + '.' + d.slice(2, 5) + '.' + d.slice(5, 8) + '/' + d.slice(8)
  if (d.length > 12)
    out =
      d.slice(0, 2) +
      '.' +
      d.slice(2, 5) +
      '.' +
      d.slice(5, 8) +
      '/' +
      d.slice(8, 12) +
      '-' +
      d.slice(12)
  return out
}

/** Item da lista de serviços (LC 116): dígitos + pontos, ex.: 1.03. */
export function normalizeItemListaServico(raw: string): string {
  return raw.replace(/[^0-9.]/g, '').slice(0, 10)
}

/** Código IBGE do município: exatamente 7 dígitos (Bayeux-PB = 2501707). */
export function normalizeCodigoMunicipio(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 7)
}

export type NfseEnvironment = 'homologacao' | 'producao'
export type EmitfyEnvironment = 'sandbox' | 'producao'

interface FocusTestResult {
  success: boolean
  environment: string
  environment_label?: string
  token_source?: string
  endpoint?: string
  /** Pode chegar NaN/undefined de versões antigas do hook — sempre sanitizar. */
  http_status?: number
  message?: string
}

interface NfseSettingsTabProps {
  settings: Record<string, string>
  /** Atualiza o mapa de settings no pai (persiste só ao clicar em Salvar). */
  onUpdateSetting: (key: string, value: string) => void
  /** Recarrega os settings do banco no pai (após salvar). */
  onReload: () => Promise<void>
}

/**
 * Aba "Nota Fiscal (NFS-e)" de /configuracoes: seletor de provedor (Focus NFe |
 * Emitfy), ambiente (Homologação/Produção), token da Focus NFe (tipo senha, com
 * mostrar/ocultar), dados do prestador (razão social, CNAE, regime tributário),
 * credenciais da Emitfy (API key/secret, company id, ambiente) e "Testar
 * conexão" — que chama a Focus NFe SEMPRE pelo backend (rota
 * /backend/v1/nfse/test-connection), para não expor o token nem sofrer CORS.
 */
export function NfseSettingsTab({ settings, onUpdateSetting, onReload }: NfseSettingsTabProps) {
  const { toast } = useToast()

  const [environment, setEnvironment] = useState<NfseEnvironment>('homologacao')
  const [tokenDraft, setTokenDraft] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [showEmitfyKey, setShowEmitfyKey] = useState(false)
  const [showEmitfySecret, setShowEmitfySecret] = useState(false)
  // Rascunhos de API key/secret da Emitfy (só gravados se o usuário digitar;
  // limpos ao salvar — o valor salvo nunca é exibido de novo).
  const [emitfyKeyDraft, setEmitfyKeyDraft] = useState('')
  const [emitfySecretDraft, setEmitfySecretDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<FocusTestResult | null>(null)

  // Provedor ativo: derivado do settings (persiste ao clicar em Salvar).
  const provider: NfseProvider = settings[NFSE_SETTINGS.provedor] === 'emitfy' ? 'emitfy' : 'focus'

  const tokenKey =
    environment === 'producao' ? NFSE_SETTINGS.tokenProducao : NFSE_SETTINGS.tokenHomologacao
  const savedToken = settings[tokenKey] || ''

  const savedEmitfyEnv = (settings[NFSE_SETTINGS.emitfyAmbiente] as EmitfyEnvironment) || 'sandbox'
  // Chaves de settings do perfil de credenciais do ambiente selecionado.
  const credKeys =
    savedEmitfyEnv === 'producao'
      ? {
          apiKey: NFSE_SETTINGS.emitfyProdApiKey,
          apiSecret: NFSE_SETTINGS.emitfyProdApiSecret,
          companyId: NFSE_SETTINGS.emitfyProdCompanyId,
        }
      : {
          apiKey: NFSE_SETTINGS.emitfySandboxApiKey,
          apiSecret: NFSE_SETTINGS.emitfySandboxApiSecret,
          companyId: NFSE_SETTINGS.emitfySandboxCompanyId,
        }
  const savedEmitfyKey = settings[credKeys.apiKey] || ''
  const savedEmitfySecret = settings[credKeys.apiSecret] || ''
  const savedEmitfyCompanyId = settings[credKeys.companyId] || ''

  // Sincroniza o formulário quando os settings carregam/recarregam ou o
  // ambiente muda: campos de segredo voltam vazios (nunca devolve o salvo).
  useEffect(() => {
    setTokenDraft('')
    setShowToken(false)
    setTestResult(null)
  }, [environment, savedToken === ''])

  // Campos de segredo da Emitfy voltam vazios quando os settings recarregam
  // (o Company ID do perfil é exibido direto do settings — o valor salvo
  // reaparece ao alternar o ambiente, sem apagar o do outro perfil).
  useEffect(() => {
    setShowEmitfyKey(false)
    setShowEmitfySecret(false)
  }, [savedEmitfyEnv, savedEmitfyKey === '', savedEmitfySecret === ''])

  const handleEnvironmentChange = (value: string) => {
    setEnvironment(value === 'producao' ? 'producao' : 'homologacao')
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const updates: Array<[string, string]> = [
        [NFSE_SETTINGS.environment, environment],
        [NFSE_SETTINGS.razaoSocial, (settings[NFSE_SETTINGS.razaoSocial] || '').trim()],
        [NFSE_SETTINGS.cnae, (settings[NFSE_SETTINGS.cnae] || '').trim()],
        [
          NFSE_SETTINGS.regimeTributario,
          settings[NFSE_SETTINGS.regimeTributario] || 'simples_nacional',
        ],
        // Dados do emitente que a Focus NFe pede no cadastro (espelham o painel
        // da Focus): o hook de emissão lê exatamente estas chaves.
        [NFSE_SETTINGS.cnpj, onlyDigitsNfse(settings[NFSE_SETTINGS.cnpj] || '')],
        [
          NFSE_SETTINGS.inscricaoMunicipal,
          onlyDigitsNfse(settings[NFSE_SETTINGS.inscricaoMunicipal] || ''),
        ],
        [
          NFSE_SETTINGS.codigoMunicipio,
          onlyDigitsNfse(settings[NFSE_SETTINGS.codigoMunicipio] || ''),
        ],
        [NFSE_SETTINGS.itemListaServico, (settings[NFSE_SETTINGS.itemListaServico] || '').trim()],
      ]
      // Provedor ativo (focus | emitfy).
      updates.push([NFSE_SETTINGS.provedor, provider])
      // Token: grava só se o usuário colou algo novo; vazio no campo não apaga o salvo.
      if (tokenDraft.trim() !== '') {
        updates.push([tokenKey, tokenDraft.trim()])
      }
      // Credenciais da Emitfy POR AMBIENTE (gravadas mesmo com provedor=focus,
      // para hibernar — a troca de provedor não apaga nada): Company ID e
      // API key/secret vão para o perfil do ambiente selecionado. API
      // key/secret: grava só se o usuário colou algo novo; vazio no campo não
      // apaga o salvo (mesma regra do token da Focus).
      updates.push([NFSE_SETTINGS.emitfyAmbiente, savedEmitfyEnv])
      updates.push([credKeys.companyId, savedEmitfyCompanyId.trim()])
      updates.push([
        NFSE_SETTINGS.emitfyCodigoServicoMunicipal,
        (settings[NFSE_SETTINGS.emitfyCodigoServicoMunicipal] || '').trim(),
      ])
      // NBS: grava só dígitos (máx. 9) — o hook de emissão lê esta chave.
      updates.push([
        NFSE_SETTINGS.emitfyNbs,
        onlyDigitsNfse(settings[NFSE_SETTINGS.emitfyNbs] || '').slice(0, 9),
      ])
      // Item LC 116 (6 dígitos): só dígitos — o hook lê esta chave como
      // federalServiceCode. Vazio grava vazio (campo comum, não segredo).
      updates.push([
        NFSE_SETTINGS.emitfyItemLc116,
        onlyDigitsNfse(settings[NFSE_SETTINGS.emitfyItemLc116] || '').slice(0, 6),
      ])
      updates.push([
        NFSE_SETTINGS.emitfyIssAliquota,
        (settings[NFSE_SETTINGS.emitfyIssAliquota] || '').trim(),
      ])
      // API key/secret: grava só se o usuário colou algo novo; vazio no campo
      // não apaga o salvo (mesma regra do token da Focus).
      if (emitfyKeyDraft.trim() !== '') {
        updates.push([credKeys.apiKey, emitfyKeyDraft.trim()])
      }
      if (emitfySecretDraft.trim() !== '') {
        updates.push([credKeys.apiSecret, emitfySecretDraft.trim()])
      }
      for (const [key, value] of updates) {
        await academyService.updateSetting(key, value)
      }
      await onReload()
      setTokenDraft('')
      toast({ title: 'Configurações de NFS-e salvas com sucesso!' })
    } catch (err) {
      console.error(err)
      toast({
        title: 'Erro ao salvar configurações de NFS-e',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleTestConnection = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const res = await academyService.testNfseConnection({
        environment,
        // Sem token digitado, o backend usa o token salvo no ambiente escolhido.
        token: tokenDraft.trim() !== '' ? tokenDraft.trim() : undefined,
      })
      setTestResult(res)
      if (res.success) {
        toast({
          title: 'Conexão OK com a Focus NFe',
          description: res.message,
        })
      }
    } catch (err) {
      console.error(err)
      toast({
        title: 'Erro ao testar conexão',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setTesting(false)
    }
  }

  const hasSavedToken = savedToken !== ''
  const savedEnv = (settings[NFSE_SETTINGS.environment] as NfseEnvironment) || 'homologacao'

  // Defesa extra no cliente: mesmo que uma versão antiga/quebrada do hook devolva
  // label ausente ou http_status NaN, a tela NUNCA exibe "undefined" nem "NaN".
  const safeStatusLabel = (testResult?.environment_label || '').trim() || 'Homologação'
  const safeHttpStatus =
    typeof testResult?.http_status === 'number' &&
    !isNaN(testResult.http_status) &&
    testResult.http_status > 0
      ? Math.floor(testResult.http_status)
      : 0
  const safeMessage = (testResult?.message || '').trim() || 'A Focus NFe não retornou uma mensagem.'
  const safeEndpoint = (testResult?.endpoint || '').trim()

  return (
    <Card className="bg-white border-[#E0E4EA] rounded-xl shadow-xs">
      <CardHeader>
        <CardTitle className="text-base font-bold text-[#0F1B3D] flex items-center gap-2">
          <FileText className="w-4 h-4 text-[#D4AF37]" />
          Nota Fiscal de Serviço (NFS-e)
        </CardTitle>
        <CardDescription className="text-xs text-[#6C757D]">
          Escolha o provedor de emissão — Focus NFe (a prefeitura de Bayeux-PB usa WebISS, atendido
          pela Focus) ou Emitfy. A configuração do provedor não escolhido fica hibernando: nada é
          apagado ao trocar.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 text-xs">
        {/* Provedor */}
        <div className="space-y-1">
          <Label htmlFor="nfse-provedor" className="font-semibold text-[#1E2A3A]">
            Provedor de emissão
          </Label>
          <Select
            value={provider}
            onValueChange={(v) =>
              onUpdateSetting(NFSE_SETTINGS.provedor, v === 'emitfy' ? 'emitfy' : 'focus')
            }
          >
            <SelectTrigger id="nfse-provedor" className="focus-visible:ring-[#D4AF37]">
              <SelectValue placeholder="Selecione o provedor" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="focus">Focus NFe</SelectItem>
              <SelectItem value="emitfy">Emitfy</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-[11px] text-[#6C757D]">
            {provider === 'emitfy'
              ? 'Emitfy ativo — a emissão na quitação e a reemissão usam a API da Emitfy (sandbox ou produção).'
              : 'Focus NFe ativa — a emissão na quitação e a reemissão seguem como hoje.'}
          </p>
        </div>

        {/* Credenciais da Emitfy (visíveis quando provedor = emitfy) */}
        {provider === 'emitfy' && (
          <div className="rounded-lg border border-[#E0E4EA] bg-[#F5F7FA] p-3 space-y-4">
            <p className="font-semibold text-[#0F1B3D] flex items-center gap-1.5">
              <Info className="w-3.5 h-3.5 text-[#D4AF37]" />
              Credenciais da Emitfy
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Ambiente: escolhe QUAL perfil de credenciais é exibido abaixo
                  e qual conjunto o hook usa (emissão, reemissão e consulta). */}
              <div className="space-y-1">
                <Label htmlFor="emitfy-ambiente" className="font-semibold text-[#1E2A3A]">
                  Ambiente (Sandbox/Produção)
                </Label>
                <Select
                  value={savedEmitfyEnv}
                  onValueChange={(v) =>
                    onUpdateSetting(
                      NFSE_SETTINGS.emitfyAmbiente,
                      v === 'producao' ? 'producao' : 'sandbox',
                    )
                  }
                >
                  <SelectTrigger id="emitfy-ambiente" className="focus-visible:ring-[#D4AF37]">
                    <SelectValue placeholder="Selecione o ambiente" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sandbox">Sandbox (testes)</SelectItem>
                    <SelectItem value="producao">Produção</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-[#6C757D]">
                  API Key, API Secret e Company ID têm um conjunto POR AMBIENTE: alternar exibe os
                  campos do perfil escolhido e mantém os do outro salvos. A emissão usa sempre o
                  conjunto do ambiente ativo.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emitfy-api-key" className="font-semibold text-[#1E2A3A]">
                  API Key ({savedEmitfyEnv === 'producao' ? 'Produção' : 'Sandbox'})
                </Label>
                <div className="relative">
                  <Input
                    id="emitfy-api-key"
                    type={showEmitfyKey ? 'text' : 'password'}
                    autoComplete="off"
                    placeholder={
                      savedEmitfyKey !== ''
                        ? '•••••••••• (salva — digite para trocar)'
                        : 'Cole aqui a API Key da Emitfy'
                    }
                    value={emitfyKeyDraft}
                    onChange={(e) => setEmitfyKeyDraft(e.target.value)}
                    className="pr-10 font-mono focus-visible:ring-[#D4AF37]"
                  />
                  <button
                    type="button"
                    aria-label={showEmitfyKey ? 'Ocultar API Key' : 'Mostrar API Key'}
                    onClick={() => setShowEmitfyKey((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[#6C757D] hover:text-[#0F1B3D] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
                  >
                    {showEmitfyKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emitfy-api-secret" className="font-semibold text-[#1E2A3A]">
                  API Secret ({savedEmitfyEnv === 'producao' ? 'Produção' : 'Sandbox'})
                </Label>
                <div className="relative">
                  <Input
                    id="emitfy-api-secret"
                    type={showEmitfySecret ? 'text' : 'password'}
                    autoComplete="off"
                    placeholder={
                      savedEmitfySecret !== ''
                        ? '•••••••••• (salva — digite para trocar)'
                        : 'Cole aqui o API Secret da Emitfy'
                    }
                    value={emitfySecretDraft}
                    onChange={(e) => setEmitfySecretDraft(e.target.value)}
                    className="pr-10 font-mono focus-visible:ring-[#D4AF37]"
                  />
                  <button
                    type="button"
                    aria-label={showEmitfySecret ? 'Ocultar API Secret' : 'Mostrar API Secret'}
                    onClick={() => setShowEmitfySecret((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[#6C757D] hover:text-[#0F1B3D] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
                  >
                    {showEmitfySecret ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emitfy-company-id" className="font-semibold text-[#1E2A3A]">
                  Company ID ({savedEmitfyEnv === 'producao' ? 'Produção' : 'Sandbox'})
                </Label>
                <Input
                  id="emitfy-company-id"
                  value={savedEmitfyCompanyId}
                  onChange={(e) => onUpdateSetting(credKeys.companyId, e.target.value)}
                  autoComplete="off"
                  placeholder="ID da empresa no painel da Emitfy"
                  className="font-mono focus-visible:ring-[#D4AF37]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emitfy-codigo-servico" className="font-semibold text-[#1E2A3A]">
                  Código do Serviço Municipal
                </Label>
                <Input
                  id="emitfy-codigo-servico"
                  value={settings[NFSE_SETTINGS.emitfyCodigoServicoMunicipal] || ''}
                  onChange={(e) =>
                    onUpdateSetting(
                      NFSE_SETTINGS.emitfyCodigoServicoMunicipal,
                      onlyDigitsNfse(e.target.value),
                    )
                  }
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Código do serviço na prefeitura (cityServiceCode)"
                  className="focus-visible:ring-[#D4AF37]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="emitfy-nbs" className="font-semibold text-[#1E2A3A]">
                  Código NBS (9 dígitos)
                </Label>
                <Input
                  id="emitfy-nbs"
                  value={settings[NFSE_SETTINGS.emitfyNbs] || ''}
                  onChange={(e) =>
                    onUpdateSetting(
                      NFSE_SETTINGS.emitfyNbs,
                      onlyDigitsNfse(e.target.value).slice(0, 9),
                    )
                  }
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Ex.: 122051200 (educação desportiva)"
                  className="font-mono focus-visible:ring-[#D4AF37]"
                />
                <p className="text-[11px] text-[#6C757D]">
                  Exigido pela NFS-e nacional (reforma). Enviado no campo <code>nbs</code> do item
                  da nota. Natação/educação desportiva = 122051200 — confirme com a contadora.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emitfy-item-lc116" className="font-semibold text-[#1E2A3A]">
                  Item LC 116 (6 dígitos)
                </Label>
                <Input
                  id="emitfy-item-lc116"
                  value={settings[NFSE_SETTINGS.emitfyItemLc116] || ''}
                  onChange={(e) =>
                    onUpdateSetting(
                      NFSE_SETTINGS.emitfyItemLc116,
                      onlyDigitsNfse(e.target.value).slice(0, 6),
                    )
                  }
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Ex.: 060401 (natação)"
                  className="font-mono focus-visible:ring-[#D4AF37]"
                />
                <p className="text-[11px] text-[#6C757D]">
                  Item da Lei Complementar 116/2003 (cTribNac), enviado como{' '}
                  <code>federalServiceCode</code>. Natação = 060401. Vazio = a Emitfy usa o padrão
                  do cadastro da empresa.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="emitfy-iss" className="font-semibold text-[#1E2A3A]">
                  Alíquota ISS (%)
                </Label>
                <Input
                  id="emitfy-iss"
                  value={settings[NFSE_SETTINGS.emitfyIssAliquota] || ''}
                  onChange={(e) =>
                    onUpdateSetting(
                      NFSE_SETTINGS.emitfyIssAliquota,
                      e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.'),
                    )
                  }
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Ex.: 2"
                  className="focus-visible:ring-[#D4AF37]"
                />
                <p className="text-[11px] text-[#6C757D]">Alíquota do ISS em % (ex.: 2 para 2%).</p>
              </div>
            </div>
            <p className="text-[11px] text-[#6C757D]">
              {savedEmitfyKey !== '' || savedEmitfySecret !== '' || savedEmitfyCompanyId !== ''
                ? 'O ambiente ' +
                  (savedEmitfyEnv === 'producao' ? 'Produção' : 'Sandbox') +
                  ' já tem credenciais salvas. '
                : ''}
              Credenciais salvas no servidor, usadas apenas pelo backend — API Key e Secret nunca
              exibidas de novo nesta tela.
            </p>
          </div>
        )}

        {/* Campos da Focus NFe — exibidos APENAS quando provedor = focus.
            Os valores salvos de ambos os provedores continuam persistidos:
            alternar o seletor não apaga nada (handleSave grava os dois blocos). */}
        {provider === 'focus' && (
          <>
            {/* Ambiente (Focus NFe) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label htmlFor="nfse-ambiente" className="font-semibold text-[#1E2A3A]">
                  Ambiente
                </Label>
                <Select value={environment} onValueChange={handleEnvironmentChange}>
                  <SelectTrigger id="nfse-ambiente" className="focus-visible:ring-[#D4AF37]">
                    <SelectValue placeholder="Selecione o ambiente" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="homologacao">
                      Homologação (testes, sem valor fiscal)
                    </SelectItem>
                    <SelectItem value="producao">Produção (notas com validade fiscal)</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-[#6C757D]">
                  Padrão: Homologação. Cada ambiente tem o seu próprio token no painel da Focus NFe.
                </p>
              </div>
              <div className="space-y-1">
                <Label className="font-semibold text-[#1E2A3A]">Situação do token</Label>
                <div className="h-9 flex items-center">
                  {hasSavedToken ? (
                    <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      Token de {environment === 'producao' ? 'produção' : 'homologação'} salvo
                    </Badge>
                  ) : (
                    <Badge className="bg-amber-50 text-amber-700 border-amber-200 flex items-center gap-1.5">
                      <Info className="w-3.5 h-3.5 text-amber-600" />
                      Nenhum token salvo para{' '}
                      {environment === 'producao' ? 'produção' : 'homologação'}
                    </Badge>
                  )}
                </div>
              </div>
            </div>

            {/* Token Focus NFe */}
            <div className="space-y-1">
              <Label htmlFor="nfse-token" className="font-semibold text-[#1E2A3A]">
                Token da Focus NFe ({environment === 'producao' ? 'produção' : 'homologação'})
              </Label>
              <div className="relative">
                <Input
                  id="nfse-token"
                  type={showToken ? 'text' : 'password'}
                  autoComplete="off"
                  placeholder={
                    hasSavedToken
                      ? '•••••••••• (token salvo — digite para trocar)'
                      : 'Cole aqui o token da empresa'
                  }
                  value={tokenDraft}
                  onChange={(e) => setTokenDraft(e.target.value)}
                  className="pr-10 font-mono focus-visible:ring-[#D4AF37]"
                />
                <button
                  type="button"
                  aria-label={showToken ? 'Ocultar token' : 'Mostrar token'}
                  onClick={() => setShowToken((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[#6C757D] hover:text-[#0F1B3D] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#D4AF37]"
                >
                  {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="text-[11px] text-[#6C757D]">
                O token é gerado no painel da Focus NFe (cadastro da empresa). Ele fica salvo no
                servidor e é usado apenas pelo backend — nunca é exibido de novo nesta tela.
              </p>
            </div>

            {/* Dados do emitente/prestador */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="nfse-razao" className="font-semibold text-[#1E2A3A]">
                  Razão Social (prestador)
                </Label>
                <Input
                  id="nfse-razao"
                  value={settings[NFSE_SETTINGS.razaoSocial] || ''}
                  onChange={(e) => onUpdateSetting(NFSE_SETTINGS.razaoSocial, e.target.value)}
                  placeholder="Nome empresarial constante no CNPJ"
                  className="focus-visible:ring-[#D4AF37]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="nfse-cnae" className="font-semibold text-[#1E2A3A]">
                  CNAE
                </Label>
                <Input
                  id="nfse-cnae"
                  value={settings[NFSE_SETTINGS.cnae] || ''}
                  onChange={(e) => onUpdateSetting(NFSE_SETTINGS.cnae, e.target.value)}
                  inputMode="numeric"
                  placeholder="Ex: 9313100"
                  className="focus-visible:ring-[#D4AF37]"
                />
                <p className="text-[11px] text-[#6C757D]">
                  Apenas números (7 dígitos). Ex.: 9313-1/00 — atividades de fitness.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="nfse-cnpj" className="font-semibold text-[#1E2A3A]">
                  CNPJ do Prestador
                </Label>
                <Input
                  id="nfse-cnpj"
                  value={maskCnpjNfse(settings[NFSE_SETTINGS.cnpj] || '')}
                  onChange={(e) => onUpdateSetting(NFSE_SETTINGS.cnpj, e.target.value)}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="00.000.000/0000-00"
                  className="focus-visible:ring-[#D4AF37]"
                />
                <p className="text-[11px] text-[#6C757D]">
                  CNPJ da academia (emitente) — igual ao cadastrado no painel da Focus NFe.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="nfse-im" className="font-semibold text-[#1E2A3A]">
                  Inscrição Municipal
                </Label>
                <Input
                  id="nfse-im"
                  value={settings[NFSE_SETTINGS.inscricaoMunicipal] || ''}
                  onChange={(e) =>
                    onUpdateSetting(NFSE_SETTINGS.inscricaoMunicipal, e.target.value)
                  }
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="Inscrição Municipal do emitente"
                  className="focus-visible:ring-[#D4AF37]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="nfse-cod-municipio" className="font-semibold text-[#1E2A3A]">
                  Código do Município (IBGE)
                </Label>
                <Input
                  id="nfse-cod-municipio"
                  value={settings[NFSE_SETTINGS.codigoMunicipio] || ''}
                  onChange={(e) =>
                    onUpdateSetting(
                      NFSE_SETTINGS.codigoMunicipio,
                      normalizeCodigoMunicipio(e.target.value),
                    )
                  }
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="2501707 (Bayeux-PB)"
                  className="focus-visible:ring-[#D4AF37]"
                />
                <p className="text-[11px] text-[#6C757D]">
                  Código IBGE de 7 dígitos do município do prestador. Bayeux-PB = 2501707.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="nfse-item-lista" className="font-semibold text-[#1E2A3A]">
                  Item da Lista de Serviços (LC 116)
                </Label>
                <Input
                  id="nfse-item-lista"
                  value={settings[NFSE_SETTINGS.itemListaServico] || ''}
                  onChange={(e) =>
                    onUpdateSetting(
                      NFSE_SETTINGS.itemListaServico,
                      normalizeItemListaServico(e.target.value),
                    )
                  }
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="Ex.: 1.03 (natação/academias)"
                  className="focus-visible:ring-[#D4AF37]"
                />
                <p className="text-[11px] text-[#6C757D]">
                  Item da Lei Complementar 116/2003. Academias/natação costumam usar 1.03.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="nfse-regime" className="font-semibold text-[#1E2A3A]">
                  Regime Tributário
                </Label>
                <Select
                  value={settings[NFSE_SETTINGS.regimeTributario] || 'simples_nacional'}
                  onValueChange={(v) => onUpdateSetting(NFSE_SETTINGS.regimeTributario, v)}
                >
                  <SelectTrigger id="nfse-regime" className="focus-visible:ring-[#D4AF37]">
                    <SelectValue placeholder="Selecione o regime" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="simples_nacional">Simples Nacional</SelectItem>
                    <SelectItem value="lucro_presumido">Lucro Presumido</SelectItem>
                    <SelectItem value="lucro_real">Lucro Real</SelectItem>
                    <SelectItem value="microempresa">Microempresa (ME/EPP do Simples)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </>
        )}

        {/* Ações */}
        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            onClick={handleSave}
            disabled={saving}
            className="bg-[#D4AF37] hover:bg-[#B8953A] text-[#0F1B3D] font-bold text-xs h-9 flex items-center gap-2"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Salvar Configurações'}
          </Button>
          {provider === 'focus' && (
            <Button
              variant="outline"
              onClick={handleTestConnection}
              disabled={testing}
              className="text-xs h-9 flex items-center gap-2"
            >
              {testing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <PlugZap className="w-4 h-4" />
              )}
              {testing ? 'Testando...' : 'Testar conexão'}
            </Button>
          )}
        </div>

        {/* Resultado do teste (só Focus NFe) */}
        {provider === 'focus' && testResult && (
          <div
            role="status"
            className={
              'rounded-lg border p-3 leading-relaxed ' +
              (testResult.success
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800')
            }
          >
            <p className="font-bold flex items-center gap-1.5">
              {testResult.success ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : (
                <XCircle className="w-4 h-4" />
              )}
              {testResult.success
                ? `Conexão OK — ambiente de ${safeStatusLabel}`
                : `Falha na conexão — ambiente de ${safeStatusLabel}`}
            </p>
            <p className="text-[11px] mt-1">{safeMessage}</p>
            <p className="text-[10px] mt-1 opacity-70">
              {safeEndpoint !== '' ? `Endpoint consultado pelo servidor: ${safeEndpoint}` : null}
              {safeHttpStatus > 0 ? ` (HTTP ${safeHttpStatus})` : ''}
            </p>
          </div>
        )}

        {provider === 'focus' && savedEnv !== environment && hasSavedToken && (
          <p className="text-[11px] text-[#6C757D] flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5" />
            O ambiente salvo atualmente é{' '}
            <strong>{savedEnv === 'producao' ? 'Produção' : 'Homologação'}</strong>; ao salvar,
            passa a ser o selecionado acima.
          </p>
        )}
      </CardContent>
    </Card>
  )
}
