import type { EmployeeStatus } from "./employee-status"

/**
 * Static roster of the Deskverse AI team.
 * Visual descriptions match the chibi pixel-art sprites (DV-002C,
 * src/lib/office-sprites);
 * `sampleStatus` is demo data for the /brand showcase only.
 */
export type Employee = {
  id: string
  name: string
  role: string
  /** Semantic color token used for the employee's identity accent. */
  colorToken: `--identity-${string}`
  silhouette: string
  accessory: string
  sampleStatus: EmployeeStatus
  sampleTask: string
}

export const employees: Employee[] = [
  {
    id: "scout",
    name: "Scout",
    role: "Research",
    colorToken: "--identity-scout",
    silhouette: "Messy brown hair under a teal cap, backpack straps.",
    accessory: "A magnifier, and a teal shirt.",
    sampleStatus: "working",
    sampleTask: "Collecting sources for the weekly trend brief",
  },
  {
    id: "quill",
    name: "Quill",
    role: "Scriptwriting",
    colorToken: "--identity-quill",
    silhouette: "Long dark hair in a bun, glasses.",
    accessory: "A notebook, and a purple top with a white collar.",
    sampleStatus: "waiting",
    sampleTask: "Script draft ready for approval",
  },
  {
    id: "pixel",
    name: "Pixel",
    role: "Video Creator",
    colorToken: "--identity-pixel",
    silhouette: "Messy dark hair under big headphones.",
    accessory: "A camera, and an orange shirt.",
    sampleStatus: "working",
    sampleTask: "Rendering the 30-second product teaser",
  },
  {
    id: "vera",
    name: "Vera",
    role: "Quality Review",
    colorToken: "--identity-vera",
    silhouette: "Silver bun, glasses and a lanyard badge.",
    accessory: "A clipboard, and a blue blazer over a white shirt.",
    sampleStatus: "idle",
    sampleTask: "Waiting for the next deliverable",
  },
  {
    id: "tempo",
    name: "Tempo",
    role: "Scheduling",
    colorToken: "--identity-tempo",
    silhouette: "Short dark hair with a quiff, a wristwatch.",
    accessory: "A planner, and a violet top with a white collar.",
    sampleStatus: "completed",
    sampleTask: "Published the content calendar for next week",
  },
  {
    id: "relay",
    name: "Relay",
    role: "Publishing",
    colorToken: "--identity-relay",
    silhouette: "Ginger pigtails and a messenger bag.",
    accessory: "A parcel, and a coral top.",
    sampleStatus: "failed",
    sampleTask: "Upload rejected: missing thumbnail",
  },
  {
    id: "ledger",
    name: "Ledger",
    role: "Analytics",
    colorToken: "--identity-ledger",
    silhouette: "Neat grey hair and glasses.",
    accessory: "A tablet, and a gold vest over a white shirt with a red tie.",
    sampleStatus: "completed",
    sampleTask: "Compiled last week's engagement report",
  },
]
