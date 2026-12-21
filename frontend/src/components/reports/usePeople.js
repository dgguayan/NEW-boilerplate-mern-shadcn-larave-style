import { useEffect, useMemo, useState } from "react"

import { listClients, listMembers } from "@/api/clients.api"
import { readTeamDirectory } from "@/api/teams.api"

/** The people, clients and teams the filters pick from, and a name lookup per filter key. A list that fails to load stays empty. */
export function usePeople() {
  const [people, setPeople] = useState({ members: [], clients: [], teams: [] })
  useEffect(() => {
    const controller = new AbortController()
    listMembers().then((res) => setPeople((old) => ({ ...old, members: res.data.data.members }))).catch(() => {})
    listClients({}, controller.signal).then((res) => setPeople((old) => ({ ...old, clients: res.data.data.items }))).catch(() => {})
    readTeamDirectory(false, controller.signal).then((data) => setPeople((old) => ({ ...old, teams: data.items }))).catch(() => {})
    return () => controller.abort()
  }, [])
  const names = useMemo(() => ({
    owner: new Map(people.members.map((m) => [m.id, m.name])),
    client: new Map(people.clients.map((c) => [c._id, c.name])),
    team: new Map(people.teams.map((t) => [t._id, t.name])),
  }), [people])
  return { ...people, names }
}
