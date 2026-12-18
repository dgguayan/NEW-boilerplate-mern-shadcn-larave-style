import { appendWidget } from "./builder.js"
import { isConflict } from "./saver.js"

/**
 * Adds a widget to a dashboard that may have changed since it was read. The save names the version it was made from; if another tab
 * or window saved first (409), the dashboard is read again and the widget goes onto that, once more. A second refusal is passed on.
 * `get(id)` and `update(id, body)` are the API calls.
 */
export async function pinToDashboard({ id, entry, get, update }) {
  for (let attempt = 0; ; attempt += 1) {
    const current = await get(id)
    const widgets = appendWidget(current.widgets, entry)
    try {
      return await update(id, { widgets, expectedUpdatedAt: current.updatedAt })
    } catch (err) {
      if (!isConflict(err) || attempt >= 1) throw err
    }
  }
}
