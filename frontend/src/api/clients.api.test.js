import { describe, expect, it } from "vitest"
import { errorMessage } from "./clients.api"

describe("errorMessage", () => {
  it("shows the server's message for the purge refusal", () => {
    const err = { response: { status: 409, data: { success: false, message: "This client has invoices, so it stays in the trash. Restore it instead." } } }
    expect(errorMessage(err)).toBe("This client has invoices, so it stays in the trash. Restore it instead.")
  })
})
