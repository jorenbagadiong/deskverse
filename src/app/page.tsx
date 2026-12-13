import Link from "next/link"
import { ArrowRight } from "lucide-react"

import { AnimatedLogo } from "@/components/brand/animated-logo"
import { EmployeeAvatar } from "@/components/employees/employee-card"
import { DatabaseStatus } from "@/components/system/database-status"
import { Button } from "@/components/ui/button"
import { employees } from "@/config/employees"

/**
 * Home: what the office does each day (the Higgsfield workflow), who does
 * each step, and whether the local services are up. Everything happens in
 * the office; this page only explains it and links there.
 */

type Step = {
  /** The AI worker for the step, or null when the owner does it. */
  who: string | null
  title: string
  body: string
}

const steps: Step[] = [
  {
    who: "scout",
    title: "Scout finds today's picks",
    body: "About 10 home & kitchen products on weekdays, 20 on Saturdays. Open Scout's Top picks in the office.",
  },
  {
    who: null,
    title: "You approve a pick",
    body: "Paste your affiliate link and press Approve. Scout researches the product and Quill writes the script by itself.",
  },
  {
    who: "quill",
    title: "Quill writes the script",
    body: "Subtitles for each scene and a Higgsfield shot list, in Quill's Latest script window.",
  },
  {
    who: null,
    title: "The video is made in Higgsfield",
    body: "From the shot list, with the product's real photo. Upload the MP4 or paste its Higgsfield link in Quill's window.",
  },
  {
    who: "pixel",
    title: "Pixel and Vera finish it",
    body: "As soon as the video arrives, Pixel adds the subtitles and “#ad · Made with AI”, and Vera checks it.",
  },
  {
    who: null,
    title: "You approve and post",
    body: "Check the subtitles match the real product, approve, send the video to your phone and post it on TikTok and Shopee Video.",
  },
]

const byId = new Map(employees.map((e) => [e.id, e]))

export default function Home() {
  return (
    <div className="mx-auto max-w-content px-gutter sm:px-gutter-lg">
      <section className="flex flex-col gap-8 py-section sm:py-section-lg">
        <AnimatedLogo />
        <div className="flex max-w-2xl flex-col gap-4">
          <h1 className="text-headline sm:text-display">
            Your affiliate video office
          </h1>
          <p className="text-lg text-muted-foreground">
            Your AI team finds products, writes the scripts and finishes the
            videos. You approve, make the video in Higgsfield and post.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button asChild size="lg">
            <Link href="/office">
              Enter the office
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </div>
      </section>

      <section
        aria-labelledby="day-title"
        className="border-t border-border py-section"
      >
        <h2 id="day-title" className="mb-stack text-title">
          How a video gets made
        </h2>
        <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {steps.map((step, i) => {
            const employee = step.who ? byId.get(step.who) : undefined
            return (
              <li
                key={step.title}
                className="flex gap-3 rounded-xl bg-card p-4 shadow-flat ring-1 ring-border"
              >
                {employee ? (
                  <EmployeeAvatar employee={employee} />
                ) : (
                  <span
                    aria-hidden="true"
                    className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary"
                  >
                    You
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    <span className="font-mono text-xs text-muted-foreground">
                      {i + 1}.{" "}
                    </span>
                    {step.title}
                  </p>
                  <p className="text-sm text-muted-foreground">{step.body}</p>
                </div>
              </li>
            )
          })}
        </ol>
      </section>

      <section
        aria-labelledby="services-title"
        className="border-t border-border py-section"
      >
        <h2 id="services-title" className="mb-2 text-title">
          Local services
        </h2>
        <p className="mb-stack max-w-2xl text-sm text-muted-foreground">
          Everything runs on this computer. The database keeps the tickets,
          scripts and videos.
        </p>
        <DatabaseStatus />
      </section>
    </div>
  )
}
