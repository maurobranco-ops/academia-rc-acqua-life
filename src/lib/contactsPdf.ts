// Relatório PDF de contatos dos alunos ATIVOS (gerado no navegador com jspdf + autotable).
// Lista de conferência: inclui TODOS os ativos, mesmo sem endereço completo ou e-mail,
// com uma coluna "Pendências" destacando o que falta (CEP, logradouro, número, bairro,
// cidade/UF, e-mail) para que a academia localize e corrija o cadastro.
import jsPDF from 'jspdf'
import autoTable from 'jspdf-autotable'
import type { StudentRecord } from '@/types/database'
import { formatPhoneDisplay } from '@/lib/formatters'

const ACADEMY_NAME = 'Academia RC Acqua Life'
const REPORT_TITLE = 'Relatório de Contatos — Alunos Ativos'

/** Entrada da lista de conferência: aluno ativo + pendências de cadastro. */
export interface ContactReportEntry {
  student: StudentRecord
  email: string
  phone: string
  address: string
  /** Campos faltantes, ex.: ['CEP', 'E-mail'] — vazio = cadastro completo. */
  pending: string[]
}

const hasText = (v: string | undefined | null): boolean => !!(v && v.trim())

/** Endereço completo exige os 5 campos estruturados preenchidos (complemento é opcional). */
export function hasCompleteAddress(s: StudentRecord): boolean {
  return (
    hasText(s.cep) &&
    hasText(s.street) &&
    hasText(s.street_number) &&
    hasText(s.city) &&
    hasText(s.uf)
  )
}

/** Endereço em uma linha: logradouro, número, complemento, bairro, cidade/UF, CEP. */
export function formatFullAddress(s: StudentRecord): string {
  const parts: string[] = []
  const street = [s.street?.trim(), s.street_number?.trim()].filter(Boolean).join(', ')
  if (street) parts.push(street)
  if (hasText(s.complement)) parts.push(s.complement!.trim())
  if (hasText(s.neighborhood)) parts.push(s.neighborhood!.trim())
  const cityUf = [s.city?.trim(), s.uf?.trim()].filter(Boolean).join('/')
  if (cityUf) parts.push(cityUf)
  if (hasText(s.cep)) parts.push(`CEP ${s.cep!.trim()}`)
  return parts.join(' — ')
}

/** Pendências de cadastro do aluno (endereço estruturado + e-mail). */
export function getContactPendencias(s: StudentRecord): string[] {
  const pending: string[] = []
  if (!hasText(s.cep)) pending.push('CEP')
  if (!hasText(s.street)) pending.push('Logradouro')
  if (!hasText(s.street_number)) pending.push('Número')
  if (!hasText(s.neighborhood)) pending.push('Bairro')
  if (!hasText(s.city) || !hasText(s.uf)) pending.push('Cidade/UF')
  if (!hasText(s.email) && !hasText(s.guardian_email)) pending.push('E-mail')
  return pending
}

/**
 * Lista de conferência: TODOS os alunos ativos, ordenados por nome
 * (comparação natural, acentos ignorados), cada um com suas pendências.
 */
export function buildContactReportEntries(students: StudentRecord[]): ContactReportEntry[] {
  const entries: ContactReportEntry[] = []
  for (const s of students) {
    if (s.status !== 'ativo') continue
    const email = (s.email && s.email.trim()) || (s.guardian_email && s.guardian_email.trim()) || ''
    const phone = s.phone && s.phone.trim() ? s.phone.trim() : (s.guardian_phone || '').trim()
    entries.push({
      student: s,
      email,
      phone: phone ? formatPhoneDisplay(phone) : '',
      address: formatFullAddress(s),
      pending: getContactPendencias(s),
    })
  }
  return entries.sort((a, b) =>
    a.student.name.localeCompare(b.student.name, 'pt-BR', { sensitivity: 'base' }),
  )
}

/** Gera e baixa o PDF "Relatório de Contatos — Alunos Ativos" (lista de conferência). */
export function generateContactsPdf(entries: ContactReportEntry[]): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const comPendencias = entries.filter((e) => e.pending.length > 0).length

  // Cabeçalho: navy + dourado, nome da academia, título e data de geração.
  doc.setFillColor(15, 27, 61) // #0F1B3D
  doc.rect(0, 0, pageWidth, 22, 'F')
  doc.setTextColor(212, 175, 55) // #D4AF37
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.text(ACADEMY_NAME, 14, 9)
  doc.setTextColor(255, 255, 255)
  doc.setFontSize(14)
  doc.text(REPORT_TITLE, 14, 17)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(220, 224, 232)
  const now = new Date()
  const generatedAt =
    now.toLocaleDateString('pt-BR') +
    ' ' +
    now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  doc.text(`Gerado em ${generatedAt}`, pageWidth - 14, 9, { align: 'right' })
  doc.text(
    `${entries.length} aluno(s)${comPendencias > 0 ? `, ${comPendencias} com pendências` : ''}`,
    pageWidth - 14,
    15,
    { align: 'right' },
  )

  autoTable(doc, {
    startY: 28,
    head: [['Aluno', 'Responsável', 'Telefone/WhatsApp', 'E-mail', 'Endereço', 'Pendências']],
    body: entries.map((e) => [
      e.student.name,
      (e.student.guardian_name || '').trim() || '—',
      e.phone || '—',
      e.email || '—',
      e.address || '—',
      e.pending.length > 0 ? e.pending.join(', ') : 'OK',
    ]),
    styles: { font: 'helvetica', fontSize: 8, cellPadding: 2, textColor: [30, 42, 58] },
    headStyles: {
      fillColor: [15, 27, 61],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8,
    },
    alternateRowStyles: { fillColor: [245, 247, 250] },
    columnStyles: {
      0: { cellWidth: 42, fontStyle: 'bold' },
      1: { cellWidth: 32 },
      2: { cellWidth: 27 },
      3: { cellWidth: 42 },
      4: { cellWidth: 'auto' },
      5: { cellWidth: 34 },
    },
    margin: { left: 14, right: 14, top: 28 },
    // Pendências em vermelho negrito; "OK" em verde; "—" em cinza.
    didParseCell: (data) => {
      if (data.section !== 'body') return
      const raw = String(data.cell.raw ?? '')
      if (data.column.index === 5) {
        if (raw === 'OK') {
          data.cell.styles.textColor = [40, 167, 69]
          data.cell.styles.fontStyle = 'bold'
        } else {
          data.cell.styles.textColor = [200, 30, 30]
          data.cell.styles.fontStyle = 'bold'
        }
      } else if (raw === '—') {
        data.cell.styles.textColor = [150, 158, 170]
        data.cell.styles.fontStyle = 'italic'
      }
    },
    didDrawPage: () => {
      // Repete o cabeçalho e numera as páginas nas quebras.
      doc.setFillColor(15, 27, 61)
      doc.rect(0, 0, pageWidth, 22, 'F')
      doc.setTextColor(212, 175, 55)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(11)
      doc.text(ACADEMY_NAME, 14, 9)
      doc.setTextColor(255, 255, 255)
      doc.setFontSize(14)
      doc.text(REPORT_TITLE, 14, 17)
      doc.setTextColor(220, 224, 232)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(9)
      doc.text(`Gerado em ${generatedAt}`, pageWidth - 14, 9, { align: 'right' })
      doc.text(
        `${entries.length} aluno(s)${comPendencias > 0 ? `, ${comPendencias} com pendências` : ''}`,
        pageWidth - 14,
        15,
        { align: 'right' },
      )
      const pageCount = doc.getNumberOfPages()
      doc.text(
        `Página ${doc.getCurrentPageInfo().pageNumber} de ${pageCount}`,
        pageWidth - 14,
        21,
        { align: 'right' },
      )
    },
  })

  doc.save(`relatorio_contatos_alunos_${now.toISOString().substring(0, 10)}.pdf`)
}
