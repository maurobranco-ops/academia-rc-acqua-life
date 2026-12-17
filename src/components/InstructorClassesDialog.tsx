import { useMemo, useState } from 'react'
import { Loader2, Users, RefreshCw } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { academyService } from '@/services/academy'
import { getErrorMessage } from '@/lib/pocketbase/errors'
import { useToast } from '@/hooks/use-toast'
import type { ClassRecord, InstructorRecord } from '@/types/database'
import { classTypeLabel } from '@/types/database'

interface InstructorClassesDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  instructor: InstructorRecord | null
  /** Todas as turmas cadastradas (com expand de instructor_id). */
  classes: ClassRecord[]
  /** Recarrega a lista de turmas no pai (mantém a contagem do card em sinc). */
  onAfterChange: () => void
}

/**
 * Diálogo "Turmas do Instrutor": lista todas as turmas com um interruptor
 * por turma. Ao marcar, a turma passa a ter instructor_id = este instrutor
 * (a turma anterior perde o vínculo). Ao desmarcar, a turma fica sem
 * instrutor. Usa a mesma academyService.updateClass usada em /turmas.
 */
export function InstructorClassesDialog({
  open,
  onOpenChange,
  instructor,
  classes,
  onAfterChange,
}: InstructorClassesDialogProps) {
  const { toast } = useToast()
  const [busyClassId, setBusyClassId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  // Ordena por nome para leitura estável da lista.
  const sortedClasses = useMemo(
    () => classes.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [classes],
  )

  const instructorClasses = useMemo(() => {
    if (!instructor) return new Set<string>()
    return new Set(classes.filter((c) => c.instructor_id === instructor.id).map((c) => c.id))
  }, [classes, instructor])

  const toggleClass = async (cls: ClassRecord) => {
    if (!instructor || busyClassId) return
    const willAssign = !instructorClasses.has(cls.id)
    setBusyClassId(cls.id)
    try {
      await academyService.updateClass(cls.id, {
        instructor_id: willAssign ? instructor.id : '',
      })
      toast({
        title: willAssign ? 'Turma atribuída' : 'Vínculo removido',
        description: willAssign
          ? `${cls.name} agora é assumida por ${instructor.name}.`
          : `${cls.name} ficou sem instrutor responsável.`,
      })
      onAfterChange()
    } catch (err) {
      toast({
        title: 'Erro ao atualizar turma',
        description: getErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setBusyClassId(null)
    }
  }

  const refresh = async () => {
    setRefreshing(true)
    try {
      await onAfterChange()
    } finally {
      setRefreshing(false)
    }
  }

  if (!instructor) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px] bg-white rounded-xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-base font-bold text-[#0F1B3D]">
            Turmas de {instructor.name}
          </DialogTitle>
          <DialogDescription className="text-xs text-[#6C757D]">
            Marque as turmas que este instrutor assume — a mesma mudança aparece em /turmas. Uma
            turma só pode ter um instrutor: ao atribuí-la aqui, ela deixa o instrutor anterior.
          </DialogDescription>
        </DialogHeader>

        <div className="py-2 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-[#1E2A3A] flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              {instructorClasses.size === 1
                ? '1 turma atribuída'
                : `${instructorClasses.size} turmas atribuídas`}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => refresh()}
              aria-label="Recarregar lista de turmas"
              className="text-xs h-7 text-[#6C757D]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </Button>
          </div>

          {sortedClasses.length === 0 ? (
            <div className="p-6 text-center border border-dashed rounded-xl border-[#E0E4EA] text-xs text-[#6C757D]">
              Nenhuma turma cadastrada ainda. Crie turmas em Gestão de Turmas.
            </div>
          ) : (
            <div className="divide-y divide-[#E0E4EA] border border-[#E0E4EA] rounded-xl overflow-hidden">
              {sortedClasses.map((cls) => {
                const assigned = instructorClasses.has(cls.id)
                const currentHolder =
                  !assigned && cls.instructor_id && cls.expand?.instructor_id
                    ? cls.expand.instructor_id.name
                    : null
                const isBusy = busyClassId === cls.id
                return (
                  <div
                    key={cls.id}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 bg-white"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#0F1B3D] truncate">{cls.name}</p>
                      <p className="text-[10px] text-[#6C757D] truncate">
                        {classTypeLabel(cls.type)} • {cls.schedule_time}
                        {currentHolder ? ` • hoje com ${currentHolder}` : ''}
                        {!currentHolder && !assigned ? ' • sem instrutor' : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {isBusy && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#6C757D]" aria-hidden />
                      )}
                      {assigned ? (
                        <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px] font-bold">
                          Assumida
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="text-[10px] text-[#6C757D] border-[#E0E4EA]"
                        >
                          Outra
                        </Badge>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant={assigned ? 'destructive' : 'outline'}
                        disabled={busyClassId !== null}
                        onClick={() => toggleClass(cls)}
                        className="text-[11px] h-7 px-2.5 font-semibold"
                      >
                        {assigned ? 'Remover' : 'Atribuir'}
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
