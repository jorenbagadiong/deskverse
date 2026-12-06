import { describe, expect, it } from "vitest"

import { relateMigrations, type Journal } from "@/server/db/migrations"

/**
 * How a database's applied migrations relate to the code's journal
 * (backups need an exact prefix). Pure; the real-PostgreSQL cases are in
 * tests/db/backup-behind.db.test.ts.
 */

const journal: Journal = {
  entries: [100, 200, 300, 400].map((when, idx) => ({
    idx,
    when,
    tag: `000${idx}_m`,
  })),
}

describe("relateMigrations", () => {
  it.each([
    [[100, 200, 300, 400], "equal"],
    [[400, 300, 200, 100], "equal"], // order of rows doesn't matter
    [[100], "behind"],
    [[100, 200, 300], "behind"],
    [[], "empty"],
    [[100, 200, 300, 400, 500], "ahead"],
    [[100, 999], "ahead"],
    [[100, 300], "diverged"], // a gap: 200 was never applied
    [[200, 300, 400], "diverged"], // the first one is missing
    [[100, 100, 200], "diverged"], // a duplicate row
  ] as const)("%j is %s", (applied, expected) => {
    expect(relateMigrations(applied, journal)).toBe(expected)
  })

  it("ahead wins over diverged (unknown migrations can't be described)", () => {
    expect(relateMigrations([100, 300, 999], journal)).toBe("ahead")
  })
})
