import { useCallback, useEffect, useMemo, useState } from 'react';
import { createColumnHelper } from '@tanstack/react-table';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowRight, Building2, GitBranch, Layers3, LayoutGrid, List, Mail, MoreHorizontal, Pencil, Pin, PinOff, Plus, Star, StarOff, Trash2, Users, UsersRound } from 'lucide-react';
import { toast } from 'sonner';
import { changeTeams, readTeamDirectory, teamError, teamPath } from '@/api/teams.api';
import { PageHeader } from '@/components/admin/shared';
import { DataTable } from '@/components/data-table/data-table';
import { selectColumn, SortableHeader } from '@/components/data-table/columns';
import { SelectFilter } from '@/components/data-table/filters';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useAuth } from '@/hooks/useAuth';
import { ActionDialog, Empty, ErrorNotice, Load, Pages, Panel, Status, TeamAvatar, dateTime, formatDate, label, options, useTeamData } from '@/components/teams/shared';
import { TeamMembers } from '@/components/teams/TeamMembers';
import { useDrillMiss } from '@/components/reports/useDrill';
import { TeamWork } from '@/components/teams/TeamWork';
import { TeamCollaboration } from '@/components/teams/TeamCollaboration';
import { TeamActivity, TeamOverview, TeamSettings } from '@/components/teams/TeamSettings';

const kinds = options(['department', 'team']);
const statuses = options(['active', 'inactive', 'archived']);
const visibilityOptions = options(['public', 'restricted', 'private']);
const scopeNames = { public: 'Public to workspace', restricted: 'Membership by approval', private: 'Private' };
const linkButton = (to, content, variant = 'outline') => <Button asChild variant={variant}><Link to={to}>{content}</Link></Button>;
const directoryViews = [
  { key: '', title: 'All teams', icon: UsersRound },
  { key: 'pinned', title: 'Pinned', icon: Pin },
  { key: 'favorites', title: 'Starred', icon: Star },
  { key: 'trash', title: 'Trash', icon: Trash2 },
  { key: 'organization', title: 'Organization', icon: GitBranch },
];

export function profileAction({ team, parent, onSuccess }) {
  return {
    title: team ? 'Edit team profile' : 'Create a team',
    description: 'Set the team’s identity, visibility, and place in the organization.',
    submit: team ? 'Save profile' : 'Create team',
    method: team ? 'patch' : 'post', path: team ? teamPath(team._id) : '',
    values: {
      name: team?.name || '', description: team?.description || '', category: team?.category || '', color: team?.color || '#6366f1',
      imageUrl: team?.imageUrl || '', kind: team?.kind || 'team', visibility: team?.visibility || 'restricted',
      parent: parent ? { value: parent._id, label: parent.name } : null,
    },
    fields: [
      { name: 'name', label: 'Name', required: true, maxLength: 100 },
      { name: 'kind', label: 'Organization type', options: kinds },
      { name: 'description', label: 'Description', type: 'textarea', wide: true, maxLength: 1600 },
      { name: 'category', label: 'Category', maxLength: 80 },
      { name: 'visibility', label: 'Visibility', options: Object.entries(scopeNames).map(([value, label]) => ({ value, label })) },
      { name: 'color', label: 'Team color', type: 'color' },
      { name: 'imageUrl', label: 'Profile image URL', type: 'url', maxLength: 2000 },
      { name: 'parent', label: 'Parent team or department', wide: true, picker: { path: '/organization/options', params: { purpose: 'profile' } },
        hint: 'Choose a team you can manage. Clear the selection to make this a top-level team.' },
    ],
    payload: ({ parent, ...values }) => ({
      ...values,
      ...(!team || (parent?.value || null) !== team.parentId ? { parentId: parent?.value || null } : {}),
      ...(team && { revision: team.revision }),
    }),
    onSuccess,
  };
}

function Metric({ title, value, icon: Icon }) {
  return <Card className="@container/card py-3">
    <CardHeader className="px-3">
      <CardDescription>{title}</CardDescription>
      <CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">{value}</CardTitle>
      <CardAction><Badge variant="outline" className="px-1.5 text-muted-foreground"><Icon aria-hidden="true" /></Badge></CardAction>
    </CardHeader>
  </Card>;
}

function TeamActions({ team, busy, onPreference }) {
  if (team.deletedAt) return null;
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${team.name}`} disabled={busy}>
        <MoreHorizontal aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem onSelect={() => onPreference(team, 'favorite')}>
        {team.favorite ? <StarOff aria-hidden="true" /> : <Star aria-hidden="true" />} {team.favorite ? 'Remove star' : 'Star'}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onPreference(team, 'pinned')}>
        {team.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />} {team.pinned ? 'Unpin team' : 'Pin team'}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function TeamName({ team }) {
  return <Link to={`/teams/${team._id}`} className="inline-flex max-w-full items-center gap-2.5 rounded-sm font-medium hover:underline focus-visible:outline-ring">
    <TeamAvatar team={team} className="size-8" />
    <span className="min-w-0 truncate">{team.name}</span>
    {team.favorite && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-500" aria-label="Starred" />}
    {team.pinned && <Pin className="size-3.5 shrink-0 text-muted-foreground" aria-label="Pinned" />}
  </Link>;
}

function TeamCard({ team, ...actions }) {
  return <Card size="sm">
    <CardHeader>
      <CardTitle><TeamName team={team} /></CardTitle>
      <CardAction><TeamActions team={team} {...actions} /></CardAction>
      <CardDescription className="flex flex-wrap items-center gap-2">
        <Status value={team.deletedAt ? 'trashed' : team.status} />
        <span>{[label(team.kind), team.category, label(team.visibility)].filter(Boolean).join(' · ')}</span>
      </CardDescription>
      {team.description && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{team.description}</p>}
    </CardHeader>
  </Card>;
}

const columnHelper = createColumnHelper();
const columnLabels = { name: 'Team', kind: 'Type', category: 'Category', visibility: 'Visibility', status: 'Status', updatedAt: 'Updated', description: 'Description' };
const groupOptions = [
  { value: 'category', label: 'Group by category' },
  { value: 'kind', label: 'Group by type' },
  { value: 'status', label: 'Group by status' },
];

function TeamsDataTable({ teams, categories, view, show, busy, onPreference, initialSort, initialGroup }) {
  const columns = useMemo(() => {
    const textColumn = (id, size, cell, filterFn = 'equalsString') => columnHelper.accessor(id, {
      size, sortFn: 'text', filterFn,
      header: ({ column }) => <SortableHeader column={column} label={columnLabels[id]} />,
      cell,
    });
    return columnHelper.columns([
      selectColumn(columnHelper, { allLabel: 'Select all teams on this page', rowLabel: (team) => `Select ${team.name}` }),
      textColumn('name', 260, ({ row }) => <TeamName team={row.original} />, 'includesString'),
      textColumn('kind', 115, ({ getValue }) => label(getValue())),
      textColumn('category', 150, ({ getValue }) => getValue() || '—'),
      textColumn('visibility', 125, ({ getValue }) => <Badge variant="outline">{label(getValue())}</Badge>),
      textColumn('status', 120, ({ row, getValue }) => <Status value={row.original.deletedAt ? 'trashed' : getValue()} />),
      textColumn('updatedAt', 130, ({ getValue }) => <span className="tabular-nums">{formatDate(getValue())}</span>, 'includesString'),
      textColumn('description', 240, ({ getValue }) => <span className="block truncate">{getValue()}</span>, 'includesString'),
      columnHelper.display({
        id: 'actions', size: 48, enableCellSelection: false, enableHiding: false, enableResizing: false,
        header: () => <span className="sr-only">Team actions</span>,
        cell: ({ row }) => row.getIsGrouped() ? null : <TeamActions team={row.original} busy={busy} onPreference={onPreference} />,
      }),
    ]);
  }, [busy, onPreference]);
  const emptyMessages = {
    favorites: 'Nothing starred yet. Star teams you use often to find them here.',
    pinned: 'Pin teams from their actions menu.',
    trash: 'The team trash is empty.',
  };

  return <DataTable
    data={teams}
    columns={columns}
    columnLabels={columnLabels}
    defaultManagedColumn="name"
    exportFileName="teams.csv"
    groupOptions={groupOptions}
    searchPlaceholder="Search teams..."
    emptyMessage={!teams.length && emptyMessages[show] ? emptyMessages[show] : 'No teams match the current filters.'}
    initialState={{
      sorting: [{ id: initialSort === 'updated' ? 'updatedAt' : 'name', desc: ['updated', 'reverse'].includes(initialSort) }],
      columnPinning: { start: ['select', 'name'] },
      columnVisibility: { description: false },
      ...(initialGroup === 'category' && { grouping: ['category'], expanded: true }),
    }}
    storageKey="teams"
    syncUrl
    layout={view === 'grid' ? 'grid' : 'table'}
    renderGrid={(rows) => rows.length ? (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {rows.map(({ original: team }) => <TeamCard key={team._id} team={team} busy={busy} onPreference={onPreference} />)}
      </div>
    ) : <div className="rounded-lg border"><Empty title={!teams.length && emptyMessages[show] ? emptyMessages[show] : 'No teams match the current filters.'} /></div>}
    filters={(table) => <>
      <SelectFilter table={table} columnId="status" options={statuses} allLabel="All statuses" />
      <SelectFilter table={table} columnId="kind" options={kinds} allLabel="All types" />
      <SelectFilter table={table} columnId="category" options={categories} allLabel="All categories" />
      <SelectFilter table={table} columnId="visibility" options={visibilityOptions} allLabel="All visibility levels" />
    </>}
  />;
}

function Organization({ version }) {
  const [page, setPage] = useState(1);
  const result = useTeamData('/organization', { page, limit: 40 }, version);
  return <Load result={result}>{(data) => {
    const visible = new Set(data.items.map((team) => team._id));
    const byParent = new Map();
    for (const team of data.items) {
      const parent = visible.has(team.parentId) ? team.parentId : null;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(team);
    }
    const branch = (parent, depth = 0) => <ul className={depth ? 'ml-3 border-l pl-2 sm:ml-5 sm:pl-4' : 'space-y-1'}>{(byParent.get(parent) || []).map((team) => (
      <li key={team._id}>
        <Link to={`/teams/${team._id}`} className="flex flex-wrap items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted">
          {team.kind === 'department' ? <Building2 className="size-4" aria-hidden="true" /> : <GitBranch className="size-4" aria-hidden="true" />}
          <span className="min-w-0 break-words font-medium">{team.name}</span><Status value={team.status} />
          {depth === 0 && team.parentName && <span className="text-xs text-muted-foreground">under {team.parentName}</span>}
        </Link>
        {byParent.has(team._id) && branch(team._id, depth + 1)}
      </li>
    ))}</ul>;
    return <Panel title="Organization chart">
      {data.items.length ? branch(null) : <Empty title="No teams in the organization yet" />}
      <Pages data={data} name="teams and departments" onPage={setPage} />
    </Panel>;
  }}</Load>;
}

function TeamDirectory() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  useDrillMiss('teams');
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [directories, setDirectories] = useState({});
  const view = ['grid', 'list', 'organization'].includes(params.get('view')) ? params.get('view') : 'list';
  const show = params.get('show') || '';
  const directoryKey = show === 'trash' ? 'trash' : 'active';
  const directory = directories[directoryKey] || {};
  const metrics = useTeamData('', { limit: 1 }, version, directoryKey === 'trash' && !directories.active?.value);
  const totals = directories.active?.value ?? metrics.value;
  useEffect(() => {
    const controller = new AbortController();
    readTeamDirectory(directoryKey === 'trash', controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setDirectories((current) => ({ ...current, [directoryKey]: { value } }));
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setDirectories((current) => ({
          ...current, [directoryKey]: { ...current[directoryKey], error: teamError(failure) },
        }));
      });
    return () => controller.abort();
  }, [directoryKey, version]);

  const teams = useMemo(() => {
    const rows = directory.value?.items || [];
    if (show === 'pinned') return rows.filter((team) => team.pinned);
    if (show === 'favorites') return rows.filter((team) => team.favorite);
    return rows;
  }, [directory.value, show]);
  const categories = (directory.value?.categories || []).map((value) => ({ value, label: value }));
  const refresh = () => setVersion((v) => v + 1);
  function setLayout(value) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set('view', value);
      next.delete('page');
      return next;
    }, { replace: true });
  }
  function openView(key) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('page');
      if (key === 'organization') {
        next.set('view', 'organization');
        next.delete('show');
      } else {
        if (next.get('view') === 'organization') next.delete('view');
        if (key) next.set('show', key);
        else next.delete('show');
      }
      return next;
    }, { replace: true });
  }
  const preference = useCallback(async (team, key) => {
    setBusy(team._id);
    setError(null);
    try {
      const { prefs } = await changeTeams('patch', teamPath(team._id, 'preferences'), { [key]: !team[key] });
      setDirectories((current) => {
        if (!current.active?.value) return current;
        const items = current.active.value.items.map((row) => row._id === team._id
          ? { ...row, favorite: prefs.favorite, pinned: prefs.pinned }
          : row);
        return { ...current, active: { ...current.active, value: { ...current.active.value, items } } };
      });
      toast.success(key === 'favorite' ? (prefs.favorite ? `“${team.name}” starred` : `Star removed from “${team.name}”`)
        : (prefs.pinned ? 'Team pinned' : 'Team unpinned'));
    } catch (err) {
      setError(teamError(err));
    } finally { setBusy(null); }
  }, []);
  return <div className="flex w-full min-w-0 flex-col p-4">
    <PageHeader title="Teams" description="Manage your teams, find people, and see how work is progressing.">
      {linkButton('/teams/invitations', <><Mail data-icon="inline-start" /> Invitations</>)}
      {(totals?.canCreate || directory.value?.canCreate) && <Button onClick={() => setDialog(profileAction({
        onSuccess: ({ id }) => navigate(`/teams/${id}`),
      }))}><Plus data-icon="inline-start" /> New team</Button>}
    </PageHeader>
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Metric title="Visible teams" value={totals ? Object.values(totals.counts).reduce((sum, count) => sum + count, 0) : '—'} icon={Layers3} />
      <Metric title="Active teams" value={totals ? totals.counts.active || 0 : '—'} icon={Building2} />
      <Metric title="Inactive teams" value={totals ? totals.counts.inactive || 0 : '—'} icon={GitBranch} />
      <Metric title="Visible members" value={totals?.people ?? '—'} icon={Users} />
    </div>
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <nav aria-label="Team views" className="flex flex-wrap gap-1">
        {directoryViews.map(({ key, title, icon: Icon }) => {
          const active = (view === 'organization' ? view : show) === key;
          return <Button key={key} variant={active ? 'secondary' : 'ghost'} size="sm"
            aria-current={active ? 'page' : undefined} onClick={() => openView(key)}>
            <Icon data-icon="inline-start" /> {title}
          </Button>
        })}
      </nav>
      {view !== 'organization' && <ToggleGroup type="single" variant="outline" size="sm" value={view}
        onValueChange={(value) => value && setLayout(value)} aria-label="Team layout" className="ml-auto">
        <ToggleGroupItem value="list" aria-label="List"><List /></ToggleGroupItem>
        <ToggleGroupItem value="grid" aria-label="Cards"><LayoutGrid /></ToggleGroupItem>
      </ToggleGroup>}
    </div>
    {error && <div className="mb-3"><ErrorNotice message={error} /></div>}
    {directory.value && directory.error && <div className="mb-3"><ErrorNotice message={directory.error} /></div>}
    {view === 'organization' ? <Organization version={version} /> : <Load result={directory.value ? { value: directory.value } : directory}>
      {() => <TeamsDataTable key={show} teams={teams} categories={categories} view={view} show={show}
        busy={Boolean(busy)} onPreference={preference} initialSort={params.get('sort')} initialGroup={params.get('group')} />}
    </Load>}
    {dialog && <ActionDialog action={dialog} onClose={() => setDialog(null)} onChanged={refresh} />}
  </div>;
}

function TeamInbox() {
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState(null);
  const inbox = useTeamData('/invitations', { page }, version);
  return <div className="flex w-full min-w-0 flex-col p-4">
    <TeamBreadcrumb current="Invitations and requests" />
    <PageHeader title="Invitations and requests" description="Review your team invitations and follow the status of your membership requests." />
    <Load result={inbox}>{(data) => <div className="overflow-hidden rounded-xl border bg-card">
      {!data.items.length && <Empty title="No invitations or requests" icon={Mail} />}
      {data.items.length > 0 && <Table>
        <caption className="sr-only">Team invitations and requests</caption>
        <TableHeader className="bg-muted/50"><TableRow>
          <TableHead scope="col" className="pl-4">Team</TableHead>
          <TableHead scope="col">Type</TableHead>
          <TableHead scope="col">Expires</TableHead>
          <TableHead scope="col">Status</TableHead>
          <TableHead scope="col" className="pr-4 text-right">Actions</TableHead>
        </TableRow></TableHeader>
        <TableBody>{data.items.map((item) => <TableRow key={item._id}>
          <TableCell className="min-w-40 max-w-sm pl-4 whitespace-normal">
            <span className="font-medium">{item.teamName || 'Team'}</span>
            {item.note && <p className="mt-0.5 wrap-break-word text-xs text-muted-foreground">{item.note}</p>}
          </TableCell>
          <TableCell>{label(item.kind)}</TableCell>
          <TableCell className="text-muted-foreground">{dateTime(item.expiresAt)}</TableCell>
          <TableCell><Status value={item.status} /></TableCell>
          <TableCell className="pr-4"><div className="flex justify-end gap-2">
            {item.status === 'pending' && item.available && (item.kind === 'invitation' ? (item.open ? ['accept', 'decline'] : ['decline']) : ['revoke']).map((action) => (
              <Button key={action} variant={action === 'accept' ? 'default' : 'outline'} size="sm" onClick={() => setDialog({
                title: `${label(action === 'revoke' ? 'withdraw' : action)} ${item.kind}?`,
                path: teamPath(item.teamId, `admissions/${item._id}`), values: { action },
              })}>{label(action === 'revoke' ? 'withdraw' : action)}</Button>
            ))}
          </div></TableCell>
        </TableRow>)}</TableBody>
      </Table>}
      <Pages data={data} name="requests" onPage={setPage} />
    </div>}</Load>
    {dialog && <ActionDialog action={dialog} onClose={() => setDialog(null)} onChanged={() => setVersion((v) => v + 1)} />}
  </div>;
}

function TeamBreadcrumb({ current, parent }) {
  return <Breadcrumb className="mb-3">
    <BreadcrumbList>
      <BreadcrumbItem><BreadcrumbLink asChild><Link to="/teams">Teams</Link></BreadcrumbLink></BreadcrumbItem>
      {parent && <>
        <BreadcrumbSeparator />
        <BreadcrumbItem><BreadcrumbLink asChild><Link to={`/teams/${parent._id}`}>{parent.name}</Link></BreadcrumbLink></BreadcrumbItem>
      </>}
      <BreadcrumbSeparator />
      <BreadcrumbItem><BreadcrumbPage>{current}</BreadcrumbPage></BreadcrumbItem>
    </BreadcrumbList>
  </Breadcrumb>;
}

function TeamProfile({ id }) {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [version, setVersion] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [preferenceBusy, setPreferenceBusy] = useState(false);
  const [savedPrefs, setSavedPrefs] = useState(null);
  const result = useTeamData(teamPath(id), undefined, version);
  const refresh = () => setVersion((v) => v + 1);
  const chooseTab = (tab) => setParams({ tab }, { replace: true });
  const run = async (method, resource, values) => {
    try {
      await changeTeams(method, teamPath(id, resource), values);
      refresh();
    } catch (error) { toast.error(teamError(error)); }
  };
  const setPreference = async (key, value) => {
    setPreferenceBusy(true);
    try {
      const { prefs } = await changeTeams('patch', teamPath(id, 'preferences'), { [key]: value });
      setSavedPrefs({ favorite: prefs.favorite, pinned: prefs.pinned });
      refresh();
    } catch (error) {
      toast.error(teamError(error));
    } finally {
      setPreferenceBusy(false);
    }
  };
  return <div className="flex w-full min-w-0 flex-col p-4">
    <Load result={result}>{(profile) => {
      const { team, access, parent, admission } = profile;
      const prefs = { ...profile.prefs, ...savedPrefs };
      const tabs = ['overview', ...(access.internal && !team.deletedAt ? [
        ...(access.viewMembers ? ['members'] : []), ...(access.viewWork ? ['work'] : []),
        ...(access.viewCollaboration || access.viewResources ? ['collaboration'] : []),
        ...(access.reportRead ? ['reports'] : []), 'activity',
      ] : []), ...(access.internal ? ['settings'] : [])];
      const tab = tabs.includes(params.get('tab')) ? params.get('tab') : 'overview';
      const common = { id, profile, version, setDialog, chooseTab, run, user };
      const enrollment = (isJoin) => setDialog({
        title: isJoin ? `Join ${team.name}?` : 'Request membership',
        description: isJoin ? 'Joining gives you access to team work and collaboration.' : 'The team will review your request.',
        submit: isJoin ? 'Join team' : 'Send request', path: teamPath(id, 'enroll'),
        fields: isJoin ? [] : [{ name: 'note', label: 'Message to the team', type: 'textarea', wide: true, maxLength: 500 }],
      });
      return <>
        <div data-team-controls>
          <TeamBreadcrumb current={team.name} parent={parent} />
          <PageHeader title={<span className="flex flex-wrap items-center gap-2">
            <TeamAvatar team={team} className="size-8" />
            <span className="max-w-full wrap-break-word">{team.name}</span>
            <Status value={team.deletedAt ? 'trashed' : team.status} />
          </span>} description={[label(team.kind), team.category, scopeNames[team.visibility]].filter(Boolean).join(' · ')}>
              {!team.deletedAt && <Button variant="outline" size="icon" aria-label={prefs.favorite ? 'Remove star' : 'Star this team'}
                disabled={preferenceBusy} aria-pressed={prefs.favorite} onClick={() => setPreference('favorite', !prefs.favorite)}>
                <Star className={prefs.favorite ? 'fill-amber-400 text-amber-500' : ''} />
              </Button>}
              {!team.deletedAt && <Button variant="outline" size="icon" aria-label={prefs.pinned ? 'Unpin team' : 'Pin this team'}
                disabled={preferenceBusy} aria-pressed={prefs.pinned} onClick={() => setPreference('pinned', !prefs.pinned)}>
                <Pin className={prefs.pinned ? 'fill-current' : ''} />
              </Button>}
              {access.profile && <Button variant="outline" onClick={() => setDialog(profileAction({ team, parent }))}>
                <Pencil data-icon="inline-start" /> Edit profile
              </Button>}
              {admission ? linkButton('/teams/invitations', <>Pending {admission.kind} <ArrowRight aria-hidden="true" /></>)
                : (access.join || access.request) && <Button onClick={() => enrollment(access.join)}>{access.join ? 'Join team' : 'Request to join'}</Button>}
          </PageHeader>
        </div>
        <Tabs value={tab} onValueChange={chooseTab}>
          <div data-team-controls className="no-scrollbar overflow-x-auto border-b"><TabsList variant="line" aria-label="Team sections">
            {tabs.map((key) => <TabsTrigger key={key} value={key} className="px-3">{label(key)}</TabsTrigger>)}
          </TabsList></div>
          <TabsContent value="overview"><TeamOverview {...common} /></TabsContent>
          {access.internal && <>
            <TabsContent value="members"><TeamMembers {...common} /></TabsContent>
            <TabsContent value="work"><TeamWork {...common} /></TabsContent>
            <TabsContent value="collaboration"><TeamCollaboration key={params.get('post') || 'feed'} {...common} postId={params.get('post')} /></TabsContent>
            <TabsContent value="reports"><TeamOverview {...common} reporting /></TabsContent>
            <TabsContent value="activity"><TeamActivity {...common} /></TabsContent>
            <TabsContent value="settings"><TeamSettings {...common} /></TabsContent>
          </>}
        </Tabs>
      </>;
    }}</Load>
    {dialog && <ActionDialog action={dialog} onClose={() => setDialog(null)} onChanged={refresh} />}
  </div>;
}

export default function Teams() {
  const { teamId } = useParams();
  if (teamId) return <TeamProfile key={teamId} id={teamId} />;
  return <TeamDirectory />;
}

export { TeamInbox };
