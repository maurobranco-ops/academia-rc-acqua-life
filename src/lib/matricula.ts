// PAR-Q (Physical Activity Readiness Questionnaire) — 7 perguntas clássicas —
// e anamnese aquática da ficha de matrícula (Bayeux - PB, Lei Estadual nº 9.863/2012-PB).
// Compartilhado entre: formulário público /matricula, cadastro/edição do aluno,
// ficha do aluno e ficha imprimível.

import { formatDateBR as formatDateBRFromIso } from '@/lib/dates'

export interface ParqQuestion {
  key: 'parq_1' | 'parq_2' | 'parq_3' | 'parq_4' | 'parq_5' | 'parq_6' | 'parq_7'
  text: string
}

export const PARQ_QUESTIONS: ParqQuestion[] = [
  {
    key: 'parq_1',
    text: 'Seu médico já disse que você tem problema de coração e recomendou atividade física apenas sob supervisão médica?',
  },
  { key: 'parq_2', text: 'Você sente dor no peito quando pratica atividade física?' },
  {
    key: 'parq_3',
    text: 'Você sentiu dor no peito no último mês sem praticar atividade física?',
  },
  {
    key: 'parq_4',
    text: 'Você já perdeu o equilíbrio por causa de tontura ou perdeu a consciência em algum momento?',
  },
  {
    key: 'parq_5',
    text: 'Você tem problema ósseo ou articular (coluna, joelho ou quadril) que poderia piorar com a atividade física?',
  },
  {
    key: 'parq_6',
    text: 'Você toma atualmente algum medicamento para pressão arterial ou para o coração?',
  },
  {
    key: 'parq_7',
    text: 'Existe alguma outra razão pela qual você NÃO deve praticar atividade física?',
  },
]

export type ParqKey = ParqQuestion['key']
export type ParqValues = Partial<Record<ParqKey, string>>

/** As 7 chaves do PAR-Q (para iteração de validação de obrigatoriedade). */
export const PARQ_ALL_KEYS = PARQ_QUESTIONS.map((q) => q.key) as ParqKey[]
export type AnamneseValues = Partial<Record<AnamneseKey, string>>

/** Perguntas 5-7 do PAR-Q (problema ósseo/articular, medicamentos, outra razão) aceitam resposta escrita quando a resposta é "SIM". */
export const PARQ_DETAIL_KEYS = ['parq_5_detail', 'parq_6_detail', 'parq_7_detail'] as const
export type ParqDetailKey = (typeof PARQ_DETAIL_KEYS)[number]

/** Campo de detalhe → pergunta do PAR-Q a que se refere. */
export const PARQ_DETAIL_QUESTION: Record<ParqDetailKey, ParqKey> = {
  parq_5_detail: 'parq_5',
  parq_6_detail: 'parq_6',
  parq_7_detail: 'parq_7',
}

/** Detalhes do PAR-Q vazios (estado inicial dos formulários). */
export const EMPTY_PARQ_DETAILS: Record<ParqDetailKey, string> = {
  parq_5_detail: '',
  parq_6_detail: '',
  parq_7_detail: '',
}

/** Extrai os detalhes escritos do PAR-Q (campos parq_5/6/7_detail) de um registro. */
export function getParqDetails(
  st: Partial<Record<ParqDetailKey, string>>,
): Record<ParqDetailKey, string> {
  return {
    parq_5_detail: st.parq_5_detail || '',
    parq_6_detail: st.parq_6_detail || '',
    parq_7_detail: st.parq_7_detail || '',
  }
}

export const PARQ_YES = 'sim'
export const PARQ_NO = 'nao'

/** PAR-Q todo vazio (estado inicial dos formulários). */
export const EMPTY_PARQ: ParqValues = {
  parq_1: '',
  parq_2: '',
  parq_3: '',
  parq_4: '',
  parq_5: '',
  parq_6: '',
  parq_7: '',
}

/** Anamnese aquática vazia (estado inicial dos formulários). */
export const EMPTY_ANAMNESE: AnamneseValues = {
  anamnese_medo_agua: '',
  anamnese_convulsoes: '',
  anamnese_alergia_cloro: '',
  anamnese_medicamentos: '',
  anamnese_objetivo: '',
}

/** Aliases usados pelo formulário público /matricula. */
export const PARQ_EMPTY = EMPTY_PARQ
export const ANAMNESE_EMPTY = EMPTY_ANAMNESE

/** Mapa de detalhes do PAR-Q por chave (parq_5_detail etc.). */
export type ParqDetailsMap = Record<ParqDetailKey, string>

/** Extrai o PAR-Q preenchido de um registro de aluno (campos parq_1..parq_7). */
export function getParq(st: Partial<Record<ParqKey, string>>): ParqValues {
  return {
    parq_1: st.parq_1 || '',
    parq_2: st.parq_2 || '',
    parq_3: st.parq_3 || '',
    parq_4: st.parq_4 || '',
    parq_5: st.parq_5 || '',
    parq_6: st.parq_6 || '',
    parq_7: st.parq_7 || '',
  }
}

/** Extrai a anamnese preenchida de um registro de aluno (campos anamnese_*). */
export function getAnamnese(st: Partial<Record<AnamneseKey, string>>): AnamneseValues {
  return {
    anamnese_medo_agua: st.anamnese_medo_agua || '',
    anamnese_convulsoes: st.anamnese_convulsoes || '',
    anamnese_alergia_cloro: st.anamnese_alergia_cloro || '',
    anamnese_medicamentos: st.anamnese_medicamentos || '',
    anamnese_objetivo: st.anamnese_objetivo || '',
  }
}

export interface AnamneseQuestion {
  key: 'anamnese_medo_agua' | 'anamnese_convulsoes' | 'anamnese_alergia_cloro'
  text: string
}

export const ANAMNESE_QUESTIONS: AnamneseQuestion[] = [
  { key: 'anamnese_medo_agua', text: 'Sente medo de água (aquafobia)?' },
  { key: 'anamnese_convulsoes', text: 'Já teve convulsões ou crises epilépticas?' },
  { key: 'anamnese_alergia_cloro', text: 'Tem alergia ao cloro ou a produtos da piscina?' },
]

export type AnamneseKey = AnamneseQuestion['key'] | 'anamnese_medicamentos' | 'anamnese_objetivo'

/** Textos fixos da ficha imprimível (termo, normas, LGPD, rodapé legal). */
export const FICHA_LEGAL = {
  city: 'Bayeux - PB',
  law: 'Lei Estadual nº 9.863/2012-PB',
  lawText:
    'Conforme a Lei Estadual nº 9.863/2012-PB, são obrigatórios o Atestado Cardiológico e o Exame Médico Dermatológico, com validade de 6 (seis) meses a partir da data de emissão, como condição para a prática de natação e/ou hidroginástica.',
  cardioLawText:
    'O atestado cardiológico é exigido como condição para a prática das atividades de natação e/ou hidroginástica, nos termos da Lei Estadual nº 9.863/2012-PB.',
  footer:
    'Conforme a Lei Estadual nº 9.863/2012-PB: atestado cardiológico e exame médico dermatológico obrigatórios, com validade de 6 (seis) meses.',
  riskTerm:
    'Declaro estar ciente de que a prática de natação/hidroginástica envolve riscos inerentes à atividade física em meio aquático, e me comprometo a informar à academia qualquer alteração de saúde que venha a ocorrer durante o período de matrícula.',
  scienceTerm:
    'Estou ciente das propostas da professora Carmem Rachel Bezerra Campos, e informo ter ciência dos meus direitos e responsabilidades quanto a usuário dos serviços prestados por ela e assumo a veracidade das informações prestadas no questionário "PAR Q"',
  rules:
    'Autorizo a participação do aluno(a) nas atividades da academia e me comprometo a cumprir as normas internas: uso de touca e traje de banho adequados, ducha obrigatória antes de entrar na piscina, pontualidade nos horários das aulas, e comunicação prévia em caso de falta ou de restrição médica.',
  lgpd: 'Autorização de uso de imagem (LGPD — Lei nº 13.709/2018): concorda com o uso da imagem do(a) aluno(a) em fotos e vídeos institucionais da academia (redes sociais e divulgação)?',
}

// ============================================================
// Preferências da matrícula (migration 0023) — atividades, turmas
// pretendidas e dia de vencimento da mensalidade.
// ============================================================

/** Atividades da academia (múltipla escolha no /matricula). */
export const ACTIVITY_OPTIONS = [
  { value: 'natacao', label: 'Natação' },
  { value: 'hidroginastica', label: 'Hidroginástica' },
  { value: 'funcional', label: 'Funcional' },
] as const

export type ActivityOptionValue = (typeof ACTIVITY_OPTIONS)[number]['value']

/** Rótulo legível de uma atividade armazenada (valor cru da inscrição). */
export function activityLabel(v: string): string {
  const found = ACTIVITY_OPTIONS.find((o) => o.value === v)
  if (found) return found.label
  const byText = ACTIVITY_OPTIONS.find((o) => o.label.toLowerCase() === v.trim().toLowerCase())
  return byText ? byText.label : v
}

/** Opções fixas de dia de vencimento da mensalidade (radio, escolha única). */
export const DUE_DAY_OPTIONS = [5, 10, 15, 20, 25] as const

/** Monta o texto de referência das preferências gravado no cadastro do aluno. */
export function buildEnrollmentNotes(
  activities: string[],
  classLabels: string[],
  dueDay: string | number | null | undefined,
): string {
  const parts: string[] = []
  if (activities.length > 0) parts.push(`Atividades pretendidas: ${activities.join(', ')}`)
  if (classLabels.length > 0) parts.push(`Turmas pretendidas: ${classLabels.join('; ')}`)
  if (dueDay) parts.push(`Vencimento escolhido: dia ${dueDay}`)
  return parts.join('\n')
}

/** Formata data "pura" (yyyy-mm-dd ou meia-noite UTC) como dd/mm/aaaa, sem perder dia no fuso UTC−3. */
export function formatDateBR(iso?: string | null): string {
  return formatDateBRFromIso(iso)
}
