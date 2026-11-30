import { beforeAll, describe, expect, it } from "vitest"
import { fileProblem, kindOf, linkParts, newClientId, readDraft, writeDraft } from "./lib"

describe("linkParts", () => {
  it("makes http(s) links clickable and leaves trailing punctuation out", () => {
    expect(linkParts("See https://example.com/a?b=1. Thanks")).toEqual([
      { text: "See " },
      { text: "https://example.com/a?b=1", href: "https://example.com/a?b=1" },
      { text: ". Thanks" },
    ])
  })
  it("never links other schemes", () => {
    expect(linkParts("javascript:alert(1) and ftp://x.y").every((p) => !p.href)).toBe(true)
  })
})

describe("files", () => {
  const file = (name, size = 10) => ({ name, size })
  it("accepts the listed types within the size limit", () => {
    expect(fileProblem(file("photo.JPG"))).toBeNull()
    expect(fileProblem(file("notes.pdf"))).toBeNull()
  })
  it("refuses other types, empty files and files over 25 MB", () => {
    expect(fileProblem(file("tool.exe"))).toMatch(/isn’t accepted/)
    expect(fileProblem(file("page.svg"))).toMatch(/isn’t accepted/)
    expect(fileProblem(file("empty.txt", 0))).toMatch(/empty/)
    expect(fileProblem(file("big.mp4", 26 * 1024 * 1024))).toMatch(/25 MB/)
  })
  it("knows how each file is shown", () => {
    expect([kindOf("a.png"), kindOf("b.mov"), kindOf("c.m4a"), kindOf("d.docx")]).toEqual(["image", "video", "audio", "file"])
  })
})

describe("client ids and drafts", () => {
  beforeAll(() => {
    // Tests run in Node: a small in-memory stand-in for the browser's storage.
    const store = new Map()
    globalThis.localStorage ??= {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    }
  })
  it("makes ids the server accepts, different each time", () => {
    const a = newClientId()
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,48}$/)
    expect(newClientId()).not.toBe(a)
  })
  it("keeps a draft per person and chat, and forgets an empty one", () => {
    writeDraft("u1", "c1", "hello")
    expect(readDraft("u1", "c1")).toBe("hello")
    expect(readDraft("u2", "c1")).toBe("")
    writeDraft("u1", "c1", "   ")
    expect(readDraft("u1", "c1")).toBe("")
  })
})
