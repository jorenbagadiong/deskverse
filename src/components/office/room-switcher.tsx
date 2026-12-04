"use client"

import {
  Armchair,
  Building2,
  Coffee,
  ConciergeBell,
  Route,
  Users,
} from "lucide-react"

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  OFFICE_EMPLOYEE_IDS,
  ROOMS,
  type OfficeEmployeeId,
  type ViewMode,
} from "@/config/office"
import { cn } from "@/lib/utils"

import { PixelPortrait } from "./pixel-portrait"

const SHARED: {
  value: ViewMode
  label: string
  text: string
  Icon: typeof Building2
}[] = [
  { value: "office", label: "Entire office", text: "Office", Icon: Building2 },
  {
    value: "operations",
    label: ROOMS.operations.name,
    text: ROOMS.operations.short,
    Icon: Route,
  },
  { value: "pantry", label: ROOMS.pantry.name, text: "Pantry", Icon: Coffee },
  { value: "lounge", label: ROOMS.lounge.name, text: "Lounge", Icon: Armchair },
  { value: "meeting", label: ROOMS.meeting.name, text: "Meeting", Icon: Users },
  {
    value: "reception",
    label: ROOMS.reception.name,
    text: "Reception",
    Icon: ConciergeBell,
  },
]

/**
 * Camera views: the entire office, the shared rooms and every private
 * office. Shared rooms show text from `lg` up (icons only below, as before); private offices are portrait
 * buttons. Full names are always the accessible names (and tooltips). On
 * narrow screens the strip scrolls sideways instead of wrapping.
 */
export function RoomSwitcher({
  view,
  onChange,
  className,
}: {
  view: ViewMode
  onChange: (view: ViewMode) => void
  className?: string
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      aria-label="Rooms"
      value={view}
      onValueChange={(value) => {
        if (value) onChange(value as ViewMode)
      }}
      className={cn(
        "max-w-full [scrollbar-width:none] overflow-x-auto bg-surface/90 shadow-raised backdrop-blur",
        className,
      )}
    >
      {SHARED.map(({ value, label, text, Icon }) => (
        <ToggleGroupItem
          key={value}
          value={value}
          aria-label={label}
          title={label}
          className="shrink-0 data-[state=on]:text-primary"
        >
          <Icon aria-hidden="true" />
          <span aria-hidden="true" className="hidden lg:inline">
            {text}
          </span>
        </ToggleGroupItem>
      ))}
      {OFFICE_EMPLOYEE_IDS.map((id: OfficeEmployeeId) => (
        <ToggleGroupItem
          key={id}
          value={id}
          aria-label={ROOMS[id].name}
          title={ROOMS[id].name}
          className="shrink-0 px-1.5 data-[state=on]:bg-primary/15"
        >
          <PixelPortrait id={id} className="size-5" />
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
