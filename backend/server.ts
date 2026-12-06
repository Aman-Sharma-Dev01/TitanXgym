import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { webhooks } from './server/routes/webhooks.ts';
import { apiError, rateLimit, route } from './server/services/http.ts';
import { connectMongo, getMongoStatus } from './server/db/mongo.ts';
import { adminRouter } from './server/routes/adminRoutes.ts';
import { authRouter } from './server/routes/authRoutes.ts';
import { publicRouter } from './server/routes/publicRoutes.ts';
import { startScheduler, schedulerTick } from './server/services/schedulerService.ts';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    const productionOrigins = [
      'https://titanxfbd.in',
      'https://www.titanxfbd.in',
      'https://titanxgym.pages.dev',
    ];
    const allowedOrigins = [
      ...productionOrigins,
      process.env.APP_URL?.trim(),
      process.env.FRONTEND_URL?.trim(),
      process.env.CORS_ORIGIN?.trim(),
    ].flatMap((value) => value?.split(',').map((entry) => entry.trim().replace(/\/$/, '')) || [])
      .filter((value): value is string => Boolean(value));
    const sameOrigin = origin === req.protocol + '://' + req.get('host');
    const devOrigin = process.env.NODE_ENV !== 'production' && ['localhost','127.0.0.1'].includes(req.hostname) &&
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || '');
    const allowed = !origin || sameOrigin || devOrigin || allowedOrigins.includes(origin);

    if (origin && allowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With, Idempotency-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(allowed ? 204 : 403);
      return;
    }
    if (origin && !allowed && !['GET','HEAD'].includes(req.method)) { res.sendStatus(403); return; }
    next();
  });
  app.use('/api/webhooks', webhooks);
  app.use('/api/public/webhooks', webhooks);
  const authLimit = rateLimit(25, 15 * 60000);
  app.use('/api/auth', (req, res, next) => req.method === 'POST' ? authLimit(req, res, next) : next());
  app.use('/api/public/contact', rateLimit(8, 60000));
  app.use('/api/admin', rateLimit(360, 60000));
  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'titanx-api',
      database: 'mongodb',
      mongo: getMongoStatus(),
    });
  });

  app.use('/api/public', publicRouter);
  app.post('/api/jobs/notifications', route(async (req, res) => {
    const secret = process.env.SCHEDULER_SECRET;
    const incoming = Buffer.from(req.get('Authorization') || '');
    const expected = Buffer.from('Bearer ' + secret);
    if (!secret || incoming.length !== expected.length || !timingSafeEqual(incoming, expected)) { res.sendStatus(403); return; }
    if (!await connectMongo()) { res.sendStatus(503); return; }
    await schedulerTick();
    res.json({ ok: true });
  }));
  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);

  app.use(apiError);
  return app;
}

async function startServer(): Promise<void> {
  if (process.env.NODE_ENV === 'production' && (process.env.JWT_SECRET?.trim().length || 0) < 16) {
    throw new Error('Set a persistent JWT_SECRET of at least 16 characters.');
  }
  await connectMongo();
  startScheduler();
  const app = createApp();
  const port = Number(process.env.PORT || 3001);
  app.listen(port, '0.0.0.0', () => {
    console.log(`TITAN X API server running on http://0.0.0.0:${port}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void startServer();
