import { lazy, Suspense, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, Archive, Download, GitBranch, Printer, ShieldCheck } from 'lucide-react';
import { teamPath } from '@/api/teams.api';
import { fieldClass } from '@/components/admin/shared';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { downloadCsv, toCsv } from '@/lib/csv';
import { memberPicker, PermissionFields, permissionNames } from './TeamMembers';
import { Empty, ErrorNotice, Field, Load, Pages, Panel, Status, dateTime, label, useTeamData } from './shared';
import './report.css';

const TeamCompletionChart = lazy(() => import('./TeamCompletionChart'));

function ActivityEntries({ items }) {
  return <ul className="divide-y">
    {items.map((event) => <li key={event._id} className="py-2">
      <div className="flex flex-wrap justify-between gap-1">
        <p className="text-sm font-medium">{label(event.action.replaceAll('.', ' '))}</p>
        <time className="text-xs text-muted-foreground" dateTime={event.createdAt}>{dateTime(event.createdAt)}</time>
      </div>
      <p className="text-xs text-muted-foreground">{event.actorName || 'Workspace account'}</p>
    </li>)}
  </ul>;
}

export function TeamActivity({ id, profile, version }) {
  const [page, setPage] = useState(1);
  const [audit, setAudit] = useState(false);
  const result = useTeamData(teamPath(id, 'activity'), { page, audit }, version);
  return <Panel className="mt-2" title={audit ? 'Team audit log' : 'Team activity'} actions={profile.access.auditRead && <Button size="sm" variant="outline"
    aria-pressed={audit} onClick={() => { setAudit(!audit); setPage(1); }}>{audit ? 'Show team activity' : 'Show audit log'}</Button>}>
    <Load result={result}>{(data) => <div className="overflow-hidden rounded-lg border">
      {data.items.length ? <Table>
        <caption className="sr-only">{audit ? 'Team audit log' : 'Team activity'}</caption>
        <TableHeader className="bg-muted/50"><TableRow>
          <TableHead scope="col" className="pl-4">Time</TableHead>
          <TableHead scope="col">Person</TableHead>
          <TableHead scope="col" className="w-2/5 pr-4">Activity</TableHead>
        </TableRow></TableHeader>
        <TableBody>{data.items.map((event) => <TableRow key={event._id}>
          <TableCell className="pl-4 text-muted-foreground"><time dateTime={event.createdAt}>{dateTime(event.createdAt)}</time></TableCell>
          <TableCell>{event.actorName || 'Workspace account'}</TableCell>
          <TableCell className="min-w-44 max-w-md pr-4 whitespace-normal">
            <p className="font-medium">{label(event.action.replaceAll('.', ' '))}</p>
            {audit && event.changes && <details className="mt-1 text-xs text-muted-foreground">
              <summary className="cursor-pointer">View changes</summary>
              {event.targetId && <p className="mt-1 break-all">Record {event.targetId}</p>}
              <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap wrap-break-word rounded-md bg-muted p-2">{JSON.stringify(event.changes, null, 2)}</pre>
            </details>}
          </TableCell>
        </TableRow>)}</TableBody>
      </Table> : <Empty title="No activity to display" icon={Activity} />}
      <Pages data={data} onPage={setPage} name="events" />
    </div>}</Load>
  </Panel>;
}

function Summary({ data, access }) {
  const pending = (data.tasks.todo || 0) + (data.tasks.in_progress || 0) + (data.tasks.blocked || 0);
  const projects = data.projects.reduce((summary, row) => {
    if (row._id.completed) summary.completed += row.count;
    else if (row._id.status === 'active') summary.ongoing += row.count;
    return summary;
  }, { completed: 0, ongoing: 0 });
  const rows = [
    ...(access.viewMembers ? [['Current members', data.people]] : []),
    ...(access.viewWork ? [['Pending tasks', pending], ['Overdue tasks', data.overdue],
      ['Completed tasks', data.tasks.completed || 0], ['Blocked tasks', data.tasks.blocked || 0],
      ['Goals and milestones reached', data.goals.reduce((sum, goal) => sum + goal.reached, 0)]] : []),
    ...(access.viewResources ? [['Ongoing projects', projects.ongoing], ['Completed projects', projects.completed]] : []),
  ];
  return <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
    {rows.map(([title, value]) => <div key={title} className="rounded-lg border bg-background p-3">
      <dt className="text-xs text-muted-foreground">{title}</dt><dd className="text-2xl font-semibold tabular-nums">{value}</dd>
    </div>)}
  </dl>;
}

function Report({ report, team }) {
  const [workPage, setWorkPage] = useState(1);
  const [printing, setPrinting] = useState(false);
  const period = report.daily.reduce((sum, row) => sum + row.completed, 0);
  const change = period - report.previous;
  const completionRate = report.cohort.total ? Math.round(report.cohort.completed / report.cohort.total * 100) : null;
  const visibleWork = printing ? report.workload : report.workload.slice((workPage - 1) * 24, workPage * 24);
  function printReport() {
    flushSync(() => setPrinting(true));
    try {
      window.print();
    } finally {
      setPrinting(false);
    }
  }
  function exportCsv() {
    const rows = [
      ['Team', team.name], ['From (UTC)', report.from], ['To (UTC)', report.to],
      ['Tasks completed in range', period], ['Tasks completed in preceding range', report.previous],
      ['Tasks created in range', report.cohort.total], ['Tasks from range completed by period end', report.cohort.completed],
      [], ['Date (UTC)', 'Completed tasks'], ...report.daily.map((row) => [row.date, row.completed]), [],
      ['Member', 'Availability', 'Current open', 'Current blocked', 'Current overdue', 'Completed in range'],
      ...report.workload.map((row) => [row.name, row.availability, row.open, row.blocked, row.overdue, row.completed]),
    ];
    downloadCsv(`team-report-${report.from}-${report.to}.csv`, toCsv(rows));
  }
  return <div data-team-report className="space-y-4">
    <p className="hidden text-lg font-semibold print:block">{team.name} · {report.from} to {report.to}</p>
    <Panel title="Task completion" description="Daily completions in UTC with a comparison to the immediately preceding period."
      actions={<>
        <Button size="sm" variant="outline" onClick={exportCsv}><Download /> CSV</Button>
        <Button size="sm" variant="outline" onClick={printReport}><Printer /> Print / PDF</Button>
      </>}>
      <div className="flex flex-wrap gap-4 text-sm">
        <span><strong>{period}</strong> completed in range</span>
        <span><strong>{change > 0 ? '+' : ''}{change}</strong> versus preceding period</span>
        <span><strong>{completionRate === null ? '—' : `${completionRate}%`}</strong> of tasks created in range completed by period end</span>
      </div>
      <div className="h-60 w-full min-w-0" role="img" aria-label={`${period} tasks completed from ${report.from} through ${report.to}`}>
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading chart…</p>}>
          <TeamCompletionChart daily={report.daily} color={team.color} />
        </Suspense>
      </div>
    </Panel>
    <Panel title="Member workload" description="Open, blocked, and overdue counts reflect current assignments. Completion is attributed to the person who marked the task complete.">
      {visibleWork.length ? <div className="overflow-x-auto">
        <table className="w-full min-w-max text-left text-sm">
          <thead><tr className="border-b text-xs text-muted-foreground">
            {['Member', 'Availability', 'Open', 'Blocked', 'Overdue', 'Completed'].map((column) => <th key={column} scope="col" className="px-2 py-2 font-medium">{column}</th>)}
          </tr></thead>
          <tbody className="divide-y">{visibleWork.map((row) => <tr key={row._id || 'unassigned'}>
            <th scope="row" className="px-2 py-2 font-medium">{row.name}</th>
            <td className="px-2 py-2">{row.availability ? label(row.availability) : '—'}</td>
            {[row.open, row.blocked, row.overdue, row.completed].map((number, index) => <td key={index} className="px-2 py-2 tabular-nums">{number}</td>)}
          </tr>)}</tbody>
        </table>
      </div> : <Empty title="No workload data yet" />}
      <Pages data={{ page: workPage, pages: Math.max(1, Math.ceil(report.workload.length / 24)), total: report.workload.length }}
        name="workload rows" onPage={setWorkPage} />
    </Panel>
  </div>;
}

function OverviewUpdates({ id, version, chooseTab, access }) {
  const recent = useTeamData(teamPath(id, 'activity'), { limit: 5 }, version);
  const announcements = useTeamData(teamPath(id, 'posts'), { kind: 'announcement', limit: 3 }, version, access.viewCollaboration);
  return <div className={`grid gap-4 ${access.viewCollaboration ? 'md:grid-cols-2' : ''}`}>
    <Panel title="Recent activity" actions={<Button size="sm" variant="ghost" onClick={() => chooseTab('activity')}>View activity</Button>}>
      <Load result={recent}>{({ items }) => items.length ? <ActivityEntries items={items} /> : <p className="text-sm text-muted-foreground">No activity yet.</p>}</Load>
    </Panel>
    {access.viewCollaboration && <Panel title="Announcements" actions={<Button size="sm" variant="ghost" onClick={() => chooseTab('collaboration')}>Open feed</Button>}>
      <Load result={announcements}>{({ items }) => items.length ? <ul className="divide-y">
        {items.map((post) => <li key={post._id} className="py-2">
          <Link to={`/teams/${id}?tab=collaboration&post=${post._id}`} className="break-words text-sm font-medium hover:underline">{post.title}</Link>
          <p className="line-clamp-2 break-words text-sm text-muted-foreground">{post.body}</p>
        </li>)}
      </ul> : <p className="text-sm text-muted-foreground">No announcements yet.</p>}</Load>
    </Panel>}
  </div>;
}

export function TeamOverview({ id, profile, version, reporting, chooseTab }) {
  const { team, access, owner, children } = profile;
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [dates, setDates] = useState({});
  const [dateError, setDateError] = useState(null);
  const showSummary = access.viewMembers || access.viewWork || access.viewResources;
  const overview = useTeamData(teamPath(id, 'overview'), { ...dates, snapshot: !reporting }, version, showSummary && !team.deletedAt);
  return <div className="space-y-4 pt-2">
    {!reporting && <Panel title="About this team">
      <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{team.description || 'No description has been added.'}</p>
      {access.internal && <p className="text-sm">Owner <strong>{owner?.name || 'Unavailable account'}</strong>{owner && !owner.isActive && ' · Inactive account'}</p>}
      {children.length > 0 && <div className="flex flex-wrap gap-2">
        {children.map((child) => <Button key={child._id} asChild variant="outline" size="sm"><Link to={`/teams/${child._id}`}><GitBranch /> {child.name}</Link></Button>)}
      </div>}
    </Panel>}
    {team.deletedAt && <p className="text-sm text-muted-foreground">Recover this team from Settings to return it to the directory.</p>}
    {access.internal && !team.deletedAt && <>
      {reporting && <div data-team-controls><Panel title="Reporting period">
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          if ((from && to && from > to) || (from && to && (new Date(to) - new Date(from)) / 86_400_000 >= 366)) {
            setDateError('Choose a reporting period of up to 366 days, with the start on or before the end.');
            return;
          }
          setDateError(null);
          setDates({ from: from || undefined, to: to || undefined });
        }}>
          <Field label="From (UTC)">{(id) => <input id={id} type="date" className={fieldClass} value={from} onChange={(event) => setFrom(event.target.value)} required />}</Field>
          <Field label="To (UTC)">{(id) => <input id={id} type="date" className={fieldClass} value={to} onChange={(event) => setTo(event.target.value)} required />}</Field>
          <Button type="submit">Apply dates</Button>
          <Button type="button" variant="outline" onClick={() => { setFrom(''); setTo(''); setDates({}); setDateError(null); }}>Last 30 days</Button>
        </form>
        {dateError && <ErrorNotice message={dateError} />}
      </Panel></div>}
      {showSummary && <Load result={overview}>{(data) => reporting && data.report
        ? <Report key={`${data.report.from}/${data.report.to}`} report={data.report} team={team} />
        : <Panel title="Team snapshot">
          <Summary data={data} access={access} />
          {access.viewMembers && !data.leaders && <p className="text-sm text-muted-foreground">No active team leader is assigned.</p>}
        </Panel>}
      </Load>}
      {!reporting && <OverviewUpdates id={id} version={version} chooseTab={chooseTab} access={access} />}
    </>}
  </div>;
}

function CustomRoles({ permissions, values, setValues }) {
  const roles = values.customRoles;
  const change = (index, data) => setValues((old) => ({
    ...old, customRoles: old.customRoles.map((role, i) => i === index ? { ...role, ...data } : role),
  }));
  return <fieldset className="min-w-0 space-y-2 rounded-lg border p-3 sm:col-span-2">
    <legend className="px-1 text-sm font-medium">Custom roles</legend>
    {roles.map((role, index) => <fieldset key={index} className="space-y-2 rounded-lg border p-2">
      <legend className="px-1 text-xs font-medium">{role.name || 'New role'}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Role key">{(id) => <input id={id} className={fieldClass} required pattern="[a-z][a-z0-9_-]{0,39}" value={role.key}
          onChange={(event) => change(index, { key: event.target.value })} disabled={role.saved} />}</Field>
        <Field label="Role name">{(id) => <input id={id} className={fieldClass} required maxLength={60} value={role.name} onChange={(event) => change(index, { name: event.target.value })} />}</Field>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {permissions.map((permission) => <label key={permission} className="flex items-center gap-2 text-xs">
          <input type="checkbox" className="accent-primary" checked={role.permissions.includes(permission)} onChange={(event) => change(index, {
            permissions: event.target.checked ? [...role.permissions, permission] : role.permissions.filter((p) => p !== permission),
          })} />{permissionNames[permission]}
        </label>)}
      </div>
      <Button size="sm" variant="ghost" type="button" onClick={() => setValues((old) => ({
        ...old, customRoles: old.customRoles.filter((_, i) => i !== index),
      }))}>Remove role</Button>
    </fieldset>)}
    <Button size="sm" type="button" variant="outline" disabled={roles.length === 25} onClick={() => setValues((old) => ({
      ...old, customRoles: [...roles, { key: '', name: '', permissions: [] }],
    }))}>Add custom role</Button>
  </fieldset>;
}

export function TeamSettings({ id, profile, setDialog, user }) {
  const { access, team, roles, policy, prefs } = profile;
  const navigate = useNavigate();
  const lifecycle = (action, title, description, danger = false) => setDialog({
    title, description, danger, path: teamPath(id, 'lifecycle'),
    submit: action === 'trash' ? 'Move to trash' : label(action),
    values: { revision: team.revision, action, ...(action === 'archive' && { confirm: false }), ...(action === 'recover' && { name: team.name }) },
    fields: action === 'archive' ? [{ name: 'confirm', label: 'Archive even if the team has unfinished work', type: 'checkbox', wide: true }]
      : action === 'recover' ? [{ name: 'name', label: 'Recovered team name', required: true, maxLength: 100, wide: true }] : [],
  });
  const editable = team.status !== 'archived' && !team.deletedAt;
  const notificationKeys = ['announcements', 'mentions', 'assignments', 'reminders', 'meetings'];
  return <div className="space-y-4 pt-2">
    {!team.deletedAt && <Panel title="Team notifications" description="Set which activity you receive for this team."
      actions={<Button variant="outline" size="sm" onClick={() => setDialog({
        title: 'Team notification preferences', method: 'patch', path: teamPath(id, 'preferences'),
        values: Object.fromEntries(notificationKeys.map((key) => [key, prefs[key]])),
        fields: notificationKeys.map((name) => ({ name, label: label(name), type: 'checkbox' })),
      })}>Edit preferences</Button>}>
      <div className="flex flex-wrap gap-2">{notificationKeys.map((name) => <Status key={name} value={`${name} ${prefs[name] ? 'on' : 'off'}`} />)}</div>
    </Panel>}
    {policy && !team.deletedAt && <Panel title="Team roles and permission policy" actions={editable && <Button size="sm" variant="outline" onClick={() => setDialog({
      title: 'Edit team permissions', description: 'Configure team-wide overrides and reusable roles.',
      path: teamPath(id, 'policy'), method: 'put', values: { allow: policy.allow, deny: policy.deny, customRoles: policy.customRoles.map((r) => ({ ...r, saved: true })) },
      render: (values, setValues) => <>
        <PermissionFields permissions={policy.permissions} values={values} setValues={setValues} policy />
        <CustomRoles permissions={policy.permissions} values={values} setValues={setValues} />
      </>,
      payload: ({ customRoles, ...data }) => ({ ...data, customRoles: customRoles.map(({ key, name, permissions }) => ({ key, name, permissions })), revision: team.revision }),
    })}><ShieldCheck /> Edit policy</Button>}>
      <ul className="divide-y">{roles.map((role) => <li key={role.key} className="py-2">
        <p className="text-sm font-medium">{role.name}</p>
        <p className="text-xs text-muted-foreground">{role.permissions.length ? role.permissions.map((p) => permissionNames[p]).join(' · ') : 'Read team material'}</p>
      </li>)}</ul>
    </Panel>}
    {access.govern && <Panel title="Ownership and lifecycle">
      <div className="flex flex-wrap gap-2">
        {team.deletedAt ? <Button variant="outline" onClick={() => lifecycle('recover', 'Recover this team?', 'The team will return to the directory as archived.')}>Recover from trash</Button> : <>
          <Button variant="outline" onClick={() => setDialog({
            title: 'Transfer ownership', description: 'Choose a current, permanent member to take control of the team.',
            path: teamPath(id, 'ownership'), submit: 'Transfer ownership',
            fields: [{ name: 'owner', label: 'New owner', picker: memberPicker(id), wide: true }],
            payload: ({ owner }) => {
              if (!owner) throw new Error('Choose a new owner.');
              return { userId: owner.value, revision: team.revision };
            },
          })}>Transfer ownership</Button>
          {['manager', 'admin', 'superadmin'].includes(user.role) && <Button variant="outline" onClick={() => setDialog({
            title: 'Duplicate team profile', description: 'Copy the team’s profile into a new team with an independent roster and work.',
            path: teamPath(id, 'duplicate'), values: { name: `${team.name.slice(0, 92)} (copy)` }, submit: 'Duplicate',
            fields: [{ name: 'name', label: 'New name', required: true, wide: true, maxLength: 100 }],
            onSuccess: ({ id }) => navigate(`/teams/${id}`),
          })}>Duplicate team</Button>}
          {team.status === 'archived' ? <>
            <Button variant="outline" onClick={() => lifecycle('restore', 'Restore team?', 'The team returns to its previous status.')}>Restore team</Button>
            <Button variant="destructive" onClick={() => lifecycle('trash', 'Move this team to the trash?', 'Archived data stays recoverable from the Teams directory.', true)}>Move to trash</Button>
          </> : <>
            <Button variant="outline" onClick={() => lifecycle(team.status === 'active' ? 'inactive' : 'active', team.status === 'active' ? 'Set team inactive?' : 'Activate team?',
              team.status === 'active' ? 'Inactive teams stop accepting new self-service members.' : 'The team returns to active operation.')}>
              {team.status === 'active' ? 'Set inactive' : 'Activate team'}
            </Button>
            <Button variant="outline" onClick={() => lifecycle('archive', 'Archive this team?', 'Archived teams keep a readable record of their work and membership.')}><Archive /> Archive team</Button>
          </>}
        </>}
      </div>
    </Panel>}
    {!team.deletedAt && access.joined && !access.owner && !access.viewMembers && <Panel title="Membership">
      <Button variant="outline" onClick={() => setDialog({
        title: 'Resign from this team?', description: 'Your membership history and completed work stay with the team.',
        submit: 'Resign', danger: true, path: teamPath(id, 'departures'), values: { userIds: [user.id], workload: 'keep' },
        fields: [{ name: 'workload', label: 'Open work', options: [
          { value: 'keep', label: 'Require no open work' }, { value: 'unassign', label: 'Return to team backlog' },
        ] }],
      })}>Resign</Button>
    </Panel>}
  </div>;
}
