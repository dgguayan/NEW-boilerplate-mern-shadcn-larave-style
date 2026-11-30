import { DateTime } from "luxon"

/* ── Ids ──────────────────────────────────────────────── */

/** An id for a message being sent: the server stores a retried send only once. */
export function newClientId() {
  const random = globalThis.crypto?.randomUUID?.().replace(/-/g, "") ?? Math.random().toString(36).slice(2) + Date.now().toString(36)
  return `c${random}`.slice(0, 40)
}

/* ── Drafts (this browser only) ───────────────────────── */

const DRAFT_PREFIX = "messages.draft."

export function readDraft(userId, conversationId) {
  try {
    return localStorage.getItem(`${DRAFT_PREFIX}${userId}.${conversationId}`) || ""
  } catch {
    return ""
  }
}

export function writeDraft(userId, conversationId, text) {
  try {
    const key = `${DRAFT_PREFIX}${userId}.${conversationId}`
    if (text.trim()) localStorage.setItem(key, text)
    else localStorage.removeItem(key)
  } catch {
    /* storage blocked: drafts just aren't kept */
  }
}

/** Removes every messaging key this browser keeps (on sign-out). */
export function clearMessagingStorage() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith("messages.")) localStorage.removeItem(key)
  } catch {
    /* storage blocked */
  }
}

/* ── Time ─────────────────────────────────────────────── */

/** "10:42", "Yesterday", "Tue", "Mar 3", "Mar 3, 2025" — for the conversation list. */
export function listTime(iso) {
  if (!iso) return ""
  const dt = DateTime.fromISO(iso)
  const now = DateTime.now()
  if (dt.hasSame(now, "day")) return dt.toLocaleString(DateTime.TIME_SIMPLE)
  if (dt.hasSame(now.minus({ days: 1 }), "day")) return "Yesterday"
  if (now.diff(dt, "days").days < 6) return dt.toFormat("ccc")
  return dt.hasSame(now, "year") ? dt.toFormat("LLL d") : dt.toFormat("LLL d, yyyy")
}

export const messageTime = (iso) => DateTime.fromISO(iso).toLocaleString(DateTime.TIME_SIMPLE)
export const fullTime = (iso) => DateTime.fromISO(iso).toLocaleString(DateTime.DATETIME_MED)

/** "Today", "Yesterday", "Monday, March 3" — the divider between days. */
export function dayLabel(iso) {
  const dt = DateTime.fromISO(iso)
  const now = DateTime.now()
  if (dt.hasSame(now, "day")) return "Today"
  if (dt.hasSame(now.minus({ days: 1 }), "day")) return "Yesterday"
  return dt.hasSame(now, "year") ? dt.toFormat("cccc, LLLL d") : dt.toFormat("cccc, LLLL d, yyyy")
}

export const dayKey = (iso) => DateTime.fromISO(iso).toISODate()

export function presenceText(p) {
  if (!p) return ""
  if (p.online) return "Online"
  if (p.lastSeenAt) return `Last seen ${DateTime.fromISO(p.lastSeenAt).toRelative()}`
  return ""
}

export const durationText = (ms) => {
  const s = Math.max(0, Math.round((ms || 0) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

/* ── Text ─────────────────────────────────────────────── */

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}]/gi

/** Splits text into plain parts and http(s) links. */
export function linkParts(text) {
  const parts = []
  let last = 0
  for (const match of text.matchAll(URL_RE)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) })
    parts.push({ text: match[0], href: match[0] })
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}

const ATTACHMENT_WORD = { image: "Photo", video: "Video", audio: "Audio", voice: "Voice message", file: "File" }
export const attachmentWord = (kind) => ATTACHMENT_WORD[kind] || "File"

export const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`

/* ── Files ────────────────────────────────────────────── */

export const MAX_FILE_MB = 25
export const MAX_FILES = 10
const IMAGE = ["png", "jpg", "jpeg", "gif", "webp"]
const VIDEO = ["mp4", "m4v", "mov", "webm"]
const AUDIO = ["mp3", "m4a", "ogg", "oga", "opus", "wav", "weba"]
const DOCS = ["pdf", "txt", "md", "csv", "json", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "zip"]
export const ACCEPTED_EXTS = [...IMAGE, ...VIDEO, ...AUDIO, ...DOCS]
export const ACCEPT = ACCEPTED_EXTS.map((e) => `.${e}`).join(",")
export const extOf = (name) => String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || ""

export function kindOf(name) {
  const ext = extOf(name)
  if (IMAGE.includes(ext)) return "image"
  if (VIDEO.includes(ext)) return "video"
  if (AUDIO.includes(ext)) return "audio"
  return "file"
}

/** A reason the file can't be sent, checked before uploading (the server checks again). */
export function fileProblem(file) {
  if (!ACCEPTED_EXTS.includes(extOf(file.name))) return `“${file.name}” can’t be sent: that file type isn’t accepted.`
  if (file.size === 0) return `“${file.name}” is empty.`
  if (file.size > MAX_FILE_MB * 1024 * 1024) return `“${file.name}” is larger than ${MAX_FILE_MB} MB.`
  return null
}

/** Width, height and duration of an image, video or audio file, read in the browser. */
export function mediaDetails(file) {
  const kind = kindOf(file.name)
  const url = URL.createObjectURL(file)
  const done = (value) => {
    URL.revokeObjectURL(url)
    return value
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(done({})), 4000)
    const finish = (value) => {
      clearTimeout(timer)
      resolve(done(value))
    }
    if (kind === "image") {
      const img = new Image()
      img.onload = () => finish({ width: img.naturalWidth, height: img.naturalHeight })
      img.onerror = () => finish({})
      img.src = url
    } else if (kind === "video" || kind === "audio") {
      const el = document.createElement(kind)
      el.preload = "metadata"
      el.onloadedmetadata = () =>
        finish({
          ...(kind === "video" && { width: el.videoWidth, height: el.videoHeight }),
          ...(Number.isFinite(el.duration) && { durationMs: Math.round(el.duration * 1000) }),
        })
      el.onerror = () => finish({})
      el.src = url
    } else {
      finish({})
    }
  })
}

/* ── Sound ────────────────────────────────────────────── */

let audioContext = null

/** A short two-note chime, made in the browser (no sound file). */
export function playChime() {
  try {
    audioContext ??= new (window.AudioContext || window.webkitAudioContext)()
    const ctx = audioContext
    const now = ctx.currentTime
    for (const [i, freq] of [880, 1318.5].entries()) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = "sine"
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, now + i * 0.12)
      gain.gain.exponentialRampToValueAtTime(0.12, now + i * 0.12 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.25)
      osc.connect(gain).connect(ctx.destination)
      osc.start(now + i * 0.12)
      osc.stop(now + i * 0.12 + 0.3)
    }
  } catch {
    /* no audio available */
  }
}

/* ── Emoji ────────────────────────────────────────────── */

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"]

export const EMOJI_GROUPS = [
  { label: "Smileys", emoji: "😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 😴 😷 🤒 🤕 🤢 🥵 🥶 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬".split(" ") },
  { label: "Gestures", emoji: "👍 👎 👌 🤌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💪 🫶 👀 🧠".split(" ") },
  { label: "Hearts", emoji: "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💯 ✨ 🔥 ⭐ 🌟 💫 ⚡ 🎉 🎊 🎈 🎁 🏆".split(" ") },
  { label: "Work", emoji: "✅ ☑️ ❌ ❗ ❓ ⚠️ 📌 📎 📁 📂 📄 📝 📅 📆 🗓️ ⏰ ⏳ 💼 📊 📈 📉 💡 🔍 🔒 🔑 📣 📢 💬 📞 💻 🖥️ 📱 ☕ 🍕 🚀".split(" ") },
  { label: "Nature", emoji: "☀️ 🌤️ ⛅ 🌧️ ⛈️ ❄️ 🌈 🌊 🌱 🌿 🍀 🌸 🌻 🌹 🍁 🍂 🐶 🐱 🐭 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦉 🐝 🦋".split(" ") },
  { label: "Food", emoji: "🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🥦 🌽 🥕 🥐 🍞 🧀 🥚 🍳 🥞 🍔 🍟 🌭 🌮 🍣 🍜 🍰 🧁 🍩 🍪 🍫 🍿 🍷 🍺".split(" ") },
  { label: "Travel", emoji: "🚗 🚕 🚌 🚎 🚓 🚑 🚒 🚲 🛴 ✈️ 🚆 🚇 🚢 ⛵ 🗺️ 🏠 🏢 🏫 🏥 🏖️ 🏔️ 🌋 🗽 🗼 🎡 ⛺ 🌃 🌆 🌍".split(" ") },
]

const RECENT_KEY = "messages.recentEmoji"

export function recentEmoji() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]").slice(0, 16)
  } catch {
    return []
  }
}

export function rememberEmoji(emoji) {
  try {
    const list = [emoji, ...recentEmoji().filter((e) => e !== emoji)].slice(0, 16)
    localStorage.setItem(RECENT_KEY, JSON.stringify(list))
  } catch {
    /* storage blocked */
  }
}
