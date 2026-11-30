// BOM endpoints (admin only, see routes/bom.js). Services throw BomError for business problems.
const { BomError } = require('../utils/bomValidation');
const BomProductService = require('../services/BomProductService');
const BomVariantService = require('../services/BomVariantService');
const BomTrackerService = require('../services/BomTrackerService');

const products = new BomProductService();
const variants = new BomVariantService();
const tracker = new BomTrackerService();

const STATUS_CODES = {
  VALIDATION: 400, TOO_LARGE: 400, NOT_FOUND: 404,
  STALE_REVISION: 409, SHARED_VARIANT: 409, IN_USE: 409, CONFLICT: 409, ARCHIVED: 409
};

const respondWithError = (res, error, fallbackMessage) => {
  if (error instanceof BomError) {
    const body = { message: error.message, code: error.code };
    if (error.details !== undefined) body.details = error.details;
    if (error.errors !== undefined) body.errors = error.errors;
    return res.status(STATUS_CODES[error.code] || 400).json(body);
  }
  console.error(fallbackMessage, error);
  return res.status(500).json({ message: fallbackMessage });
};

const actorOf = (req) => ({ email: req.user?.email, userId: req.user?.userId });
const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

const handler = (fallback, work) => async (req, res) => {
  try {
    await work(req, res);
  } catch (error) {
    respondWithError(res, error, fallback);
  }
};

exports.respondWithError = respondWithError;

exports.listProducts = handler('Failed to load SYCDs', async (req, res) => {
  res.status(200).json({ items: await products.list({ search: req.query.search || '', status: req.query.status || undefined }) });
});
exports.createProduct = handler('Failed to create SYCD', async (req, res) => {
  res.status(201).json({ item: await products.create(bodyOf(req), actorOf(req)) });
});
exports.getProduct = handler('Failed to load SYCD', async (req, res) => {
  res.status(200).json({ item: await products.get(req.params.sycdCode) });
});
exports.updateProduct = handler('Failed to update SYCD', async (req, res) => {
  res.status(200).json({ item: await products.update(req.params.sycdCode, bodyOf(req), actorOf(req)) });
});
exports.archiveProduct = handler('Failed to archive SYCD', async (req, res) => {
  res.status(200).json({ item: await products.archive(req.params.sycdCode, actorOf(req)) });
});
exports.productRevisions = handler('Failed to load revisions', async (req, res) => {
  res.status(200).json({ items: await products.revisions(req.params.sycdCode) });
});

exports.listVariants = handler('Failed to load variants', async (req, res) => {
  res.status(200).json({ items: await variants.list({ ecCode: req.query.ecCode || undefined, status: req.query.status || undefined }) });
});
exports.getVariant = handler('Failed to load variant', async (req, res) => {
  res.status(200).json(await variants.get(req.params.variantId));
});
exports.createVariant = handler('Failed to create variant', async (req, res) => {
  res.status(201).json({ item: await variants.create(bodyOf(req), actorOf(req)) });
});
exports.updateVariant = handler('Failed to update variant', async (req, res) => {
  res.status(200).json({ item: await variants.update(req.params.variantId, bodyOf(req), actorOf(req)) });
});
exports.cloneVariant = handler('Failed to clone variant', async (req, res) => {
  res.status(201).json({ item: await variants.clone(req.params.variantId, bodyOf(req), actorOf(req)) });
});
exports.archiveVariant = handler('Failed to archive variant', async (req, res) => {
  res.status(200).json({ item: await variants.archive(req.params.variantId, actorOf(req)) });
});
exports.matchVariants = handler('Failed to match variants', async (req, res) => {
  res.status(200).json({ items: await variants.match(bodyOf(req)) });
});

exports.getTracker = handler('Failed to calculate requirements', async (req, res) => {
  res.status(200).json(await tracker.tracker(req.params.sycdCode, req.query.units));
});
exports.trackerSummary = handler('Failed to calculate the summary', async (req, res) => {
  res.status(200).json(await tracker.summary(bodyOf(req).plans));
});
