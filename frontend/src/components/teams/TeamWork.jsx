import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BarChart3, CircleCheck, FolderKanban, MoreHorizontal, Pencil, Plus, Target, Trash2 } from 'lucide-react';
import { teamPath } from '@/api/teams.api';
import { fieldClass, useDebounced } from '@/components/admin/shared';
import { DrillChip } from '@/components/reports/DrillChip';
import { NONE, TASK_DRILL_KEYS, taskParams, tasksDrill } from '@/components/reports/drill';
import { useDrill, useDrillNotice } from '@/components/reports/useDrill';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Progress } from '@/components/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { memberPicker } from './TeamMembers';
import { Empty, Load, Pages, Panel, SearchBox, SelectFilter, Status, dateTime, options, toLocalInput, toTimestamp, useTeamData } from './shared';

const taskStatuses = options(['todo', 'in_progress', 'blocked', 'completed']);
const priorities = options(['low', 'medium', 'high', 'critical']);
const goalTypes = options(['goal', 'milestone', 'kpi']);

function taskAction(id, access, task) {
  return {
    title: task ? 'Edit task' : 'Create a task', method: task ? 'patch' : 'post',
    path: teamPath(id, task ? `tasks/${task._id}` : 'tasks'),
    values: {
      title: task?.title || '', description: task?.description || '', status: task?.status || 'todo', priority: task?.priority || 'medium',
      dueAt: toLocalInput(task?.dueAt), assignee: task?.assigneeId ? { value: task.assigneeId, label: task.assigneeName || 'Former account' } : null,
      project: task?.projectId ? { value: task.projectId, label: task.projectName } : null,
    },
    fields: [
      { name: 'title', label: 'Title', wide: true, required: true, maxLength: 160 },
      { name: 'description', label: 'Description', type: 'textarea', wide: true, maxLength: 1800 },
      { name: 'status', label: 'Status', options: taskStatuses },
      { name: 'priority', label: 'Priority', options: priorities },
      { name: 'dueAt', label: 'Deadline', type: 'datetime-local' },
      ...(access.assign ? [{ name: 'assignee', label: 'Assigned to', picker: memberPicker(id) }] : []),
      { name: 'project', label: 'Linked project', wide: true, picker: { path: teamPath(id, 'project-options') } },
    ],
    payload: ({ assignee, project, dueAt, ...values }) => ({
      ...values, dueAt: toTimestamp(dueAt),
      ...(access.assign ? { assigneeId: assignee?.value || null } : {}),
      ...(project || task?.projectId ? { projectId: project?.value || null } : {}),
      ...(task && { revision: task.revision }),
    }),
  };
}

function goalAction(id, access, goal) {
  return {
    title: goal ? 'Edit goal or milestone' : 'Add a goal, milestone, or KPI',
    method: goal ? 'patch' : 'post', path: teamPath(id, goal ? `goals/${goal._id}` : 'goals'),
    values: {
      title: goal?.title || '', kind: goal?.kind || 'goal', description: goal?.description || '', unit: goal?.unit || '',
      current: goal?.current ?? 0, target: goal?.target ?? 100, dueAt: toLocalInput(goal?.dueAt),
      owner: goal?.ownerId ? { value: goal.ownerId, label: goal.ownerName || 'Former account' } : null,
    },
    fields: [
      { name: 'title', label: 'Title', wide: true, required: true, maxLength: 160 },
      { name: 'description', label: 'Description', type: 'textarea', wide: true, maxLength: 1600 },
      { name: 'kind', label: 'Type', options: goalTypes },
      { name: 'unit', label: 'Unit', maxLength: 30, hint: 'Examples include percent, hours, launches, and approvals.' },
      { name: 'current', label: 'Current value', type: 'number', min: 0, step: 'any', required: true },
      { name: 'target', label: 'Target value', type: 'number', min: 0.00001, step: 'any', required: true },
      { name: 'dueAt', label: 'Deadline', type: 'datetime-local' },
      ...(access.assign ? [{ name: 'owner', label: 'Responsible member', picker: memberPicker(id) }] : []),
    ],
    payload: ({ owner, dueAt, ...values }) => ({
      ...values, dueAt: toTimestamp(dueAt), ...(access.assign ? { ownerId: owner?.value || null } : {}),
      ...(goal && { revision: goal.revision }),
    }),
  };
}

function ProjectList({ id, version, chooseTab, access, setDialog }) {
  const [page, setPage] = useState(1);
  const projects = useTeamData(teamPath(id, 'links'), { page, kind: 'project' }, version);
  return <Panel title="Projects" actions={access.resources && <Button size="sm" variant="outline" onClick={() => chooseTab('collaboration')}>Manage links</Button>}>
    <Load result={projects}>{(data) => <>
      {!data.items.length && <Empty title="No visible project links" icon={FolderKanban} />}
      <ul className="divide-y">
        {data.items.map((project) => <li key={project._id} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div>
            {project.href ? <Link className="text-sm font-medium hover:underline" to={project.href}>{project.title}</Link>
              : <span className="text-sm text-muted-foreground">Project unavailable</span>}
            {project.href && <p className="text-xs text-muted-foreground">{project.leadId ? `Team lead · ${project.leadName || 'Unavailable account'}` : 'No team lead assigned'}</p>}
          </div>
          <div className="flex items-center gap-2">
            {project.status && <Status value={project.completedAt ? 'completed' : project.status} />}
            {access.assign && project.href && <Button size="sm" variant="outline" onClick={() => setDialog({
              title: 'Assign a project lead', description: 'Select a team member responsible for this team’s work on the project.',
              method: 'patch', path: teamPath(id, `links/${project._id}`),
              values: { lead: project.leadId ? { value: project.leadId, label: project.leadName || 'Unavailable account' } : null },
              fields: [{ name: 'lead', label: 'Project lead', wide: true, picker: memberPicker(id) }],
              payload: ({ lead }) => ({ revision: project.revision, leadId: lead?.value || null }),
            })}>{project.leadId ? 'Change lead' : 'Assign lead'}</Button>}
          </div>
        </li>)}
      </ul>
      <Pages data={data} onPage={setPage} name="projects" />
    </>}</Load>
  </Panel>;
}

function Goals({ id, access, version, setDialog }) {
  const [page, setPage] = useState(1);
  const goals = useTeamData(teamPath(id, 'goals'), { page }, version);
  return <Panel title="Goals, milestones, and KPIs" actions={access.work && <Button size="sm" variant="outline" onClick={() => setDialog(goalAction(id, access))}><Plus /> Add goal</Button>}>
    <Load result={goals}>{(data) => <>
      {!data.items.length && <Empty title="No goals or milestones yet" icon={Target} />}
      <ul className="grid gap-2 lg:grid-cols-2">
        {data.items.map((goal) => <li key={goal._id} className="min-w-0 space-y-2 rounded-lg border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="break-words text-sm font-semibold">{goal.title}</h3><Status value={goal.current >= goal.target ? 'completed' : goal.kind} />
          </div>
          {goal.description && <p className="break-words text-sm text-muted-foreground">{goal.description}</p>}
          <Progress value={Math.min(100, goal.current / goal.target * 100)} aria-label={`${goal.title} progress`} />
          <p className="text-xs text-muted-foreground">{goal.current.toLocaleString()} / {goal.target.toLocaleString()} {goal.unit} {goal.ownerName && ` · ${goal.ownerName}`} {goal.dueAt && ` · Due ${dateTime(goal.dueAt)}`}</p>
          {access.work && <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setDialog(goalAction(id, access, goal))}>Edit</Button>
            <Button size="sm" variant="ghost" onClick={() => setDialog({
              title: `Remove ${goal.title}?`, description: 'This removes the item from the current goal report.', submit: 'Remove goal', danger: true,
              method: 'delete', path: teamPath(id, `goals/${goal._id}`), values: { revision: goal.revision },
            })}>Remove</Button>
          </div>}
        </li>)}
      </ul>
      <Pages data={data} onPage={setPage} name="goals" />
    </>}</Load>
  </Panel>;
}

// The one person a report link names; “no one” is asked of the server instead.
const namedIn = (drilled) => (drilled?.filters.assignee && drilled.filters.assignee !== NONE ? drilled.filters.assignee : '');

export function TeamWork({ id, profile, version, setDialog, chooseTab, run }) {
  const { access } = profile;
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('updated');
  // A link from Reports names a status, an assignee, or overdue work; they start the filters below.
  const drill = useDrill(TASK_DRILL_KEYS);
  const drilled = useMemo(() => (drill.raw ? tasksDrill(drill.raw) : null), [drill.raw]);
  const [status, setStatus] = useState(() => drilled?.filters.status || '');
  const [scope, setScope] = useState(() => (drilled?.filters.overdue ? 'overdue' : ''));
  const [assignee, setAssignee] = useState(() => namedIn(drilled));
  useEffect(() => {
    if (!drilled) return;
    const { filters } = drilled;
    if (filters.status) setStatus(filters.status);
    if (filters.overdue) setScope('overdue');
    setAssignee(namedIn(drilled));
    setPage(1);
  }, [drilled]);
  // What the filters below have no choice for: a priority, dates, unassigned or unfinished work.
  const extra = useMemo(() => (drilled ? taskParams(drilled.filters) : null), [drilled]);
  const q = useDebounced(query);
  const tasks = useTeamData(teamPath(id, 'tasks'), {
    page, q, sort, status: status || undefined, assignee: assignee || undefined, mine: scope === 'mine', filter: ['overdue', 'unassigned'].includes(scope) ? scope : undefined, ...extra, ...(extra && scope === 'overdue' && { overdue: true }),
  }, version);
  // The server says when the named person is gone; their tasks are then not filtered out.
  const unknownAssignee = Boolean(assignee) && Boolean(tasks.value?.assigneeUnknown);
  useDrillNotice(drill.raw, [...(drilled?.ignored || []), ...(unknownAssignee ? ['assignee'] : [])], Boolean(drilled) && (!assignee || Boolean(tasks.value || tasks.error)), 'tasks');
  const clearDrill = () => {
    if (drilled?.filters.status) setStatus('');
    if (drilled?.filters.overdue) setScope('');
    setAssignee('');
    setPage(1);
    drill.clear();
  };
  return <div className="space-y-4 pt-2">
    <DrillChip active={drill.active} onClear={clearDrill} />
    <Panel title="Team tasks" actions={<>
      <Button size="sm" variant="outline" asChild><Link to={`/reports?tab=teams&team=${id}`}><BarChart3 /> Reports</Link></Button>
      {access.work && <Button size="sm" onClick={() => setDialog(taskAction(id, access))}><Plus /> New task</Button>}
    </>}>
      <div className="flex flex-wrap gap-2">
        <SearchBox value={query} onChange={(value) => { setQuery(value); setPage(1); }} placeholder="Search tasks" className="w-full sm:w-64" />
        <SelectFilter value={status} onChange={(value) => { setStatus(value); setPage(1); }} name="Task status" items={taskStatuses} placeholder="All statuses" />
        <SelectFilter value={scope} onChange={(value) => { setScope(value); setPage(1); }} name="Task filter" placeholder="All tasks"
          items={[{ value: 'mine', label: 'Assigned to me' }, { value: 'overdue', label: 'Overdue' }, { value: 'unassigned', label: 'Unassigned' }]} />
        <SelectFilter value={sort} onChange={(value) => { setSort(value); setPage(1); }} name="Task sort"
          items={[{ value: 'updated', label: 'Recently updated' }, { value: 'due', label: 'Deadline' }]} />
      </div>
      <Load result={tasks}>{(data) => <div className="overflow-hidden rounded-lg border">
        {!data.items.length ? <Empty title="No matching tasks" icon={CircleCheck} /> : <Table>
          <caption className="sr-only">Team tasks</caption>
          <TableHeader className="bg-muted/50"><TableRow>
            <TableHead scope="col" className="min-w-44 pl-4">Task</TableHead>
            <TableHead scope="col">Status</TableHead>
            <TableHead scope="col">Priority</TableHead>
            <TableHead scope="col">Assignee</TableHead>
            <TableHead scope="col">Deadline</TableHead>
            {access.work && <TableHead scope="col" className="w-12"><span className="sr-only">Actions</span></TableHead>}
          </TableRow></TableHeader>
          <TableBody>{data.items.map((task) => <TableRow key={task._id}>
            <TableCell className="max-w-md pl-4 whitespace-normal">
              <p className="wrap-break-word font-medium">{task.title}</p>
              {task.description && <p className="mt-0.5 whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground">{task.description}</p>}
              {task.projectName && <Link to={`/projects?project=${task.projectId}`} className="text-xs text-muted-foreground underline">{task.projectName}</Link>}
            </TableCell>
            <TableCell>
              {task.canProgress ? <select className={`${fieldClass} min-w-28`} aria-label={`Progress for ${task.title}`} value={task.status}
                onChange={(event) => run('patch', `tasks/${task._id}`, { status: event.target.value, revision: task.revision })}>
                {taskStatuses.map((status) => <option key={status.value} value={status.value}>{status.label}</option>)}
              </select> : <Status value={task.status} />}
            </TableCell>
            <TableCell><Status value={task.priority} /></TableCell>
            <TableCell>
              {task.assigneeId ? task.assigneeName || 'Unavailable account' : 'Unassigned'}
              {task.assigneeId && !task.assigneeAvailable && task.status !== 'completed' && <p className="text-xs text-muted-foreground">Reassignment needed</p>}
            </TableCell>
            <TableCell className="text-muted-foreground">
              {dateTime(task.dueAt)}
              {task.status !== 'completed' && task.dueAt && +new Date(task.dueAt) < Date.now() && <div><Status value="overdue" /></div>}
            </TableCell>
            {access.work && <TableCell className="pr-3 text-right"><DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${task.title}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setDialog(taskAction(id, access, task))}><Pencil /> Edit task</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => setDialog({
                  title: `Delete ${task.title}?`, description: 'This removes the task from the team’s work and reports.',
                  submit: 'Delete task', danger: true, method: 'delete', path: teamPath(id, `tasks/${task._id}`), values: { revision: task.revision },
                })}><Trash2 /> Delete task</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu></TableCell>}
          </TableRow>)}</TableBody>
        </Table>}
        <Pages data={data} onPage={setPage} name="tasks" />
      </div>}</Load>
    </Panel>
    <Goals id={id} access={access} version={version} setDialog={setDialog} />
    <ProjectList id={id} version={version} chooseTab={chooseTab} access={access} setDialog={setDialog} />
  </div>;
}
