import type { Metadata } from "next"

import { OfficeExperience } from "@/components/office/office-experience"
import { brand } from "@/config/brand"

export const metadata: Metadata = {
  title: "Office",
  description: `A pixel-art office where the ${brand.name} AI team works: live from your tickets, or a simulated demo.`,
}

export default function OfficePage() {
  return (
    <div className="py-stack sm:py-10">
      <header className="mx-auto mb-stack flex max-w-content flex-col gap-2 px-gutter sm:px-gutter-lg">
        <p className="text-eyebrow text-primary uppercase">
          DV-002C · Virtual office
        </p>
        <h1 className="text-headline">The {brand.name} office</h1>
        <p className="max-w-2xl text-muted-foreground">
          Meet the seven-person team in {brand.name} HQ: everyone has a private
          glass-walled office, and the pantry, lounge and meeting room are down
          the hall. Click anyone to see what they&apos;re doing. Live mode shows
          what your tickets are really doing (read-only: the office never
          changes anything); Demo mode simulates a day at the office.
        </p>
      </header>
      {/* The simulation uses the full page width; cards sit below it. */}
      <div className="mx-auto w-full max-w-[120rem] px-gutter sm:px-gutter-lg">
        <OfficeExperience />
      </div>
    </div>
  )
}
