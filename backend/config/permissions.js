/**
 * Roles and what each one may do.
 *
 * This is a description of the rules the API enforces (route guards in routes/*.routes.js and
 * ownership checks in services/*). It powers the read-only "Roles and Permissions" page.
 * If you change a rule in a route or service, update the matching entry here.
 *
 * Access levels:  all = any record in the workspace · own = only records they created · none
 */

export const ROLE_RANK = { user: 1, manager: 2, admin: 3, superadmin: 4 };

export const ROLES = [
  {
    key: 'superadmin',
    name: 'Super admin',
    description: 'Full control of the workspace, including other administrators.',
  },
  {
    key: 'admin',
    name: 'Admin',
    description: 'Manages users, workspace settings, categories and resources, and can edit any record.',
  },
  {
    key: 'manager',
    name: 'Manager',
    description: 'Creates projects and events and manages the records they own.',
  },
  {
    key: 'user',
    name: 'User',
    description: 'Works with their own projects and views shared calendars and documents.',
  },
].map((role) => ({ ...role, rank: ROLE_RANK[role.key] }));

const all = { superadmin: 'all', admin: 'all', manager: 'all', user: 'all' };
const adminsOnly = { superadmin: 'all', admin: 'all', manager: 'none', user: 'none' };

export const PERMISSIONS = [
  {
    module: 'Teams',
    actions: [
      { key: 'teams.view', label: 'Browse and open teams', access: all, note: 'The directory shows public and restricted teams. Private teams require membership or workspace administration.' },
      { key: 'teams.create', label: 'Create or duplicate teams', access: { ...all, user: 'none' } },
      { key: 'teams.govern', label: 'Manage ownership, permissions and the team lifecycle', access: { ...adminsOnly, manager: 'own', user: 'own' }, note: 'Team owners and workspace administrators have lifecycle and policy access.' },
      { key: 'teams.work', label: 'Manage team members, work and collaboration', access: all, note: 'The team role and its permission policy determine which actions each member can take.' },
    ],
  },
  {
    module: 'Projects',
    actions: [
      { key: 'projects.view', label: 'View projects', access: { ...all, user: 'own' } },
      { key: 'projects.create', label: 'Create projects', access: { ...all, user: 'none' } },
      { key: 'projects.edit', label: 'Edit projects', access: { ...all, user: 'own' } },
      { key: 'projects.delete', label: 'Delete projects', access: { superadmin: 'all', admin: 'all', manager: 'own', user: 'none' } },
    ],
  },
  {
    module: 'Calendar',
    actions: [
      { key: 'calendar.view', label: 'View events', access: all, note: 'Private events and drafts are visible to their creator and administrators only.' },
      { key: 'calendar.create', label: 'Create and import events', access: { ...all, user: 'none' } },
      { key: 'calendar.edit', label: 'Edit, reschedule and delete events', access: { superadmin: 'all', admin: 'all', manager: 'own', user: 'none' } },
      { key: 'calendar.export', label: 'Export events', access: all },
      { key: 'calendar.rsvp', label: 'Reply to events (going, maybe, can’t go)', access: all, note: 'Only to events they can see, before the event starts and its registration deadline.' },
      { key: 'calendar.attendees', label: 'See who replied to an event', access: { superadmin: 'all', admin: 'all', manager: 'own', user: 'none' } },
      { key: 'calendar.manage', label: 'Manage categories and resources', access: adminsOnly },
      { key: 'calendar.insights', label: 'See calendar insights (attendance, busiest times, room use)', access: { ...all, user: 'none' }, note: 'Counts only events the person can see.' },
      { key: 'calendar.share', label: 'Turn the public calendar on or off', access: adminsOnly, note: 'Public pages show only events marked public, in a public category or none.' },
    ],
  },
  {
    module: 'Map',
    actions: [
      { key: 'map.view', label: 'View the map, search places and plan routes', access: all },
      { key: 'map.save', label: 'Save places, routes and drawings', access: all, note: 'Private to each person unless they share it with the workspace (others can view and copy, not edit).' },
      { key: 'map.locations', label: 'Add, import and edit workspace locations', access: { superadmin: 'all', admin: 'all', manager: 'own', user: 'none' } },
    ],
  },
  {
    module: 'Documents',
    actions: [
      { key: 'documents.view', label: 'Preview and download documents', access: all, note: 'Their own, and those whose owner (or a folder above them) lets everyone view. Private documents stay private, administrators included.' },
      { key: 'documents.upload', label: 'Upload files and create folders', access: all, note: 'At the top level, or inside folders they can edit.' },
      { key: 'documents.edit', label: 'Rename, move, tag and upload new versions', access: { superadmin: 'all', admin: 'all', manager: 'own', user: 'own' }, note: '“Own” also covers documents whose owner lets everyone edit, and everything inside folders they own.' },
      { key: 'documents.trash', label: 'Move documents to the trash and restore them', access: { superadmin: 'all', admin: 'all', manager: 'own', user: 'own' }, note: `Trashed documents are deleted for good after 30 days.` },
      { key: 'documents.visibility', label: 'Change who can see a document, share it with people, delete it for good', access: { superadmin: 'all', admin: 'all', manager: 'own', user: 'own' }, note: 'People can be added as viewers or editors; they are notified.' },
      { key: 'documents.links', label: 'Make links that open a file without signing in', access: { superadmin: 'all', admin: 'all', manager: 'own', user: 'own' }, note: 'Links expire after 1 to 90 days, can have a password, and stop working when turned off or when the file goes to the trash.' },
      { key: 'documents.attach', label: 'Attach documents to projects and events', access: { superadmin: 'all', admin: 'all', manager: 'all', user: 'own' }, note: 'Documents they can see, to projects or events they can change. Public event pages leave library documents out.' },
    ],
  },
  {
    module: 'Messages',
    actions: [
      { key: 'messages.send', label: 'Message people and groups in the workspace', access: all, note: 'Direct messages are refused either way while one person has blocked the other.' },
      { key: 'messages.read', label: 'Read conversations', access: { superadmin: 'own', admin: 'own', manager: 'own', user: 'own' }, note: 'Only conversations they are in, from when they joined until they left. Administrators included.' },
      { key: 'messages.edit', label: 'Edit, unsend and delete their own messages', access: { superadmin: 'own', admin: 'own', manager: 'own', user: 'own' }, note: 'Edit for 15 minutes, unsend for everyone for 24 hours; delete for themselves at any time.' },
      { key: 'messages.groups', label: 'Create groups and manage their members', access: all, note: 'Group admins rename, change the photo, add and remove people and make admins.' },
      { key: 'messages.files', label: 'Send files and voice messages', access: all, note: 'Up to 25 MB each; only people in the conversation can open them.' },
      { key: 'messages.reports', label: 'Review reported messages and remove them', access: adminsOnly, note: 'They see the reported message and up to five before it, not the conversation.' },
    ],
  },
  {
    module: 'Clients',
    actions: [
      { key: 'clients.view', label: 'Browse clients and open their profiles', access: all, note: 'Deal values, invoices, payments, lifetime value and outstanding amounts are hidden from the User role.' },
      { key: 'clients.create', label: 'Add clients', access: { ...all, user: 'none' } },
      { key: 'clients.edit', label: 'Edit, trash and restore clients, deals and invoices', access: { superadmin: 'all', admin: 'all', manager: 'own', user: 'own' }, note: '“Own” means clients they are the owner of. Clients are deleted for good after 30 days in the trash.' },
      { key: 'clients.financials', label: 'See deals, invoices, payments and lifetime value', access: { ...all, user: 'none' } },
      { key: 'clients.admin', label: 'Manage custom fields, merge clients and delete them for good', access: adminsOnly },
    ],
  },
  {
    module: 'Administration',
    actions: [
      { key: 'users.manage', label: 'Manage users and assign roles', access: adminsOnly, note: 'Administrators can assign roles up to their own; only super admins can manage super admins.' },
      { key: 'roles.view', label: 'View roles and permissions', access: adminsOnly },
      { key: 'logs.view', label: 'View and export logs', access: adminsOnly },
    ],
  },
];

export const rank = (role) => ROLE_RANK[role] || 0;
