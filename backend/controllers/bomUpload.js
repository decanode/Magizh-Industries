// BOM Excel upload endpoints. Malformed files are always a 400 with a message, never a stack trace.
const BomUploadService = require('../services/BomUploadService');
const { respondWithError } = require('./bom');

const service = new BomUploadService();
const actorOf = (req) => ({ email: req.user?.email, userId: req.user?.userId });

exports.downloadTemplate = async (req, res) => {
  try {
    const buffer = service.template();
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="bom-upload-template.xlsx"',
      'Content-Length': buffer.length
    });
    res.status(200).send(buffer);
  } catch (error) {
    respondWithError(res, error, 'Failed to build the template');
  }
};

exports.previewUpload = async (req, res) => {
  try {
    res.status(200).json(await service.preview(req.body));
  } catch (error) {
    respondWithError(res, error, 'Failed to read the upload');
  }
};

exports.commitUpload = async (req, res) => {
  try {
    res.status(200).json(await service.commit(req.body, actorOf(req)));
  } catch (error) {
    respondWithError(res, error, 'Failed to save the upload');
  }
};
