import { PixelPortrait } from "@/components/office/pixel-portrait"
import { StatusBadge } from "@/components/employees/status-badge"
import type { Employee } from "@/config/employees"
import { OFFICE_EMPLOYEE_IDS, type OfficeEmployeeId } from "@/config/office"
import { cn } from "@/lib/utils"

const isOfficeEmployee = (id: string): id is OfficeEmployeeId =>
  (OFFICE_EMPLOYEE_IDS as string[]).includes(id)

/** The employee's pixel portrait on their identity color. */
export function EmployeeAvatar({
  employee,
  className,
}: {
  employee: Pick<Employee, "colorToken" | "name"> & { id?: string }
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      style={
        { "--employee": `var(${employee.colorToken})` } as React.CSSProperties
      }
      className={cn(
        "grid size-10 shrink-0 place-items-center rounded-xl bg-(--employee)/14 text-(--employee) ring-1 ring-(--employee)/30 ring-inset",
        className,
      )}
    >
      {employee.id && isOfficeEmployee(employee.id) ? (
        <PixelPortrait id={employee.id} className="size-[78%]" />
      ) : null}
    </span>
  )
}

export function EmployeeCard({
  employee,
  className,
  ...props
}: { employee: Employee } & React.ComponentProps<"article">) {
  return (
    <article
      className={cn(
        "flex flex-col gap-3 rounded-xl bg-card p-4 text-card-foreground shadow-flat ring-1 ring-border",
        className,
      )}
      {...props}
    >
      <div className="flex items-center gap-3">
        <EmployeeAvatar employee={employee} />
        <div className="min-w-0">
          <h3 className="truncate font-semibold">{employee.name}</h3>
          <p className="text-sm text-muted-foreground">{employee.role}</p>
        </div>
      </div>
      <StatusBadge status={employee.sampleStatus} className="self-start" />
      <p className="text-sm text-muted-foreground">{employee.sampleTask}</p>
    </article>
  )
}
