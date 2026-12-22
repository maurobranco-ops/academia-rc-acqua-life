import { useState } from 'react'
import { ClipboardEdit, Copy, ExternalLink, Link2, MessageCircle } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useToast } from '@/hooks/use-toast'

// Link público real de PRODUÇÃO (frontend publicado), enviado a novos alunos —
// NUNCA window.location.origin (em preview apontaria para o ambiente de teste).
export const PUBLIC_ENROLL_URL = 'https://acqualife.goskip.app/matricula'

const WHATSAPP_MESSAGE =
  'Olá! Aqui é da academia RC Acqua Life 🏊 Segue o link para você fazer sua matrícula online: ' +
  PUBLIC_ENROLL_URL

interface PublicEnrollLinkDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Diálogo "Novo Aluno": compartilha o link público de matrícula (/matricula). */
export default function PublicEnrollLinkDialog({
  open,
  onOpenChange,
}: PublicEnrollLinkDialogProps) {
  const { toast } = useToast()
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(PUBLIC_ENROLL_URL)
      } else {
        // Fallback p/ contextos sem Clipboard API (http, WebView antigo)
        const ta = document.createElement('textarea')
        ta.value = PUBLIC_ENROLL_URL
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
      toast({
        title: 'Link copiado!',
        description: 'Envie para o novo aluno — ele completa a matrícula sozinho.',
      })
    } catch {
      toast({
        title: 'Não foi possível copiar',
        description: 'Selecione o link abaixo e copie manualmente.',
        variant: 'destructive',
      })
    }
  }

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(WHATSAPP_MESSAGE)}`

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px] bg-white rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-bold text-[#0F1B3D]">
            <Link2 className="w-5 h-5 text-[#D4AF37]" />
            Novo Aluno
          </DialogTitle>
          <DialogDescription className="text-xs text-[#6C757D]">
            Envie o link público de matrícula: o aluno preenche tudo sozinho (dados, PAR-Q, exames,
            documentos e foto) e o pedido aparece automaticamente em{' '}
            <span className="font-semibold">Matrículas</span> para sua aprovação.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div className="rounded-xl border border-[#E0E4EA] bg-slate-50 px-3 py-2.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Link de matrícula
            </p>
            <p className="mt-0.5 break-all text-xs font-semibold text-[#0F1B3D]">
              {PUBLIC_ENROLL_URL}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2">
            <Button
              type="button"
              onClick={handleCopy}
              className="w-full h-10 bg-[#D4AF37] hover:bg-[#B8953A] text-[#0F1B3D] font-bold rounded-xl text-xs"
            >
              <Copy className="w-4 h-4" />
              {copied ? 'Link copiado!' : 'Copiar link'}
            </Button>
            <a
              href={PUBLIC_ENROLL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#0F1B3D] bg-white font-bold text-xs text-[#0F1B3D] shadow-sm transition hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0F1B3D] focus-visible:ring-offset-2"
            >
              <ClipboardEdit className="w-4 h-4" />
              Preencher formulário
              <ExternalLink className="w-3 h-3 opacity-70" />
            </a>
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] font-bold text-xs text-white shadow-md transition hover:bg-[#1DA851] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25D366] focus-visible:ring-offset-2"
            >
              <MessageCircle className="w-4 h-4" />
              Abrir WhatsApp
              <ExternalLink className="w-3 h-3 opacity-70" />
            </a>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            className="w-full h-9 text-xs font-semibold text-[#6C757D]"
          >
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
