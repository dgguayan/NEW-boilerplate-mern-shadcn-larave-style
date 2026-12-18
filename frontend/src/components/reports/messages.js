// Words that more than one Reports screen shows.
export const MONEY_MESSAGE = "This report needs access to money figures."
export const ACCESS_MESSAGE = "You no longer have access to this report’s data."
/** Why a report can’t be opened: `reason` is "money" or anything else (its data isn’t for this role). */
export const deniedMessage = (reason) => (reason === "money" ? MONEY_MESSAGE : ACCESS_MESSAGE)
export const VISIBILITY_LABELS = { private: "Private", team: "Team", tenant: "Workspace" }
