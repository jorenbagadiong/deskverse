import Link from "next/link"

import { Logo } from "@/components/brand/logo"
import { ThemeSwitcher } from "@/components/theme/theme-switcher"
import { brand } from "@/config/brand"

// The office is where the daily work happens (Scout's picks, Quill's
// script, the video, Pixel, Vera and the posting packages), so it is the
// only menu item; the logo is the home link. The older pages (Tickets,
// Approvals, Schedule, Relay, Studio, Brand) still work at their address
// but aren't in the menu.
const nav = [{ href: "/office", label: "Office" }]

export function SiteHeader() {
  return (
    <header
      data-site-header=""
      className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur-md"
    >
      <div className="mx-auto flex h-14 max-w-content items-center gap-3 px-gutter sm:gap-6 sm:px-gutter-lg">
        <Link href="/" aria-label={`${brand.name} home`} className="rounded-md">
          <Logo
            markClassName="size-7"
            wordmarkClassName="hidden text-lg min-[550px]:inline"
          />
        </Link>
        <nav
          aria-label="Main"
          className="flex min-w-0 items-center gap-1 overflow-x-auto text-sm"
        >
          {nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-md px-1.5 py-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:px-2"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <ThemeSwitcher className="ml-auto shrink-0" />
      </div>
    </header>
  )
}
