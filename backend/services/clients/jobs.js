import { Client, ClientInvoice, ClientTask } from '../../models/Client.model.js';
import { notify } from '../notification.service.js';
import { audit } from '../../utils/audit.js';
import { invoiceTotals } from './money.js';
import User from '../../models/User.model.js';
import { hasIssuedInvoices, removeClientData, TRASH_DAYS } from './directory.js';
import { seesMoney } from './access.js';

const DAY = 86_400_000;

// Each reminder is claimed with a conditional update on a marker stored on the task or invoice,
// so it goes out once however often this runs and across restarts or several servers.
async function claim(model, doc, marker, extra = {}) {
  const res = await model.updateOne({ _id: doc._id, tenantId: doc.tenantId, [marker]: null, ...extra }, { $set: { [marker]: new Date() } });
  return res.modifiedCount === 1;
}
const release = (model, doc, marker) => model.updateOne({ _id: doc._id, tenantId: doc.tenantId }, { $unset: { [marker]: '' } });

async function remind(model, doc, marker, item) {
  if (!(await claim(model, doc, marker, item.where))) return 0;
  try {
    await notify(doc.tenantId, [item.note]);
  } catch (err) {
    await release(model, doc, marker); // try again on the next run
    throw err;
  }
  return 1;
}

async function taskReminders(now) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const tasks = await ClientTask.find({ doneAt: null, dueNotifiedAt: null, dueAt: { $gte: start, $lt: new Date(+start + DAY) } }).lean();
  let sent = 0;
  for (const task of tasks) {
    const client = await Client.findOne({ _id: task.clientId, tenantId: task.tenantId, deletedAt: null }).select('name ownerId').lean();
    const userId = task.assigneeId || client?.ownerId;
    if (!client || !userId) continue;
    sent += await remind(ClientTask, task, 'dueNotifiedAt', {
      where: { doneAt: null },
      note: {
        userId, type: 'client_task_due', title: `“${task.title}” is due today`, body: `For “${client.name}”.`,
        link: `/clients/${client._id}?tab=tasks`, dedupeKey: `client-task-due:${task._id}`,
      },
    });
  }
  return sent;
}

async function overdueInvoices(now) {
  const invoices = await ClientInvoice.find({ status: 'sent', overdueNotifiedAt: null, dueDate: { $lte: new Date(+now - DAY) } }).lean();
  let sent = 0;
  for (const invoice of invoices) {
    if (invoiceTotals(invoice, now).state !== 'overdue') continue;
    const client = await Client.findOne({ _id: invoice.clientId, tenantId: invoice.tenantId, deletedAt: null }).select('name ownerId').lean();
    if (!client) continue;
    // The owner may be role user, who never sees invoices: tell whoever created the invoice instead.
    const owner = client.ownerId ? await User.findOne({ _id: client.ownerId, tenantId: invoice.tenantId, isActive: true }).select('role').lean() : null;
    const userId = owner && seesMoney(owner) ? owner._id : invoice.createdBy;
    if (!userId) continue;
    sent += await remind(ClientInvoice, invoice, 'overdueNotifiedAt', {
      where: { status: 'sent' },
      note: {
        userId, type: 'client_invoice_overdue', title: `Invoice ${invoice.number} is overdue`, body: `“${client.name}” hasn’t paid it by its due date.`,
        link: `/clients/${client._id}?tab=invoices`, dedupeKey: `client-invoice-overdue:${invoice._id}`,
      },
    });
  }
  return sent;
}

async function purgeTrash(now) {
  const old = await Client.find({ deletedAt: { $ne: null, $lt: new Date(+now - TRASH_DAYS * DAY) } }).select('tenantId name').lean();
  let purged = 0;
  for (const client of old) {
    if (await hasIssuedInvoices(client.tenantId, client._id)) continue;
    await removeClientData(client.tenantId, client._id);
    audit({}, {
      action: 'client.purged', category: 'client', tenantId: client.tenantId, actor: { name: 'System' },
      target: { type: 'client', id: client._id, label: client.name }, summary: `Permanently deleted client “${client.name}” after ${TRASH_DAYS} days in the trash`,
    });
    purged += 1;
  }
  return purged;
}

export async function sendClientReminders({ now = new Date() } = {}) {
  const tasks = await taskReminders(now);
  const invoices = await overdueInvoices(now);
  const purged = await purgeTrash(now);
  return { tasks, invoices, purged };
}
