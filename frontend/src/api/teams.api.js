import api from './axios';
import { fetchAllPages } from '@/lib/fetch-all-pages';

export const teamPath = (id, resource = '') => `/${id}${resource ? `/${resource}` : ''}`;
export async function readTeams(path = '', params, signal) {
  return (await api.get(`/teams${path}`, { params, signal })).data.data;
}
export async function changeTeams(method, path, data) {
  return (await api.request({ method, url: `/teams${path}`, data })).data.data;
}
export async function readTeamDirectory(trash, signal) {
  let summary;
  const items = await fetchAllPages(async (page) => {
    const result = await readTeams('', { trash, page, limit: 100 }, signal);
    if (page === 1) summary = result;
    return result;
  });
  return { ...summary, items };
}
export function teamError(error) {
  const data = error?.response?.data;
  if (data?.errors?.length) return data.errors.join(' ');
  if (Array.isArray(data?.details)) return data.details.join(' ');
  if (data?.details?.openTasks !== undefined) {
    const { openTasks, openGoals, activeProjects, projectLeads } = data.details;
    if (projectLeads !== undefined) return `${data.message}. ${openTasks} open tasks, ${openGoals} open goals, and ${projectLeads} project lead assignments.`;
    return `${data.message}. ${openTasks} open tasks and ${openGoals === undefined ? `${activeProjects} active projects` : `${openGoals} open goals`}.`;
  }
  return data?.message || 'The request could not be completed. Try again.';
}
