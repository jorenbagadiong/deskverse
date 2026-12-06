import type { Metadata } from "next"

import { OfficeExperience } from "@/components/office/office-experience"
import { brand } from "@/config/brand"

export const metadata: Metadata = {
  title: "Office",
  description: `A pixel-art office where the ${brand.name} AI team works: live from your tickets, or a simulated demo.`,
}

/**
 * The full-screen office (DV-002C Phase 3): it fills the window below the
 * site header and the page never scrolls. The introduction lives in the
 * office's ⓘ popover; the heading stays for screen readers.
 */
export default function OfficePage() {
  return (
    <div data-office-page="" className="w-full">
      <h1 className="sr-only">The {brand.name} office</h1>
      <OfficeExperience />
    </div>
  )
}
