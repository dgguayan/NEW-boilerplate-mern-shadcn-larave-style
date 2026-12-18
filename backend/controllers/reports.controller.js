import { catalogFor, tabsFor } from '../services/reports/catalog.js';
import { runQuery } from '../services/reports/engine.js';
import '../services/reports/datasets/clients.js';
import '../services/reports/datasets/sales.js';
import '../services/reports/datasets/work.js';
import '../services/reports/datasets/content.js';
import { overview as buildOverview } from '../services/reports/overview.js';
import { seesMoney } from '../services/clients/access.js';
import * as apiResponse from '../utils/apiResponse.js';

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    next(err);
  }
};

export const catalog = handle(async (req, res) => {
  apiResponse.success(res, { datasets: catalogFor(req.user), seesMoney: seesMoney(req.user), tabs: tabsFor(req.user) });
});

export const query = handle(async (req, res) => {
  apiResponse.success(res, await runQuery(req.user, req.body));
});

export const overview = handle(async (req, res) => {
  apiResponse.success(res, await buildOverview(req.user, req.query));
});
