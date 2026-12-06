import { useState } from 'react';
import { Mail, MoreHorizontal, Pencil, UserPlus } from 'lucide-react';
import { teamPath } from '@/api/teams.api';
import { initials, useDebounced } from '@/components/admin/shared';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Empty, Load, Pages, Panel, SearchBox, SelectFilter, Status, dateTime, label, options, toLocalInput, toTimestamp, useTeamData } from './shared';

const memberKinds = options(['regular', 'temporary', 'guest', 'external']);
const availabilities = options(['available', 'limited', 'unavailable']);
export const permissionNames = {
  viewMembers: 'View roster and member profiles', viewWork: 'View tasks and goals',
  viewCollaboration: 'View posts and discussions', viewResources: 'View links and team meetings',
  profile: 'Edit team profile', members: 'Manage members', approve: 'Approve requests', collaborate: 'Write discussions and notes',
  announce: 'Publish announcements', moderate: 'Moderate and pin posts', work: 'Manage work', assign: 'Assign work',
  resources: 'Manage linked resources and meetings', reports: 'View performance reports', audit: 'View administrative audit history',
};

export function PermissionFields({ permissions, values, setValues, policy = false }) {
  function set(permission, choice) {
    setValues((old) => {
      const next = { ...old, allow: (old.allow || []).filter((p) => p !== permission), deny: (old.deny || []).filter((p) => p !== permission) };
      if (choice !== 'inherit') next[choice].push(permission);
      return next;
    });
  }
  return <fieldset className="grid gap-2 rounded-lg border p-3 sm:col-span-2 sm:grid-cols-2">
    <legend className="px-1 text-sm font-medium">{policy ? 'Team defaults' : 'Individual overrides'}</legend>
    <p className="text-xs text-muted-foreground sm:col-span-2">A denial overrides a grant. Team owners and workspace administrators retain control.</p>
    {permissions.map((permission) => <label key={permission} className="flex items-center justify-between gap-1 text-xs">
      {permissionNames[permission]}
      <SelectFilter name={permissionNames[permission]} value={values.deny?.includes(permission) ? 'deny' : values.allow?.includes(permission) ? 'allow' : 'inherit'}
        onChange={(value) => set(permission, value)} items={options(['inherit', 'allow', 'deny'])} />
    </label>)}
  </fieldset>;
}

export const memberPicker = (id, multiple = false) => ({
  path: teamPath(id, 'members'), multiple,
  map: (member) => member.profile?.isActive ? { value: member.userId, label: member.profile.name } : {},
});

function memberFields(roles, includeAvailability = false) {
  return [
    { name: 'kind', label: 'Membership type', options: memberKinds },
    { name: 'role', label: 'Role', options: (values) => roles.filter((role) => !['guest', 'external'].includes(values.kind) || ['member', 'guest'].includes(role.value)) },
    { name: 'expiresAt', label: 'Expires at', type: 'datetime-local', hint: 'Required for temporary members.' },
    ...(includeAvailability ? [{ name: 'availability', label: 'Availability', options: availabilities }] : []),
    { name: 'responsibilities', label: 'Responsibilities', type: 'textarea', wide: true, maxLength: 500 },
  ];
}

function Admissions({ id, version, access, setDialog }) {
  const [page, setPage] = useState(1);
  const result = useTeamData(teamPath(id, 'admissions'), { page }, version);
  return <Panel title="Invitations and membership requests">
    <Load result={result}>{(data) => <>
      {!data.items.length && <Empty title="No invitations or requests" icon={Mail} />}
      <ul className="divide-y">
        {data.items.map((item) => <li key={item._id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div><p className="text-sm font-medium">{item.profile?.name || 'Unavailable account'}</p>
            <p className="text-xs text-muted-foreground">{label(item.kind)} · Expires {dateTime(item.expiresAt)}</p>
            {item.note && <p className="break-words text-sm">{item.note}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Status value={item.status} />
            {item.status === 'pending' && ((item.kind === 'request' && access.approve ? ['accept', 'decline'] : (item.kind === 'invitation' && access.members ? ['revoke'] : [])).map((action) => (
              <Button key={action} size="sm" variant="outline" onClick={() => setDialog({
                title: `${label(action === 'accept' ? 'approve' : action)} ${item.kind}?`,
                path: teamPath(id, `admissions/${item._id}`), values: { action },
              })}>{label(action === 'accept' ? 'approve' : action)}</Button>
            )))}
          </div>
        </li>)}
      </ul>
      <Pages data={data} onPage={setPage} name="admissions" />
    </>}</Load>
  </Panel>;
}

export function TeamMembers({ id, profile, version, setDialog, user }) {
  const { access, roles, team } = profile;
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [history, setHistory] = useState(false);
  const [selected, setSelected] = useState([]);
  const q = useDebounced(query);
  const list = useTeamData(teamPath(id, 'members'), { page, q, history, role: roleFilter || undefined }, version);
  const roleOptions = roles.map((r) => ({ value: r.key, label: r.name }));
  const manageableRoles = access.govern ? roleOptions : roleOptions.filter((r) => ['member', 'guest'].includes(r.value));
  const editable = team.status !== 'archived';

  function add(invite) {
    setDialog({
      title: invite ? 'Invite team members' : 'Add team members',
      description: 'Select up to 25 active workspace accounts. Guest and external collaborators can be assigned a limited team role.',
      submit: invite ? 'Send invitations' : 'Add people', path: teamPath(id, 'members'),
      values: { kind: 'regular', role: 'member', days: 7 },
      fields: [
        { name: 'people', label: 'People', wide: true, picker: { path: teamPath(id, 'people'), multiple: true,
          map: (p) => ({ value: p._id, label: `${p.name} · ${p.email}` }) } },
        ...memberFields(manageableRoles),
        ...(invite ? [
          { name: 'days', label: 'Invitation valid for (days)', type: 'number', min: 1, max: 30, required: true },
          { name: 'note', label: 'Invitation message', type: 'textarea', wide: true, maxLength: 500 },
        ] : []),
      ],
      payload: ({ people, expiresAt, ...fields }) => {
        if (!people?.length) throw new Error('Choose at least one person.');
        return { ...fields, userIds: people.map((p) => p.value), expiresAt: toTimestamp(expiresAt), invite };
      },
    });
  }

  function edit(member) {
    const { role, kind, responsibilities, availability, allow, deny } = member;
    setDialog({
      title: `Edit ${member.profile?.name || 'membership'}`, path: teamPath(id, `members/${member.userId}`), method: 'patch',
      values: { role, kind, responsibilities, availability, expiresAt: toLocalInput(member.expiresAt), ...access.govern && { allow, deny } },
      fields: memberFields(manageableRoles, true),
      render: access.govern ? (values, setValues) => <PermissionFields permissions={profile.policy.permissions} values={values} setValues={setValues} /> : null,
      payload: ({ expiresAt, ...fields }) => ({ ...fields, expiresAt: toTimestamp(expiresAt), revision: member.revision }),
    });
  }

  function depart(ids, destination, self = false) {
    setDialog({
      title: self ? 'Resign from this team?' : destination ? 'Transfer team members' : 'Remove team members?',
      description: destination ? 'Members keep their completed work history. Open work stays with this team and needs a handoff.' : 'Membership history and completed work stay in the team.',
      submit: self ? 'Resign' : destination ? 'Transfer' : 'Remove', danger: true, path: teamPath(id, 'departures'),
      values: { workload: 'keep' },
      fields: [
        ...(destination ? [{ name: 'destination', label: 'Destination team', wide: true,
          picker: { path: '/organization/options', params: { purpose: 'members' } } }] : []),
        { name: 'workload', label: 'Open work', options: [
          { value: 'keep', label: 'Require no open work' }, { value: 'unassign', label: 'Return to team backlog' },
          ...(access.assign ? [{ value: 'reassign', label: 'Reassign to another member' }] : []),
        ] },
        { name: 'replacement', label: 'Replacement', picker: memberPicker(id), when: (v) => v.workload === 'reassign' },
        { name: 'note', label: 'Reason or handoff note', type: 'textarea', wide: true, maxLength: 500 },
      ],
      payload: ({ destination: team, replacement, workload, note }) => {
        if (destination && !team) throw new Error('Choose a destination.');
        if (workload === 'reassign' && !replacement) throw new Error('Choose a replacement.');
        return { userIds: ids, workload, note, destinationId: team?.value, replacementId: workload === 'reassign' ? replacement?.value : undefined };
      },
      onSuccess: () => setSelected([]),
    });
  }

  function bulkRole() {
    const members = (list.value?.items || []).filter((member) => selected.includes(member.userId))
      .map(({ userId, revision }) => ({ userId, revision }));
    setDialog({
      title: 'Change member roles', description: 'The selected active memberships are updated together.',
      method: 'put', path: teamPath(id, 'member-roles'), values: { role: 'member' },
      fields: [{ name: 'role', label: 'New role', options: manageableRoles }],
      payload: ({ role }) => ({ members, role }),
      onSuccess: () => setSelected([]),
    });
  }

  return <div className="space-y-4 pt-2">
    <Panel title="Team roster" actions={<>
      {access.members && <><Button size="sm" variant="outline" onClick={() => add(true)}><Mail aria-hidden="true" /> Invite</Button>
        <Button size="sm" onClick={() => add(false)}><UserPlus aria-hidden="true" /> Add members</Button></>}
    </>}>
      <div className="flex flex-wrap gap-2">
        <SearchBox value={query} onChange={(value) => { setQuery(value); setPage(1); setSelected([]); }} placeholder="Search members" className="w-full sm:w-64" />
        <SelectFilter name="Role" value={roleFilter} onChange={(value) => { setRoleFilter(value); setPage(1); setSelected([]); }}
          items={roleOptions} placeholder="All roles" />
        <Button size="sm" variant="outline" aria-pressed={history} onClick={() => { setHistory(!history); setPage(1); setSelected([]); }}>
          {history ? 'Show current members' : 'Include past members'}
        </Button>
        {access.joined && editable && <Button size="sm" variant="outline" onClick={() => setDialog({
          title: 'Set your availability', path: teamPath(id, `members/${user.id}`), method: 'patch',
          values: { availability: profile.member.availability, revision: profile.member.revision },
          fields: [{ name: 'availability', label: 'Availability', options: availabilities }],
        })}>My availability</Button>}
        {access.joined && !access.owner && <Button size="sm" variant="ghost" onClick={() => depart([user.id], false, true)}>Resign</Button>}
      </div>
      {selected.length > 0 && <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
        <span>{selected.length} selected</span>
        <Button size="sm" variant="outline" onClick={bulkRole}>Change role</Button>
        <Button size="sm" variant="outline" onClick={() => depart(selected, true)}>Transfer</Button>
        <Button size="sm" variant="outline" onClick={() => depart(selected, false)}>Remove</Button>
        <Button size="sm" variant="ghost" onClick={() => setSelected([])}>Clear</Button>
      </div>}
      <Load result={list}>{(data) => <div className="overflow-hidden rounded-lg border">
        {!data.items.length ? <Empty title="No matching members" /> : <Table>
          <caption className="sr-only">Team roster</caption>
          <TableHeader className="bg-muted/50"><TableRow>
            {access.members && <TableHead scope="col" className="w-10 pl-4"><span className="sr-only">Select member</span></TableHead>}
            <TableHead scope="col" className={access.members ? '' : 'pl-4'}>Member</TableHead>
            <TableHead scope="col">Role</TableHead>
            <TableHead scope="col">Availability</TableHead>
            <TableHead scope="col">Joined</TableHead>
            {access.members && <TableHead scope="col" className="w-12"><span className="sr-only">Actions</span></TableHead>}
          </TableRow></TableHeader>
          <TableBody>{data.items.map((member) => {
            const current = !member.leftAt && (!member.expiresAt || +new Date(member.expiresAt) > Date.now());
            const owner = team.ownerId === member.userId;
            const editableMember = member.canManage && !member.leftAt;
            const name = member.profile?.name || 'Deleted account';
            return <TableRow key={member._id} data-state={selected.includes(member.userId) ? 'selected' : undefined}>
              {access.members && <TableCell className="pl-4">{editableMember && <Checkbox
                aria-label={`Select ${member.profile?.name || 'member'}`} checked={selected.includes(member.userId)}
                disabled={selected.length >= 25 && !selected.includes(member.userId)}
                onCheckedChange={(checked) => setSelected((items) => checked ? [...items, member.userId] : items.filter((id) => id !== member.userId))} />}
              </TableCell>}
              <TableCell className={access.members ? 'min-w-44 max-w-sm whitespace-normal' : 'min-w-44 max-w-sm pl-4 whitespace-normal'}>
                <div className="flex items-center gap-2.5">
                  <Avatar className="size-8"><AvatarFallback>{initials(name)}</AvatarFallback></Avatar>
                  <div className="min-w-0">
                    <p className="wrap-break-word font-medium">{name}</p>
                    {member.profile?.email && <a href={`mailto:${member.profile.email}`} className="break-all text-xs text-muted-foreground hover:underline">{member.profile.email}</a>}
                    {member.responsibilities && <p className="mt-0.5 wrap-break-word text-xs text-muted-foreground">{member.responsibilities}</p>}
                  </div>
                </div>
              </TableCell>
              <TableCell><div className="flex flex-wrap items-center gap-1.5">
                <Badge variant={owner ? 'secondary' : 'outline'}>{owner ? 'Owner' : roleOptions.find((r) => r.value === member.role)?.label || label(member.role)}</Badge>
                {member.kind !== 'regular' && <Badge variant="outline">{label(member.kind)}</Badge>}
              </div></TableCell>
              <TableCell><Status value={member.leftAt ? 'former' : !current ? 'expired' : !member.profile?.isActive ? 'inactive account' : member.availability} /></TableCell>
              <TableCell className="text-muted-foreground">
                {dateTime(member.joinedAt)}
                {member.leftAt && <p className="text-xs">Left {dateTime(member.leftAt)}</p>}
                {member.expiresAt && <p className="text-xs">Expires {dateTime(member.expiresAt)}</p>}
              </TableCell>
              {access.members && <TableCell className="pr-3 text-right">{editableMember && <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => edit(member)}><Pencil /> Edit membership</DropdownMenuItem></DropdownMenuContent>
              </DropdownMenu>}</TableCell>}
            </TableRow>;
          })}</TableBody>
        </Table>}
        <Pages data={data} onPage={(page) => { setPage(page); setSelected([]); }} name="members" />
      </div>}</Load>
    </Panel>
    {(access.govern || access.members || access.approve) && <Admissions id={id} version={version} access={access} setDialog={setDialog} />}
  </div>;
}
