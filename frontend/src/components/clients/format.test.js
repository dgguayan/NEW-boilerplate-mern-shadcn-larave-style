import { describe, expect, it } from "vitest"
import {
  commonCurrency, defaultDueDate, invoiceTotals, moveDeal, openForecast, quarterSummary, withTotals, DEAL_STAGES, STAGE_PROBABILITY,
  canEditClient, dueState, isOverdue, fieldKey, filterByView, formatMoney, fromDateInput, insertMention, mentionedIds, parseTags, revenueByMonth, seesMoney,
  toDateInput, toDateTimeInput, viewPath, viewQuery,
} from "./format.js"

describe("formatMoney", () => {
  it("formats in the given currency", () => {
    expect(formatMoney(1234.5, "USD")).toBe("$1,234.50")
    expect(formatMoney(0)).toBe("$0.00")
  })
  it("shows a dash when the amount is missing", () => {
    expect(formatMoney(undefined)).toBe("—")
    expect(formatMoney(null)).toBe("—")
  })
  it("falls back for an unknown currency code", () => {
    expect(formatMoney(5, "XX")).toBe("XX 5.00")
  })
})

describe("saved views", () => {
  it("drops the page number", () => {
    expect(viewQuery("?tier=strategic&page=3&q=acme")).toBe("tier=strategic&q=acme")
  })
  it("keeps table filters by name but not the Reports marker or filters the table has no column for", () => {
    expect(viewQuery("?tier=key&owner=Jane%20Doe&via=reports&health=at_risk&team=abc&noContactDays=30")).toBe("tier=key&owner=Jane+Doe")
  })
  it("drops the applied form of the marker as well", () => {
    expect(viewQuery("?via=reports-applied&tier=key&reportType=pdf")).toBe("tier=key&reportType=pdf")
  })
  it("builds the address", () => {
    expect(viewPath("tier=strategic")).toBe("/clients?tier=strategic")
    expect(viewPath("")).toBe("/clients")
  })
})

describe("permissions", () => {
  it("lets admins and the owner edit", () => {
    expect(canEditClient({ id: "1", role: "admin" }, { ownerId: "2" })).toBe(true)
    expect(canEditClient({ id: "2", role: "user" }, { ownerId: "2" })).toBe(true)
    expect(canEditClient({ id: "3", role: "manager" }, { ownerId: "2" })).toBe(false)
    expect(canEditClient({ id: "3", role: "manager" }, {})).toBe(false)
  })
  it("hides money from the user role only", () => {
    expect(seesMoney({ role: "user" })).toBe(false)
    expect(seesMoney({ role: "manager" })).toBe(true)
  })
})

describe("filterByView", () => {
  const clients = [
    { _id: "a", starred: true, status: "lead" },
    { _id: "b", pinned: true, sentiment: "at_risk" },
    { _id: "c", health: { band: "at_risk" } },
  ]
  it("filters each view", () => {
    expect(filterByView(clients, "starred").map((c) => c._id)).toEqual(["a"])
    expect(filterByView(clients, "pinned").map((c) => c._id)).toEqual(["b"])
    expect(filterByView(clients, "leads").map((c) => c._id)).toEqual(["a"])
    expect(filterByView(clients, "at-risk").map((c) => c._id)).toEqual(["b", "c"])
    expect(filterByView(clients, "")).toHaveLength(3)
  })
})

describe("parseTags", () => {
  it("trims and removes duplicates and blanks", () => {
    expect(parseTags(" a, b ,a,, ")).toEqual(["a", "b"])
    expect(parseTags("")).toEqual([])
  })
})

describe("profile helpers", () => {
  it("round-trips date inputs in local time", () => {
    expect(fromDateInput("")).toBeNull()
    expect(toDateInput(fromDateInput("2026-12-20"))).toBe("2026-12-20")
    expect(toDateTimeInput(fromDateInput("2026-12-20T09:30"))).toBe("2026-12-20T09:30")
    expect(toDateInput("nonsense")).toBe("")
  })

  it("classifies due dates", () => {
    const now = new Date(2026, 11, 18, 12)
    const at = (d) => new Date(2026, 11, d, 8).toISOString()
    expect(dueState({ dueAt: at(17) }, now)).toBe("overdue")
    expect(dueState({ dueAt: at(18) }, now)).toBe("today")
    expect(dueState({ dueAt: at(19) }, now)).toBe("upcoming")
    expect(dueState({ dueAt: at(17), doneAt: at(17) }, now)).toBe("none")
    expect(dueState({}, now)).toBe("none")
  })

  it("sums payments by month and fills empty months", () => {
    const invoices = [
      { payments: [{ amount: 100.1, paidAt: "2026-12-02T10:00:00Z" }, { amount: 50, paidAt: "2026-12-20T10:00:00Z" }] },
      { payments: [{ amount: 75, paidAt: "2026-10-05T10:00:00Z" }, { amount: 5, paidAt: "2019-01-01T00:00:00Z" }] },
    ]
    const rows = revenueByMonth(invoices, new Date("2026-12-18T00:00:00Z"), 4)
    expect(rows.map((r) => r.month)).toEqual(["2026-09", "2026-10", "2026-11", "2026-12"])
    expect(rows.map((r) => r.revenue)).toEqual([0, 75, 0, 150.1])
    expect(revenueByMonth(null, new Date("2026-12-18T00:00:00Z"), 2).every((r) => r.revenue === 0)).toBe(true)
  })

  it("inserts and tracks mentions", () => {
    expect(insertMention("", "Ada Lee")).toBe("@Ada Lee ")
    expect(insertMention("Call went well", "Ada Lee")).toBe("Call went well @Ada Lee ")
    const picked = [{ id: "1", name: "Ada Lee" }, { id: "2", name: "Bo" }]
    expect(mentionedIds("Thanks @Ada Lee !", picked)).toEqual(["1"])
    expect(mentionedIds("nobody", picked)).toEqual([])
  })

  it("makes custom field keys the server accepts", () => {
    expect(fieldKey("Contract renewal")).toBe("contract_renewal")
    expect(fieldKey("  2nd office! ")).toBe("nd_office")
    expect(fieldKey("***")).toBe("")
    expect(fieldKey("a".repeat(60))).toHaveLength(40)
  })
})

describe("invoiceTotals (same cases as the server)", () => {
  const now = new Date("2026-06-15T12:00:00Z")
  const items = [
    { quantity: 0.5, unitPrice: 199.99, taxRate: 7.25 },
    { quantity: 3, unitPrice: 10, taxRate: 0 },
  ]
  it("rounds each line to cents and adds up exactly", () => {
    const t = invoiceTotals({ status: "sent", items, discount: 5, dueDate: new Date("2026-07-01") }, now)
    expect(t).toMatchObject({ subtotal: 130, tax: 7.25, discount: 5, total: 132.25, paid: 0, balance: 132.25, state: "sent" })
  })
  it("derives partly_paid, overdue, paid, draft and void", () => {
    const base = { items, discount: 5, dueDate: new Date("2026-07-01") }
    const partly = invoiceTotals({ ...base, status: "sent", payments: [{ amount: 50 }] }, now)
    expect(partly).toMatchObject({ paid: 50, balance: 82.25, state: "partly_paid" })
    const late = { ...base, dueDate: new Date("2026-06-01") }
    expect(invoiceTotals({ ...late, status: "sent" }, now).state).toBe("overdue")
    expect(invoiceTotals({ ...late, status: "sent", payments: [{ amount: 10 }] }, now).state).toBe("overdue")
    expect(invoiceTotals({ ...late, status: "sent", payments: [{ amount: 132.25 }] }, now).state).toBe("paid")
    expect(invoiceTotals({ ...late, status: "paid", payments: [{ amount: 132.25 }] }, now).state).toBe("paid")
    expect(invoiceTotals({ ...late, status: "draft" }, now).state).toBe("draft")
    expect(invoiceTotals({ ...late, status: "void" }, now).state).toBe("void")
  })
  it("copes with text from inputs and empty invoices", () => {
    expect(invoiceTotals({ items: [{ quantity: "2", unitPrice: "1.10", taxRate: "10" }], discount: "" }).total).toBe(2.42)
    expect(invoiceTotals({}).total).toBe(0)
  })
})

describe("deal stages", () => {
  it("match the server", () => {
    expect(DEAL_STAGES).toEqual(["lead", "qualified", "proposal", "negotiation", "won", "lost"])
    expect(STAGE_PROBABILITY).toEqual({ lead: 10, qualified: 25, proposal: 50, negotiation: 75, won: 100, lost: 0 })
  })
})

describe("board helpers", () => {
  const deal = (id, stage, value, order, extra = {}) => ({ _id: id, stage, value, order, probability: STAGE_PROBABILITY[stage], currency: "USD", ...extra })
  const board = () => DEAL_STAGES.map((stage) => withTotals(stage, [
    deal(`${stage}1`, stage, 100, 0), deal(`${stage}2`, stage, 200, 1),
  ]))
  it("totals and weights a column", () => {
    const lead = board()[0]
    expect(lead.total).toBe(300)
    expect(lead.weighted).toBe(30)
  })
  it("moves a deal to another stage between its neighbours", () => {
    const { stages, order } = moveDeal(board(), "lead1", "proposal", 1)
    expect(order).toBe(0.5)
    expect(stages.find((s) => s.stage === "lead").deals.map((d) => d._id)).toEqual(["lead2"])
    const proposal = stages.find((s) => s.stage === "proposal")
    expect(proposal.deals.map((d) => d._id)).toEqual(["proposal1", "lead1", "proposal2"])
    expect(proposal.deals[1]).toMatchObject({ stage: "proposal", probability: 50 })
    expect(proposal.total).toBe(400)
    expect(proposal.weighted).toBe(200)
  })
  it("orders at the ends and in empty columns", () => {
    expect(moveDeal(board(), "lead1", "proposal", 2).order).toBe(2)
    const first = moveDeal(board(), "lead2", "proposal", 0)
    expect(first.renumbered.length).toBe(2)
    const empty = board().map((s) => (s.stage === "won" ? withTotals("won", []) : s))
    expect(moveDeal(empty, "lead1", "won", 0).order).toBe(0)
  })
  it("keeps the position after a reload when the top has no room", () => {
    // the server sorts by (order, createdAt): apply the saved orders to the original column and sort
    const check = (stages, id, stage, index) => {
      const res = moveDeal(stages, id, stage, index)
      const saved = new Map(res.renumbered.map((r) => [r._id, r.order]))
      const column = stages.find((s) => s.stage === stage).deals.filter((d) => d._id !== id).concat(stages.flatMap((s) => s.deals).filter((d) => d._id === id))
        .map((d, i) => ({ ...d, order: d._id === id ? res.order : saved.get(d._id) ?? d.order, created: i }))
      return column.sort((a, b) => a.order - b.order || a.created - b.created).map((d) => d._id)
    }
    expect(check(board(), "lead2", "proposal", 0)[0]).toBe("lead2")
    expect(check(board(), "proposal2", "proposal", 0)).toEqual(["proposal2", "proposal1"])
    const ties = DEAL_STAGES.map((st) => withTotals(st, [deal(`${st}1`, st, 1, 0), deal(`${st}2`, st, 1, 0), deal(`${st}3`, st, 1, 0)]))
    expect(check(ties, "lead3", "lead", 1)).toEqual(["lead1", "lead3", "lead2"])
  })
  it("reorders within a column and ignores unknown ids", () => {
    const { stages } = moveDeal(board(), "lead1", "lead", 1)
    expect(stages[0].deals.map((d) => d._id)).toEqual(["lead2", "lead1"])
    const same = board()
    expect(moveDeal(same, "nope", "lead", 0).stages).toBe(same)
  })
  it("sums this quarter’s won and lost deals and the open forecast", () => {
    const now = new Date(2026, 4, 10)
    const stages = DEAL_STAGES.map((stage) => withTotals(stage, stage === "won"
      ? [deal("a", "won", 500, 0, { closedAt: new Date(2026, 3, 2).toISOString() }), deal("b", "won", 900, 1, { closedAt: new Date(2026, 0, 5).toISOString() })]
      : stage === "lost" ? [deal("c", "lost", 70, 0, { closedAt: new Date(2026, 5, 30).toISOString() })]
      : stage === "lead" ? [deal("d", "lead", 1000, 0)] : []))
    expect(quarterSummary(stages, now)).toEqual({ won: { count: 1, total: 500 }, lost: { count: 1, total: 70 } })
    expect(openForecast(stages)).toEqual({ total: 1000, weighted: 100 })
  })
  it("picks a shared currency", () => {
    expect(commonCurrency([{ currency: "EUR" }, { currency: "EUR" }])).toBe("EUR")
    expect(commonCurrency([{ currency: "EUR" }, { currency: "USD" }])).toBe("USD")
    expect(commonCurrency([])).toBe("USD")
  })
})

describe("defaultDueDate", () => {
  it("adds the payment terms to the issue date", () => {
    expect(defaultDueDate("2026-01-20", 30)).toBe("2026-02-19")
    expect(defaultDueDate("2026-12-20", 14)).toBe("2027-01-03")
    expect(defaultDueDate("2026-03-01")).toBe("2026-03-31")
    expect(defaultDueDate("", 30)).toBe("")
  })
})

describe("revenueByMonth", () => {
  it("leaves out void invoices", () => {
    const rows = revenueByMonth([
      { status: "paid", payments: [{ amount: 100, paidAt: "2026-05-03T00:00:00Z" }] },
      { status: "void", payments: [{ amount: 50, paidAt: "2026-05-04T00:00:00Z" }] },
    ], new Date("2026-05-20T00:00:00Z"), 2)
    expect(rows.at(-1).revenue).toBe(100)
  })
})

describe("overdue only after the due day ends (same cases as the server)", () => {
  const inv = { status: "sent", items: [{ quantity: 1, unitPrice: 100 }], dueDate: new Date("2026-06-15T00:00:00Z") }
  it("is not overdue during the due day and is overdue once it is over", () => {
    expect(invoiceTotals(inv, new Date("2026-06-15T00:00:00Z")).state).toBe("sent")
    expect(invoiceTotals(inv, new Date("2026-06-15T23:59:59Z")).state).toBe("sent")
    expect(invoiceTotals(inv, new Date("2026-06-16T00:00:00Z")).state).toBe("overdue")
    expect(invoiceTotals({ ...inv, payments: [{ amount: 10 }] }, new Date("2026-06-15T12:00:00Z")).state).toBe("partly_paid")
    expect(isOverdue(null, new Date())).toBe(false)
  })
})

describe("withTotals rounds the weighted value per deal like the server", () => {
  it("sums rounded deal weights", () => {
    const deals = [1, 2, 3].map((n) => ({ _id: String(n), value: 0.01, probability: 50, stage: "negotiation" }))
    expect(withTotals("negotiation", deals).weighted).toBe(0.03)
  })
})
