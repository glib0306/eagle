'use strict';

class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

// Wrap async route handlers so rejections reach the error middleware.
function wrap(fn) {
  return function (req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function httpError(status, message, details) { return new HttpError(status, message, details); }
function badRequest(message, details) { return new HttpError(400, message, details); }
function notFound(what) { return new HttpError(404, (what || 'Resource') + ' not found'); }
function conflict(message, details) { return new HttpError(409, message, details); }

module.exports = { HttpError, httpError, wrap, badRequest, notFound, conflict };
