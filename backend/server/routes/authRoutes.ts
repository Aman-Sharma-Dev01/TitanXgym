import { route } from '../services/http.ts';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { connectMongo, getMongoStatus, isMongoConnected } from '../db/mongo.ts';
import { AdminModel, RequestModel } from '../models/index.ts';
import {
  claimInitialAdmin,
  clearSessionCookie,
  needsInitialSetup,
  requireAuth,
  requireRole,
  setSessionCookie,
  signAuthToken,
  verifyAdminLogin,
  type AuthenticatedRequest,
} from '../services/authService.ts';
import { getEmailConfigStatus, sendEmailMessage } from '../services/messagingService.ts';

export const authRouter = Router();

authRouter.get('/status', route(async (_req, res) => {
  if (!isMongoConnected() && process.env.MONGODB_URI?.trim()) {
    await connectMongo();
  }
  const mongo = getMongoStatus();
  res.json({
    setupCodeRequired: Boolean(process.env.ADMIN_SETUP_CODE) || process.env.NODE_ENV === 'production',
    needsSetup: mongo.connected ? await needsInitialSetup() : false,
    mongo,
  });
}));

authRouter.post('/setup', route(async (req, res) => {
  if (!isMongoConnected()) {
    res.status(503).json({
      error: 'MongoDB is not connected. Please add MONGODB_URI in Secrets or .env.',
    });
    return;
  }
  if ((process.env.NODE_ENV === 'production' || process.env.ADMIN_SETUP_CODE) &&
      (!process.env.ADMIN_SETUP_CODE || req.body.setupCode !== process.env.ADMIN_SETUP_CODE)) {
    res.status(403).json({ error: 'Enter the owner setup code configured on the server.' }); return;
  }
  if (!(await needsInitialSetup())) {
    res.status(409).json({ error: 'Admin account is already set up. Please sign in.' });
    return;
  }
  const { name, email, password } = req.body as {
    name?: string;
    email?: string;
    password?: string;
  };

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
    res.status(400).json({ error: 'Please provide a valid admin email address.' });
    return;
  }
  if (!password || String(password).length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    return;
  }

  try {
    const admin = await claimInitialAdmin(String(name || 'TITAN X Owner'), String(email), String(password));
    const token = await signAuthToken(admin);
    setSessionCookie(req, res, token);
    res.status(201).json({ user: admin, token });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Setup failed' });
  }
}));

authRouter.post('/login', route(async (req, res) => {
  if (!isMongoConnected()) {
    res.status(503).json({
      error: 'MongoDB is not connected. Please add MONGODB_URI in Secrets or .env.',
    });
    return;
  }

  const { email, password } = req.body as { email?: string; password?: string };
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  const user = await verifyAdminLogin(String(email), String(password));
  if (!user) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const token = await signAuthToken(user);
  setSessionCookie(req, res, token);
  res.json({ user, token });
}));

authRouter.post('/logout', requireAuth, route(async (req: AuthenticatedRequest, res) => {
  await RequestModel.updateOne({ _id: 'logout:' + req.sessionId }, { expires: new Date(Date.now() + 7 * 86400000) }, { upsert: true });
  clearSessionCookie(req, res);
  res.json({ ok: true });
}));

authRouter.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.admin });
});

authRouter.post('/change-password', requireAuth, route(async (req: AuthenticatedRequest, res) => {
  if (!isMongoConnected()) {
    res.status(503).json({ error: 'MongoDB not connected.' });
    return;
  }
  const { currentPassword, newPassword } = req.body as {
    currentPassword?: string;
    newPassword?: string;
  };
  if (!currentPassword || !newPassword || String(newPassword).length < 8) {
    res.status(400).json({ error: 'Current password and new password (min 8 chars) are required.' });
    return;
  }

  const row = await AdminModel.findById(req.admin!.id);
  if (!row) {
    res.status(404).json({ error: 'Admin account not found.' });
    return;
  }

  const valid = await bcrypt.compare(String(currentPassword), row.password_hash);
  if (!valid) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }

  row.password_hash = await bcrypt.hash(String(newPassword), 10);
  row.session_version = (row.session_version || 0) + 1;
  await row.save();
  const token = await signAuthToken(req.admin!);
  setSessionCookie(req, res, token);
  res.json({ ok: true, token, message: 'Password updated successfully.' });
}));

authRouter.post('/forgot-password', route(async (req, res) => {
  if (!isMongoConnected()) {
    res.status(503).json({ error: 'MongoDB not connected.' });
    return;
  }
  const { email } = req.body as { email?: string };
  if (!email || !String(email).trim()) {
    res.status(400).json({ error: 'Email address is required.' });
    return;
  }

  const emailConfig = await getEmailConfigStatus();
  if (!emailConfig.configured) {
    res.status(503).json({
      error:
        'Email integration is not configured yet. Set Resend credentials in environment variables.',
    });
    return;
  }

  const normalized = String(email).trim().toLowerCase();
  const code = String(crypto.randomInt(100000, 1000000));
  const codeHash = crypto.createHash('sha256').update(code).digest('hex');
  const admin = await AdminModel.findOneAndUpdate({ email: normalized, $or: [
    { reset_expires_at: null }, { reset_expires_at: { $lte: new Date(Date.now() + 14 * 60000) } },
  ] }, { $set: { reset_token_hash: codeHash, reset_expires_at: new Date(Date.now() + 15 * 60000) } });
  if (admin) {
    const result = await sendEmailMessage({
      toEmail: admin.email,
      subject: 'TITAN X Admin Password Reset Code',
      bodyText: `Hello ${admin.name},\n\nYour password reset verification code is: ${code}\n\nThis code expires in 15 minutes.`,
      type: 'password_reset',
      title: 'Admin Password Reset',
    });
    if (!result.ok && !('ambiguous' in result && result.ambiguous)) {
      await AdminModel.updateOne({ _id: admin._id, reset_token_hash: codeHash }, { $unset: { reset_token_hash: 1, reset_expires_at: 1 } });
    }
  }

  res.json({
    ok: true,
    message: 'If an admin account matches that email, check your inbox for a 6-digit reset code.',
  });
}));

authRouter.post('/reset-password', route(async (req, res) => {
  if (!isMongoConnected()) {
    res.status(503).json({ error: 'MongoDB not connected.' });
    return;
  }
  const { email, code, newPassword } = req.body as {
    email?: string;
    code?: string;
    newPassword?: string;
  };
  if (!email || !code || !newPassword || String(newPassword).length < 8) {
    res.status(400).json({ error: 'Email, 6-digit code, and new password (min 8 chars) are required.' });
    return;
  }

  const normalized = String(email).trim().toLowerCase();
  const row = await AdminModel.findOne({ email: normalized });

  if (!row || !row.reset_token_hash || !row.reset_expires_at) {
    res.status(400).json({ error: 'Invalid or expired reset code.' });
    return;
  }

  if (new Date(row.reset_expires_at).getTime() < Date.now()) {
    res.status(400).json({ error: 'Reset code has expired.' });
    return;
  }

  const incomingHash = crypto.createHash('sha256').update(String(code).trim()).digest('hex');
  if (incomingHash !== row.reset_token_hash) {
    res.status(400).json({ error: 'Invalid reset code.' });
    return;
  }

  const reset = await AdminModel.updateOne({ _id: row._id, reset_token_hash: incomingHash, reset_expires_at: { $gt: new Date() } },
    { $set: { password_hash: await bcrypt.hash(String(newPassword), 10), reset_token_hash: null, reset_expires_at: null }, $inc: { session_version: 1 } });
  if (!reset.modifiedCount) { res.status(400).json({ error: 'Invalid or expired reset code.' }); return; }

  res.json({ ok: true, message: 'Password reset successful. You can now log in.' });
}));

// Role-based architecture for future receptionist access (owner-only)
authRouter.get('/staff', requireAuth, requireRole('owner'), route(async (_req, res) => {
  const rows = (await AdminModel.find().select('name email role created_at').sort({ _id: 1 }).lean()) as Array<
    Record<string, unknown>
  >;
  res.json({
    staff: rows.map((r) => ({
      id: String(r._id),
      name: r.name,
      email: r.email,
      role: r.role,
      created_at: r.created_at,
    })),
  });
}));

authRouter.post('/staff', requireAuth, requireRole('owner'), route(async (req, res) => {
  const { name, email, password, role } = req.body as {
    name?: string;
    email?: string;
    password?: string;
    role?: string;
  };
  if (!name || !email || !password || String(password).length < 8) {
    res.status(400).json({ error: 'Name, valid email, and password (min 8 chars) are required.' });
    return;
  }
  if (!['owner','receptionist'].includes(String(role)) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Choose a valid role and email.' }); return;
  }
  const safeRole = role;
  const normalized = String(email).trim().toLowerCase();
  const exists = await AdminModel.findOne({ email: normalized }).lean();
  if (exists) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }
  const hash = await bcrypt.hash(String(password), 10);
  const created = await AdminModel.create({
    name: String(name).trim(),
    email: normalized,
    password_hash: hash,
    role: safeRole,
  });
  res.status(201).json({
    id: String(created._id),
    name: created.name,
    email: created.email,
    role: safeRole,
  });
}));
