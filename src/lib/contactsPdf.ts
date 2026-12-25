// Relatório PDF de contatos dos alunos ativos (gerado no navegador com jspdf + autotable).
// Filtro: alunos ATIVOS com endereço completo (cep, street, street_number, city, uf)
// e e-mail (o do aluno, ou o do responsável quando o primeiro estiver vazio).
import jsPDF from 'jspdf'
import autoTable from 'jspdf-autotable'
import type { StudentRecord } from '@/types/database'
import { formatPhoneDisplay } from '@/lib/formatters'

const ACADEMY_NAME = 'Academia RC Acqua Life'
const REPORT_TITLE = 'Relatório de Contatos — Alunos Ativos'

/** Contato do relatório: e-mail do aluno ou, na falta, o do responsável. */
export interface ContactReportEntry {
  student: StudentRecord
  email: string
  phone: string
  address: string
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

/**
 * Alunos que entram no relatório: ativos, com endereço completo e e-mail,
 * ordenados por nome (comparação natural, acentos ignorados).
 */
export function buildContactReportEntries(students: StudentRecord[]): ContactReportEntry[] {
  const entries: ContactReportEntry[] = []
  for (const s of students) {
    if (s.status !== 'ativo') continue
    if (!hasCompleteAddress(s)) continue
    const email = (s.email && s.email.trim()) || (s.guardian_email && s.guardian_email.trim()) || ''
    if (!email) continue
    const phone = s.phone && s.phone.trim() ? s.phone.trim() : (s.guardian_phone || '').trim()
    entries.push({
      student: s,
      email,
      phone: phone ? formatPhoneDisplay(phone) : '',
      address: formatFullAddress(s),
    })
  }
  return entries.sort((a, b) =>
    a.student.name.localeCompare(b.student.name, 'pt-BR', { sensitivity: 'base' }),
  )
}

/** Gera e baixa o PDF "Relatório de Contatos — Alunos Ativos". */
export function generateContactsPdf(entries: ContactReportEntry[]): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()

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
  doc.text(`${entries.length} aluno(s)`, pageWidth - 14, 15, { align: 'right' })

  autoTable(doc, {
    startY: 28,
    head: [['Aluno', 'Responsável', 'Telefone/WhatsApp', 'E-mail', 'Endereço']],
    body: entries.map((e) => [
      e.student.name,
      (e.student.guardian_name || '').trim() || '—',
      e.phone || '—',
      e.email,
      e.address,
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
      0: { cellWidth: 45, fontStyle: 'bold' },
      1: { cellWidth: 40 },
      2: { cellWidth: 30 },
      3: { cellWidth: 50 },
      4: { cellWidth: 'auto' },
    },
    margin: { left: 14, right: 14, top: 28 },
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
      const pageCount = doc.getNumberOfPages()
      doc.text(
        `Página ${doc.getCurrentPageInfo().pageNumber} de ${pageCount}`,
        pageWidth - 14,
        15,
        { align: 'right' },
      )
    },
  })

  doc.save(`relatorio_contatos_alunos_${now.toISOString().substring(0, 10)}.pdf`)
}
