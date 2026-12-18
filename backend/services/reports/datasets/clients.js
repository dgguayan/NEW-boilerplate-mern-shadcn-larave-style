import { Client, CLIENT_SOURCES, CLIENT_STATUSES, CLIENT_TIERS, SENTIMENTS } from '../../../models/Client.model.js';
import { clientScope } from '../../clients/directory.js';
import { register } from '../catalog.js';
import { drillPath } from '../drill.js';

const labels = (list) => Object.fromEntries(list.map((v) => [v, v.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())]));

register({
  key: 'clients',
  label: 'Clients',
  module: 'clients',
  kind: 'dataset',
  source: async (user) => ({ model: Client, match: clientScope(user) }),
  dateFields: ['createdAt', 'lastContactAt'],
  defaultDateField: 'createdAt',
  dimensions: {
    status: { label: 'Status', kind: 'enum', path: 'status', labels: labels(CLIENT_STATUSES) },
    tier: { label: 'Tier', kind: 'enum', path: 'tier', labels: labels(CLIENT_TIERS) },
    source: { label: 'Source', kind: 'enum', path: 'source', labels: labels(CLIENT_SOURCES) },
    owner: { label: 'Owner', kind: 'ref', path: 'ownerId', ref: 'User' },
    team: { label: 'Team', kind: 'ref', path: 'teamId', ref: 'Team' },
    tag: { label: 'Tag', kind: 'tag', path: 'tags' },
    sentiment: { label: 'Sentiment', kind: 'enum', path: 'sentiment', labels: labels(SENTIMENTS) },
  },
  measures: { count: { label: 'Clients', op: 'count', format: 'number' } },
  filters: ['status', 'tier', 'source', 'owner', 'team', 'tag', 'sentiment'],
  // Sentiment has no drill param on the Clients page, so it isn't carried.
  drill: (keys, query = {}) => {
    const f = query.filters || {};
    const pick = (name) => (keys[name] !== undefined ? keys[name] : f[name]);
    return drillPath('/clients', {
      status: pick('status'), tier: pick('tier'), source: pick('source'), owner: pick('owner'), team: pick('team'), tag: pick('tag'),
    });
  },
});
