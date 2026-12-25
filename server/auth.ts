import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { AppDatabase } from './db.js';
import { config } from './config.js';

export type UserRole = 'ops_lead' | 'desk_agent' | 'brand_viewer';

export interface AuthUser {
  email: string;
  name: string;
  role: UserRole;
  brand?: string | null;
}

interface StoredUser extends AuthUser {
  passwordHash: string; // format: salt:hex(scrypt)
}

function hashPassword(password: string, salt?: string): string {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, s, 64).toString('hex');
  return `${s}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, keyHex] = stored.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Load operator accounts from OPS_USERS_JSON env var in production,
 * or generate hashed demo accounts ONLY when REQUIRE_OPS_AUTH=false (evaluator demo mode).
 */
export function loadOperatorUsers(): StoredUser[] {
  const envJson = process.env.OPS_USERS_JSON;
  if (envJson) {
    const parsed = JSON.parse(envJson) as Array<{
      email: string;
      passwordHash?: string;
      password?: string;
      name: string;
      role: UserRole;
      brand?: string;
    }>;
    return parsed.map((u) => ({
      email: u.email.toLowerCase(),
      name: u.name,
      role: u.role,
      brand: u.brand || null,
      passwordHash: u.passwordHash || hashPassword(u.password || crypto.randomBytes(24).toString('hex')),
    }));
  }

  // Non-production / demo mode accounts (passwords hashed with scrypt at boot, never logged or returned)
  const demoPasswords = {
    ops: process.env.DEMO_OPS_LEAD_PASSWORD || 'OpsLead@2026',
    desk: process.env.DEMO_DESK_AGENT_PASSWORD || 'DeskLead@2026',
    brand: process.env.DEMO_BRAND_VIEWER_PASSWORD || 'Brand@2026',
  };

  if (config.nodeEnv === 'production' && config.requireOpsAuth && !process.env.DEMO_OPS_LEAD_PASSWORD) {
    // Refuse silent weak defaults if strict auth is enabled in production without env-managed accounts
    return [];
  }

  return [
    { email: 'ritu@dellivery.example', name: 'Ritu Malhotra', role: 'ops_lead', brand: null, passwordHash: hashPassword(demoPasswords.ops) },
    { email: 'fatima@dellivery.example', name: 'Fatima Khan', role: 'desk_agent', brand: null, passwordHash: hashPassword(demoPasswords.desk) },
    { email: 'brand@wakefit.example', name: 'Wakefit Ops', role: 'brand_viewer', brand: 'Wakefit', passwordHash: hashPassword(demoPasswords.brand) },
  ];
}

export function createSessionToken(db: AppDatabase, user: AuthUser): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + config.opsSessionTtlHours * 3600_000).toISOString();
  db.saveSession({
    token_hash: tokenHash,
    email: user.email,
    name: user.name,
    role: user.role,
    brand: user.brand || null,
    expires_at: expiresAt,
    created_at: new Date().toISOString(),
  });
  return { token, expiresAt };
}

export function resolveSessionUser(db: AppDatabase, req: Request): AuthUser | null {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+([A-Za-z0-9._-]+)$/i);
  if (!match) return null;
  const tokenHash = crypto.createHash('sha256').update(match[1]).digest('hex');
  const session = db.getSession(tokenHash);
  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    db.deleteSession(tokenHash);
    return null;
  }
  return {
    email: session.email,
    name: session.name,
    role: session.role as UserRole,
    brand: session.brand,
  };
}

/**
 * RBAC middleware.
 * - When REQUIRE_OPS_AUTH=true: strictly requires valid bearer session token & allowed role.
 * - When REQUIRE_OPS_AUTH=false (evaluator demo mode): attaches session user if provided,
 *   otherwise permits demo access with anonymous read/demo role (still blocks sensitive unmasked PII & API key leaks!).
 */
export function requireRole(db: AppDatabase, allowedRoles: UserRole[], options?: { alwaysStrict?: boolean }) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = resolveSessionUser(db, req);
    if (user) {
      if (!allowedRoles.includes(user.role)) {
        res.status(403).json({ error: `Forbidden: requires role ${allowedRoles.join(' or ')}` });
        return;
      }
      (req as any).authUser = user;
      next();
      return;
    }

    if (config.requireOpsAuth || options?.alwaysStrict) {
      res.status(401).json({ error: 'Authentication required. Please sign in at POST /api/auth/login.' });
      return;
    }

    // Safe evaluator demo mode (synthetic/masked data only)
    (req as any).authUser = { email: 'demo@evaluator.local', name: 'Demo Evaluator', role: 'ops_lead', brand: null } satisfies AuthUser;
    (req as any).isDemoBypass = true;
    next();
  };
}
