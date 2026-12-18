import { useCallback, useEffect, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { GitMerge, MoreHorizontal, Pencil, Pin, Star, Trash2 } from "lucide-react"
import { toast } from "sonner"

import * as clientsApi from "@/api/clients.api"
import { errorMessage } from "@/api/clients.api"
import { PageHeader } from "@/components/admin/shared"
import { ConfirmDialog } from "@/components/documents/dialogs"
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useAuth } from "@/hooks/useAuth"
import { ClientActivity } from "./ClientActivity.jsx"
import { ClientContacts } from "./ClientContacts.jsx"
import { ClientDeals } from "./ClientDeals.jsx"
import { ClientEvents } from "./ClientEvents.jsx"
import { ClientFiles } from "./ClientFiles.jsx"
import { ClientInvoices } from "./ClientInvoices.jsx"
import { ClientForm } from "./ClientForm.jsx"
import { ClientOverview } from "./ClientOverview.jsx"
import { ClientProjects } from "./ClientProjects.jsx"
import { ClientSettings } from "./ClientSettings.jsx"
import { ClientTasks } from "./ClientTasks.jsx"
import { label } from "./format.js"
import { MergeDialog } from "./MergeDialog.jsx"
import { ClientAvatar, ErrorNotice, StatusBadge, TierBadge } from "./shared.jsx"

const isAdmin = (user) => ["admin", "superadmin"].includes(user?.role)

function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading the client" className="grid gap-2">
      <Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" />
    </div>
  )
}

export function ClientProfile({ id }) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [state, setState] = useState({})
  const [members, setMembers] = useState([])
  const [fields, setFields] = useState([])
  const [form, setForm] = useState(false)
  const [merging, setMerging] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const [prefBusy, setPrefBusy] = useState(false)

  const load = useCallback(() => {
    clientsApi.getClient(id).then((res) => setState({ value: res.data.data })).catch((err) => setState((old) => ({ value: old.value, error: errorMessage(err) })))
  }, [id])
  useEffect(() => {
    load()
    clientsApi.listMembers().then((res) => setMembers(res.data.data.members)).catch(() => {})
    clientsApi.listFields().then((res) => setFields(res.data.data.fields)).catch(() => {})
  }, [load])

  const profile = state.value
  const client = profile?.client
  // Deals and invoices carry money, which the user role never sees (the server strips it too).
  const tabs = profile?.seesMoney
    ? ["overview", "contacts", "activity", "tasks", "projects", "deals", "invoices", "files", "events", "settings"]
    : ["overview", "contacts", "activity", "tasks", "projects", "files", "events", "settings"]
  const tab = tabs.includes(params.get("tab")) ? params.get("tab") : "overview"
  const chooseTab = (next) => setParams({ tab: next }, { replace: true })

  async function setPref(name) {
    setPrefBusy(true)
    try {
      const { data } = await clientsApi.setClientPrefs(client._id, { [name]: !client[name] })
      setState((old) => ({ ...old, value: { ...old.value, client: { ...old.value.client, ...data.data } } }))
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPrefBusy(false)
    }
  }

  const askTrash = () => setConfirm({
    title: `Move “${client.name}” to the trash?`,
    description: "It stays in the trash for 30 days, and you can restore it until then. Its projects keep the client’s name.",
    action: "Move to trash", destructive: true,
    onConfirm: async () => {
      try {
        await clientsApi.trashClient(client._id)
        toast.success(`“${client.name}” moved to the trash`)
        navigate("/clients")
      } catch (err) {
        toast.error(errorMessage(err))
      }
    },
  })

  const common = { client, canEdit: profile?.canEdit, members, onChanged: load }
  return (
    <div className="flex w-full min-w-0 flex-col p-4">
      <Breadcrumb className="mb-3">
        <BreadcrumbList>
          <BreadcrumbItem><BreadcrumbLink asChild><Link to="/clients">Clients</Link></BreadcrumbLink></BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem><BreadcrumbPage>{client?.name || "Client"}</BreadcrumbPage></BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      {state.error && !client && <ErrorNotice message={state.error} />}
      {state.error && client && <div className="mb-3"><ErrorNotice message={state.error} /></div>}
      {!profile && !state.error && <Loading />}
      {client && (
        <>
          <PageHeader
            title={(
              <span className="flex flex-wrap items-center gap-2">
                <ClientAvatar client={client} className="size-8" />
                <span className="max-w-full wrap-break-word">{client.name}</span>
                <StatusBadge value={client.status} />
                <TierBadge value={client.tier} />
              </span>
            )}
            description={[client.industry, client.ownerName && `Owner ${client.ownerName}`, client.teamName && `Team ${client.teamName}`].filter(Boolean).join(" · ") || "Client profile"}
          >
            <Button variant="outline" size="icon" aria-label={client.starred ? "Remove star" : "Star this client"} aria-pressed={client.starred} disabled={prefBusy} onClick={() => setPref("starred")}>
              <Star className={client.starred ? "fill-amber-400 text-amber-500" : ""} />
            </Button>
            <Button variant="outline" size="icon" aria-label={client.pinned ? "Unpin client" : "Pin this client"} aria-pressed={client.pinned} disabled={prefBusy} onClick={() => setPref("pinned")}>
              <Pin className={client.pinned ? "fill-current" : ""} />
            </Button>
            {profile.canEdit && <Button variant="outline" onClick={() => setForm(true)}><Pencil data-icon="inline-start" /> Edit</Button>}
            {profile.canEdit && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="More actions"><MoreHorizontal /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {isAdmin(user) && <DropdownMenuItem onSelect={() => setMerging(true)}><GitMerge aria-hidden="true" /> Merge into another client</DropdownMenuItem>}
                  {isAdmin(user) && <DropdownMenuSeparator />}
                  <DropdownMenuItem variant="destructive" onSelect={askTrash}><Trash2 aria-hidden="true" /> Move to trash</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </PageHeader>
          <Tabs value={tab} onValueChange={chooseTab}>
            <div className="no-scrollbar overflow-x-auto border-b">
              <TabsList variant="line" aria-label="Client sections">
                {tabs.map((key) => <TabsTrigger key={key} value={key} className="px-3">{label(key)}</TabsTrigger>)}
              </TabsList>
            </div>
            <TabsContent value="overview"><ClientOverview client={client} profile={profile} onOpenTab={chooseTab} /></TabsContent>
            <TabsContent value="contacts"><ClientContacts {...common} /></TabsContent>
            {profile.seesMoney && <TabsContent value="deals"><ClientDeals {...common} /></TabsContent>}
            {profile.seesMoney && <TabsContent value="invoices"><ClientInvoices {...common} /></TabsContent>}
            <TabsContent value="activity"><ClientActivity {...common} /></TabsContent>
            <TabsContent value="tasks"><ClientTasks {...common} /></TabsContent>
            <TabsContent value="projects"><ClientProjects {...common} /></TabsContent>
            <TabsContent value="files"><ClientFiles {...common} /></TabsContent>
            <TabsContent value="events"><ClientEvents {...common} /></TabsContent>
            <TabsContent value="settings">
              <ClientSettings client={client} fields={fields} canEdit={profile.canEdit} isAdmin={isAdmin(user)} onSaved={load} onFieldsChanged={(next) => { setFields(next); load() }} />
            </TabsContent>
          </Tabs>
          {merging && <MergeDialog client={client} onClose={() => setMerging(false)} onMerged={(survivor) => navigate(`/clients/${survivor._id}`)} />}
          {form && <ClientForm client={client} fields={fields} members={members} onClose={() => setForm(false)} onSaved={load} />}
        </>
      )}
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
