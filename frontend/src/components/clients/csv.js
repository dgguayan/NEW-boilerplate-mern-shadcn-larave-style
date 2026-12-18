// CSV import helpers for the client directory: reading a file, matching its columns to client fields,
// and building the rows the import endpoint takes. Pure, so they can be tested without a browser.

import { parseCsv, toCsv } from "@/lib/csv.js"

export const MAX_IMPORT_ROWS = 1000

/** The fields a CSV column can fill. Custom fields are added by `importFields`. */
export const IMPORT_FIELDS = [
  { key: "name", label: "Name", required: true, aliases: ["company", "company name", "client", "client name", "organization", "organisation", "account"] },
  { key: "legalName", label: "Legal name", aliases: ["legal", "registered name"] },
  { key: "status", label: "Status" },
  { key: "tier", label: "Tier" },
  { key: "industry", label: "Industry", aliases: ["sector"] },
  { key: "source", label: "Source", aliases: ["lead source"] },
  { key: "website", label: "Website", aliases: ["url", "web", "domain", "site"] },
  { key: "email", label: "Email", aliases: ["e-mail", "email address"] },
  { key: "phone", label: "Phone", aliases: ["telephone", "tel", "mobile", "phone number"] },
  { key: "tags", label: "Tags", aliases: ["labels"] },
  { key: "description", label: "Description", aliases: ["notes", "about"] },
  { key: "currency", label: "Currency" },
  { key: "paymentTermsDays", label: "Payment terms (days)", aliases: ["payment terms", "terms"] },
  { key: "taxId", label: "Tax ID", aliases: ["vat", "vat number", "tax number", "tax"] },
  { key: "sentiment", label: "Sentiment" },
  { key: "owner", label: "Owner (email)", aliases: ["owner email", "account manager"] },
]

/** The standard fields plus the workspace’s custom fields (`custom.<key>`). */
export const importFields = (custom = []) => [
  ...IMPORT_FIELDS,
  ...custom.map((def) => ({ key: `custom.${def.key}`, label: `${def.label || def.key} (custom)`, aliases: [def.label || ""] })),
]

const squash = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9.]+/g, "")

/** Reads CSV text: drops a byte-order mark and blank lines. The first row holds the column names. */
export function readClientCsv(text) {
  const clean = String(text ?? "").replace(/^\uFEFF/, "")
  const all = parseCsv(clean).filter((row) => row.some((cell) => cell.trim() !== ""))
  const [headers = [], ...rows] = all
  return { headers: headers.map((h) => h.trim()), rows }
}

/**
 * Matches each column to a field by its header (field key, label or a common alias, ignoring case,
 * spaces and punctuation). Each field is used once; unmatched columns map to "" (skipped).
 */
export function autoMap(headers, fields) {
  const used = new Set()
  return headers.map((header) => {
    const wanted = squash(header)
    if (!wanted) return ""
    const hit = fields.find((f) => !used.has(f.key) && [f.key, f.label, ...(f.aliases || [])].some((name) => squash(name) === wanted))
    if (!hit) return ""
    used.add(hit.key)
    return hit.key
  })
}

/** Turns data rows plus a column-to-field mapping into import rows. Empty cells are left out. */
export function buildRows(rows, mapping) {
  return rows.map((cells) => {
    const out = {}
    mapping.forEach((key, i) => {
      const value = (cells[i] ?? "").trim()
      if (key && value !== "") out[key] = value
    })
    return out
  })
}

/** Fields that more than one column is mapped to (the later column would win silently). */
export const duplicateTargets = (mapping) => [...new Set(mapping.filter((key, i) => key && mapping.indexOf(key) !== i))]

/** The template people fill in: the headers plus one example row. */
export function templateCsv(custom = []) {
  const fields = importFields(custom)
  const example = { name: "Acme Studio", status: "lead", tier: "standard", industry: "Design", source: "referral", website: "acme.example", email: "hello@acme.example", phone: "555 0100", tags: "design; retainer", currency: "USD", paymentTermsDays: "30" }
  return toCsv([fields.map((f) => f.key), fields.map((f) => example[f.key] ?? "")])
}
