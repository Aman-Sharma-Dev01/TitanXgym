import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import type { RequestHandler, Request, Response, NextFunction } from 'express';
import { isMongoConnected } from '../db/mongo.ts';
import { RequestModel } from '../models/index.ts';
import type { AuthenticatedRequest } from './authService.ts';

export function route(handler: RequestHandler): RequestHandler {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

export function rateLimit(max: number, windowMs: number): RequestHandler {
  const clients = new Map<string, { count: number; until: number }>();
  const timer = setInterval(() => {
    for (const [key, value] of clients) if (value.until <= Date.now()) clients.delete(key);
  }, windowMs);
  timer.unref();
  return (req, res, next) => {
    const key = req.ip || 'unknown';
    let value = clients.get(key);
    if (!value || value.until <= Date.now()) {
      value = { count: 0, until: Date.now() + windowMs };
      clients.set(key, value);
    }
    if (++value.count > max) {
      res.set('Retry-After', String(Math.ceil((value.until - Date.now()) / 1000))).status(429).json({ error: 'Too many requests. Please try again shortly.' });
    } else next();
  };
}

interface Reply { status(code: number): Reply; json(body: unknown): void }
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

// Commit business writes, outbox entries and the replayable response together.
export function mutation(handler: (req: AuthenticatedRequest, reply: Reply) => Promise<void>): RequestHandler {
  return route(async (req: AuthenticatedRequest, res) => {
    if (!isMongoConnected()) { res.status(503).json({ error: 'The database is starting up. Please retry shortly.' }); return; }
    const key = req.get('Idempotency-Key');
    if (key && !/^[a-zA-Z0-9_-]{8,128}$/.test(key)) {
      res.status(400).json({ error: 'Invalid request identifier.' }); return;
    }
    const fingerprint = digest(JSON.stringify(req.body || {}));
    const scope = [req.admin?.id || req.ip, req.method, req.originalUrl];
    const id = digest(JSON.stringify([...scope, key || fingerprint]));
    const expires = new Date(Date.now() + (key ? 86400000 : 5000));
    const replay = async () => {
      const saved = await RequestModel.findOne({ _id: id, expires: { $gt: new Date() } }).lean();
      if (!saved) return false;
      if (saved.fingerprint !== fingerprint) res.status(409).json({ error: 'Request identifier already used for different data.' });
      else res.status(saved.code).json(saved.result);
      return true;
    };
    if (await replay()) return;
    let code = 200;
    let result: unknown;
    try {
      await mongoose.connection.transaction(async () => {
        code = 200;
        await RequestModel.deleteOne({ _id: id, expires: { $lte: new Date() } });
        await RequestModel.create({ _id: id, fingerprint, expires });
        await handler(req, {
          status(status) { code = status; return this; },
          json(body) { result = body; },
        });
        await RequestModel.updateOne({ _id: id }, { $set: { code, result } });
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000 && await replay()) return;
      throw error;
    }
    res.status(code).json(result);
  });
}

export function apiError(error: { status?: number; name?: string; code?: number }, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) { next(error); return; }
  const status = error.code === 11000 ? 409 : error.name === 'ValidationError' || error.name === 'CastError' ? 400 : error.status || 500;
  if (status >= 500) console.error('API request failed', _req.method, _req.route?.path || _req.path, error.name, error.code);
  res.status(status).json({ error: status === 409 ? 'A matching record already exists. Refresh to see the latest data.' :
    status === 413 ? 'The uploaded file is too large.' : status === 400 ? 'Please check the submitted values.' :
    'The service could not complete this request. Please try again.' });
}
