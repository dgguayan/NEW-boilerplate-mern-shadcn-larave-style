import { describe, expect, it } from "vitest"

import { autoMap, buildRows, duplicateTargets, importFields, readClientCsv, templateCsv } from "./csv.js"

describe("readClientCsv", () => {
  it("drops a byte-order mark, blank lines and handles CRLF and quoted commas", () => {
    const text = "\uFEFFName,Tags,Notes\r\n\r\n\"Acme, Inc\",\"a;b\",\"say \"\"hi\"\"\"\r\n   ,  ,\r\nBeta,,\r\n"
    expect(readClientCsv(text)).toEqual({
      headers: ["Name", "Tags", "Notes"],
      rows: [["Acme, Inc", "a;b", "say \"hi\""], ["Beta", "", ""]],
    })
  })
  it("returns nothing for an empty file", () => {
    expect(readClientCsv("")).toEqual({ headers: [], rows: [] })
  })
  it("reads a thousand rows", () => {
    const text = `name\n${Array.from({ length: 1000 }, (_, i) => `Client ${i}`).join("\n")}`
    expect(readClientCsv(text).rows).toHaveLength(1000)
  })
})

describe("autoMap", () => {
  const fields = importFields([{ key: "region", label: "Sales region" }])
  it("matches by key, label and alias, ignoring case and punctuation", () => {
    expect(autoMap(["Company Name", "E-mail", "PAYMENT TERMS (DAYS)", "legalName", "Sales Region", "Favourite colour"], fields))
      .toEqual(["name", "email", "paymentTermsDays", "legalName", "custom.region", ""])
  })
  it("uses each field once", () => {
    expect(autoMap(["Name", "Client"], fields)).toEqual(["name", ""])
  })
  it("skips blank headers", () => {
    expect(autoMap(["", "Phone"], fields)).toEqual(["", "phone"])
  })
})

describe("buildRows", () => {
  it("keeps mapped, non-empty cells only and trims them", () => {
    expect(buildRows([[" Acme ", "", "x"], ["Beta"]], ["name", "email", ""])).toEqual([{ name: "Acme" }, { name: "Beta" }])
  })
})

describe("duplicateTargets", () => {
  it("lists fields chosen for several columns", () => {
    expect(duplicateTargets(["name", "email", "name", "", "", "email"])).toEqual(["name", "email"])
  })
})

describe("templateCsv", () => {
  it("has a header row and an example row", () => {
    const { headers, rows } = readClientCsv(templateCsv([{ key: "region", label: "Region" }]))
    expect(headers).toContain("name")
    expect(headers.at(-1)).toBe("custom.region")
    expect(rows).toHaveLength(1)
    expect(rows[0][headers.indexOf("name")]).toBe("Acme Studio")
  })
})
