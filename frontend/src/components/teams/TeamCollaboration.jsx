import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, ExternalLink, Link2, MessageSquare, Pin, Plus } from 'lucide-react';
import { teamPath } from '@/api/teams.api';
import { Button } from '@/components/ui/button';
import { memberPicker } from './TeamMembers';
import { Empty, Load, Pages, Panel, SelectFilter, Status, dateTime, options, toTimestamp, useTeamData } from './shared';

const postKinds = options(['announcement', 'discussion', 'note']);
const linkKinds = options(['project', 'document', 'event', 'conversation', 'resource']);
const postNames = { announcement: 'Announcement', discussion: 'Discussion', note: 'Team note', comment: 'Reply' };

function postAction(id, access, { kind, post, parentId }) {
  const editing = Boolean(post);
  const pinned = kind !== 'comment' && (kind === 'announcement' ? access.announce : access.moderate);
  return {
    title: editing ? `Edit ${postNames[kind].toLowerCase()}` : `New ${postNames[kind].toLowerCase()}`,
    path: teamPath(id, editing ? `posts/${post._id}` : 'posts'), method: editing ? 'patch' : 'post',
    submit: editing ? 'Save post' : 'Publish',
    values: { title: post?.title || '', body: post?.body || '', pinned: post?.pinned || false },
    fields: [
      ...(kind === 'comment' ? [] : [{ name: 'title', label: 'Title', wide: true, required: true, maxLength: 160 }]),
      { name: 'body', label: 'Message', type: 'textarea', rows: 5, wide: true, required: true, maxLength: 2000 },
      { name: 'mentions', label: 'Notify members', wide: true, picker: memberPicker(id, true),
        hint: editing ? 'Choose people to update the mentions on this post.' : 'Selected members receive an in-app mention.' },
      ...(pinned ? [{ name: 'pinned', label: 'Pin this post', type: 'checkbox' }] : []),
    ],
    payload: (v) => ({
      body: v.body, ...(kind !== 'comment' && { title: v.title }), ...(pinned && { pinned: v.pinned }),
      ...(v.mentions && { mentions: v.mentions.map((item) => item.value) }),
      ...(editing ? { revision: post.revision } : { kind, ...(parentId && { parentId }) }),
    }),
  };
}

function Post({ post, id, user, access, setDialog, onOpen }) {
  const edit = access.moderate || (post.createdBy === user.id && (post.kind === 'announcement' ? access.announce : access.collaborate));
  return <article className="min-w-0 space-y-2 py-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {post.title && <h3 className="break-words font-medium">{post.title}</h3>}
          {post.kind !== 'comment' && <Status value={post.kind} />}
          {post.pinned && <Pin className="size-3.5" aria-label="Pinned" />}
        </div>
        <p className="text-xs text-muted-foreground">{post.authorName} · {dateTime(post.createdAt)}</p>
      </div>
      <div className="flex flex-wrap gap-1">
        {onOpen && post.kind === 'discussion' && <Button variant="outline" size="sm" onClick={onOpen}><MessageSquare /> Replies</Button>}
        {edit && <Button size="sm" variant="ghost" onClick={() => setDialog(postAction(id, access, { kind: post.kind, post }))}>Edit</Button>}
        {(edit || access.moderate) && <Button size="sm" variant="ghost" onClick={() => setDialog({
          title: 'Remove this post?', description: 'The post and its discussion will be hidden from the team.',
          submit: 'Remove post', danger: true, path: teamPath(id, `posts/${post._id}`), method: 'delete', values: { revision: post.revision },
        })}>Remove</Button>}
      </div>
    </div>
    <p className="whitespace-pre-wrap break-words text-sm">{post.body}</p>
  </article>;
}

function Thread({ id, parentId, access, user, version, setDialog, onClose }) {
  const [page, setPage] = useState(1);
  const post = useTeamData(teamPath(id, `posts/${parentId}`), undefined, version);
  const replies = useTeamData(teamPath(id, 'posts'), { parentId, page }, version, post.value?.kind === 'discussion');
  return <Panel title="Post" actions={<Button size="sm" variant="ghost" onClick={onClose}>Back to feed</Button>}>
    <Load result={post}>{(record) => <>
      <Post post={record} id={id} access={access} user={user} setDialog={setDialog} />
      {record.kind === 'discussion' && <section className="space-y-2 border-t pt-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium">Replies</h3>
          {access.collaborate && <Button size="sm" onClick={() => setDialog(postAction(id, access, { kind: 'comment', parentId }))}>Reply</Button>}
        </div>
        <Load result={replies}>{(data) => <>
          {!data.items.length && <p className="text-sm text-muted-foreground">No replies yet.</p>}
          <div className="divide-y">{data.items.map((reply) => <Post key={reply._id} post={reply} id={id} access={access} user={user} setDialog={setDialog} />)}</div>
          <Pages data={data} onPage={setPage} name="replies" />
        </>}</Load>
      </section>}
    </>}</Load>
  </Panel>;
}

function linkAction(id) {
  return {
    title: 'Link a team resource', path: teamPath(id, 'links'), values: { kind: 'project' },
    description: 'People need access to linked workspace records through the original module.',
    fields: [
      { name: 'kind', label: 'Type', options: linkKinds },
      { name: 'pinned', label: 'Pin this resource', type: 'checkbox' },
      { name: 'grantsDocumentView', label: 'Give team members view access', type: 'checkbox', wide: true,
        hint: 'Available for files you own. Access follows current resource permissions on this team.', when: (v) => v.kind === 'document' },
      ...linkKinds.filter((kind) => kind.value !== 'resource').map((kind) => ({
        name: `target-${kind.value}`, label: kind.label, wide: true, when: (v) => v.kind === kind.value,
        picker: { path: teamPath(id, 'link-options'), params: { kind: kind.value } },
      })),
      { name: 'title', label: 'Name', maxLength: 160, required: true, when: (v) => v.kind === 'resource' },
      { name: 'url', label: 'URL', type: 'url', maxLength: 2000, required: true, when: (v) => v.kind === 'resource' },
    ],
    payload: (v) => {
      if (v.kind === 'resource') return { kind: v.kind, title: v.title, url: v.url, pinned: v.pinned };
      if (!v[`target-${v.kind}`]) throw new Error('Choose a record to link.');
      return { kind: v.kind, targetId: v[`target-${v.kind}`].value, pinned: v.pinned,
        ...(v.kind === 'document' && v.grantsDocumentView && { grantsDocumentView: true }) };
    },
  };
}

function meetingAction(id) {
  return {
    title: 'Schedule a team meeting', description: 'The meeting appears in Calendar for current team members.',
    path: teamPath(id, 'meetings'), submit: 'Schedule meeting',
    fields: [
      { name: 'title', label: 'Meeting title', wide: true, required: true, maxLength: 160 },
      { name: 'summary', label: 'Agenda', wide: true, type: 'textarea', maxLength: 300 },
      { name: 'start', label: 'Starts', type: 'datetime-local', required: true },
      { name: 'end', label: 'Ends', type: 'datetime-local', required: true },
      { name: 'virtualUrl', label: 'Video meeting URL', type: 'url', wide: true, maxLength: 2000 },
    ],
    payload: ({ start, end, ...values }) => ({
      ...values, start: toTimestamp(start), end: toTimestamp(end), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  };
}

function Resources({ id, access, version, setDialog, run }) {
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState('');
  const result = useTeamData(teamPath(id, 'links'), { page, kind: kind || undefined }, version);
  return <Panel title="Shared resources" actions={access.resources && <>
    <Button size="sm" variant="outline" onClick={() => setDialog(meetingAction(id))}><CalendarDays /> Schedule meeting</Button>
    <Button size="sm" variant="outline" onClick={() => setDialog(linkAction(id))}><Link2 /> Link resource</Button>
  </>}>
    <SelectFilter name="Resource type" value={kind} onChange={(value) => { setKind(value); setPage(1); }} items={linkKinds} placeholder="All resources" />
    <Load result={result}>{(data) => <>
      {!data.items.length && <Empty title="No visible resources on this page" icon={Link2} />}
      <ul className="divide-y">
        {data.items.map((item) => <li key={item._id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div className="flex min-w-0 items-center gap-2">
            {item.pinned && <Pin className="size-3.5 shrink-0" aria-label="Pinned" />}
            {item.unavailable ? <span className="text-sm text-muted-foreground">Record unavailable</span>
              : item.kind === 'resource' ? <a className="inline-flex items-center gap-1 break-all text-sm font-medium underline" href={item.href}
                target="_blank" rel="noreferrer">{item.title}<ExternalLink className="size-3 shrink-0" aria-label="Opens in a new tab" /></a>
                : <Link className="break-words text-sm font-medium hover:underline" to={item.href}>{item.title}</Link>}
            <Status value={item.kind} />
            {item.kind === 'event' && item.start && <span className="text-xs text-muted-foreground">{dateTime(item.start)}</span>}
          </div>
          {access.resources && <div className="flex gap-1">
            {item.grantsDocumentView && <Button size="sm" variant="ghost" onClick={() => setDialog({
              title: 'Stop sharing this file with the team?', description: 'Team access through this link will end.',
              submit: 'Stop sharing', path: teamPath(id, `links/${item._id}`), method: 'patch',
              values: { grantsDocumentView: false, revision: item.revision },
            })}>Stop sharing</Button>}
            <Button size="sm" variant="ghost" onClick={() => run('patch', `links/${item._id}`, { pinned: !item.pinned, revision: item.revision })}>{item.pinned ? 'Unpin' : 'Pin'}</Button>
            <Button size="sm" variant="ghost" onClick={() => setDialog({
              title: 'Unlink this resource?', description: 'The original record remains in its workspace module.', submit: 'Unlink',
              path: teamPath(id, `links/${item._id}`), method: 'delete', danger: true, values: { revision: item.revision },
            })}>Unlink</Button>
          </div>}
        </li>)}
      </ul>
      <Pages data={data} onPage={setPage} name="resources" />
    </>}</Load>
  </Panel>;
}

export function TeamCollaboration({ id, profile, user, version, setDialog, run, postId }) {
  const { access } = profile;
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState('');
  const [opened, setOpened] = useState(postId || null);
  const result = useTeamData(teamPath(id, 'posts'), { page, kind: kind || undefined }, version, !opened && access.viewCollaboration);
  return <div className="space-y-4 pt-2">
    {access.viewCollaboration && (opened ? <Thread key={opened} id={id} parentId={opened} access={access} user={user} version={version}
      setDialog={setDialog} onClose={() => setOpened(null)} /> : <Panel title="Team feed" actions={<>
      {access.announce && <Button size="sm" variant="outline" onClick={() => setDialog(postAction(id, access, { kind: 'announcement' }))}><Plus /> Announcement</Button>}
      {access.collaborate && <>
        <Button size="sm" variant="outline" onClick={() => setDialog(postAction(id, access, { kind: 'note' }))}><Plus /> Note</Button>
        <Button size="sm" onClick={() => setDialog(postAction(id, access, { kind: 'discussion' }))}><Plus /> Discussion</Button>
      </>}
    </>}>
      <SelectFilter name="Feed type" value={kind} onChange={(value) => { setKind(value); setPage(1); }} items={postKinds} placeholder="All posts" />
      <Load result={result}>{(data) => <>
        {!data.items.length && <Empty title="No team posts yet" icon={MessageSquare} />}
        <div className="divide-y">{data.items.map((post) => <Post key={post._id} post={post} id={id} access={access} user={user}
          setDialog={setDialog} onOpen={() => setOpened(post._id)} />)}</div>
        <Pages data={data} onPage={setPage} name="posts" />
      </>}</Load>
    </Panel>)}
    {access.viewResources && <Resources id={id} access={access} version={version} setDialog={setDialog} run={run} />}
  </div>;
}
