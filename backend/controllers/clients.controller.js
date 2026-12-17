import * as directory from '../services/clients/directory.js';
import * as people from '../services/clients/people.js';
import * as admin from '../services/clients/admin.js';
import * as links from '../services/clients/links.js';
import * as sales from '../services/clients/sales.js';
import { activityQuery, contactQuery, dealQuery, invoiceQuery, listQuery, taskQuery } from '../validators/clients.validators.js';
import * as apiResponse from '../utils/apiResponse.js';

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    next(err);
  }
};

const query = (schema, req, res) => {
  const { value, error } = schema.validate(req.query, { stripUnknown: true, abortEarly: false });
  if (error) {
    apiResponse.error(res, 'Validation failed', 422, error.details.map((d) => d.message.replace(/"/g, "'")));
    return null;
  }
  return value;
};

const ok = (res, data) => apiResponse.success(res, data);

export const list = handle(async (req, res) => {
  const q = query(listQuery, req, res);
  if (q) ok(res, await directory.listClients({ user: req.user, query: q }));
});
export const create = handle(async (req, res) => apiResponse.created(res, await directory.createClient({ req, user: req.user, data: req.body })));
export const get = handle(async (req, res) => ok(res, await directory.getClient({ user: req.user, id: req.params.id })));
export const update = handle(async (req, res) => ok(res, await directory.updateClient({ req, user: req.user, id: req.params.id, data: req.body })));
export const trash = handle(async (req, res) => ok(res, await directory.trashClient({ req, user: req.user, id: req.params.id })));
export const restore = handle(async (req, res) => ok(res, await directory.restoreClient({ req, user: req.user, id: req.params.id })));
export const purge = handle(async (req, res) => ok(res, await directory.purgeClient({ req, user: req.user, id: req.params.id })));
export const prefs = handle(async (req, res) => ok(res, await directory.setPrefs({ user: req.user, id: req.params.id, data: req.body })));
export const views = handle(async (req, res) => ok(res, await directory.listViews({ user: req.user })));
export const createView = handle(async (req, res) => apiResponse.created(res, await directory.createView({ user: req.user, data: req.body })));
export const deleteView = handle(async (req, res) => ok(res, await directory.deleteView({ user: req.user, viewId: req.params.viewId })));
export const bulk = handle(async (req, res) => ok(res, await directory.bulkUpdate({ req, user: req.user, data: req.body })));

const item = (req) => ({ req, user: req.user, id: req.params.id, itemId: req.params.itemId });
export const contacts = handle(async (req, res) => {
  const q = query(contactQuery, req, res);
  if (q) ok(res, await people.listContacts({ user: req.user, id: req.params.id, archived: q.archived }));
});
export const addContact = handle(async (req, res) => apiResponse.created(res, await people.addContact({ req, user: req.user, id: req.params.id, data: req.body })));
export const updateContact = handle(async (req, res) => ok(res, await people.updateContact({ ...item(req), data: req.body })));
export const deleteContact = handle(async (req, res) => ok(res, await people.deleteContact(item(req))));
export const activity = handle(async (req, res) => {
  const q = query(activityQuery, req, res);
  if (q) ok(res, await people.listActivity({ user: req.user, id: req.params.id, query: q }));
});
export const addActivity = handle(async (req, res) => apiResponse.created(res, await people.addActivity({ req, user: req.user, id: req.params.id, data: req.body })));
export const updateActivity = handle(async (req, res) => ok(res, await people.updateActivity({ ...item(req), data: req.body })));
export const deleteActivity = handle(async (req, res) => ok(res, await people.deleteActivity(item(req))));
export const tasks = handle(async (req, res) => {
  const q = query(taskQuery, req, res);
  if (q) ok(res, await people.listTasks({ user: req.user, id: req.params.id, status: q.status }));
});
export const myTasks = handle(async (req, res) => ok(res, await people.myTasks({ user: req.user })));
export const addTask = handle(async (req, res) => apiResponse.created(res, await people.addTask({ req, user: req.user, id: req.params.id, data: req.body })));
export const updateTask = handle(async (req, res) => ok(res, await people.updateTask({ ...item(req), data: req.body })));
export const deleteTask = handle(async (req, res) => ok(res, await people.deleteTask(item(req))));

const sale = (req) => ({ req, user: req.user });
export const dealBoard = handle(async (req, res) => {
  const q = query(dealQuery, req, res);
  if (q) ok(res, await sales.dealBoard({ user: req.user, query: q }));
});
export const clientDeals = handle(async (req, res) => ok(res, await sales.listDeals({ user: req.user, id: req.params.id })));
export const addDeal = handle(async (req, res) => apiResponse.created(res, await sales.createDeal({ ...sale(req), id: req.params.id, data: req.body })));
export const updateDeal = handle(async (req, res) => ok(res, await sales.updateDeal({ ...sale(req), dealId: req.params.dealId, data: req.body })));
export const deleteDeal = handle(async (req, res) => ok(res, await sales.deleteDeal({ ...sale(req), dealId: req.params.dealId })));
export const invoices = handle(async (req, res) => {
  const q = query(invoiceQuery, req, res);
  if (q) ok(res, await sales.listInvoices({ user: req.user, query: q }));
});
export const clientInvoices = handle(async (req, res) => ok(res, await sales.clientInvoices({ user: req.user, id: req.params.id })));
export const addInvoice = handle(async (req, res) => apiResponse.created(res, await sales.createInvoice({ ...sale(req), id: req.params.id, data: req.body })));
export const getInvoice = handle(async (req, res) => ok(res, await sales.getInvoice({ user: req.user, invoiceId: req.params.invoiceId })));
export const updateInvoice = handle(async (req, res) => ok(res, await sales.updateInvoice({ ...sale(req), invoiceId: req.params.invoiceId, data: req.body })));
export const deleteInvoice = handle(async (req, res) => ok(res, await sales.deleteInvoice({ ...sale(req), invoiceId: req.params.invoiceId })));
export const sendInvoice = handle(async (req, res) => ok(res, await sales.sendInvoice({ ...sale(req), invoiceId: req.params.invoiceId })));
export const voidInvoice = handle(async (req, res) => ok(res, await sales.voidInvoice({ ...sale(req), invoiceId: req.params.invoiceId })));
export const addPayment = handle(async (req, res) => apiResponse.created(res, await sales.recordPayment({ ...sale(req), invoiceId: req.params.invoiceId, data: req.body })));

export const fields = handle(async (req, res) => ok(res, await admin.listFields({ user: req.user })));
export const putFields = handle(async (req, res) => ok(res, await admin.putFields({ req, user: req.user, data: req.body })));
export const importClients = handle(async (req, res) => ok(res, await admin.importClients({ req, user: req.user, data: req.body })));
export const merge = handle(async (req, res) => ok(res, await admin.mergeClients({ req, user: req.user, id: req.params.id, intoId: req.body.intoId })));

export const clientProjects = handle(async (req, res) => ok(res, await links.clientProjects({ user: req.user, id: req.params.id })));
export const clientDocuments = handle(async (req, res) => ok(res, await links.clientDocuments({ user: req.user, id: req.params.id })));
export const clientEvents = handle(async (req, res) => ok(res, await links.clientEvents({ user: req.user, id: req.params.id })));
