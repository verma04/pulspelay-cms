import { NextFunction, Request, Response } from "express";
import { URL } from "url";

export const DEFAULT_ALLOWED_IPS = ["159.89.175.14"];

export const DEFAULT_ALLOWED_ORIGINS = [
  "https://admin.pulseplaydigital.com",
  "https://pulseplaydigital.com",
  "https://www.pulseplaydigital.com",
  "http://159.89.175.14",
  "https://159.89.175.14",
];

const PRIVATE_PROXY_PREFIXES = [
  "127.",
  "10.",
  "192.168.",
  "172.16.",
  "172.17.",
  "172.18.",
  "172.19.",
  "172.20.",
  "172.21.",
  "172.22.",
  "172.23.",
  "172.24.",
  "172.25.",
  "172.26.",
  "172.27.",
  "172.28.",
  "172.29.",
  "172.30.",
  "172.31.",
];

export function isProductionEnv(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.NODE_ENV) {
    return env.NODE_ENV.trim().toLowerCase() !== "development";
  }
  if (env.ENABLE_GRAPHQL_PLAYGROUND === "true") {
    return false;
  }
  // Fail closed: if NODE_ENV is unset on the server, keep Studio/Playground blocked
  return true;
}

export function normalizeIp(ip?: string): string {
  if (!ip) return "";
  const trimmed = ip.trim();
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

export function normalizeOrigin(origin?: string): string {
  if (!origin) return "";
  return origin.trim().replace(/\/+$/, "").toLowerCase();
}

export function parseEnvList(
  value: string | undefined,
  fallback: string[]
): string[] {
  if (!value || !value.trim()) {
    return fallback;
  }
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function getAllowedIps(env: NodeJS.ProcessEnv = process.env): string[] {
  return parseEnvList(env.ALLOWED_IPS, DEFAULT_ALLOWED_IPS).map(normalizeIp);
}

export function getAllowedOrigins(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  return parseEnvList(env.ALLOWED_ORIGINS, DEFAULT_ALLOWED_ORIGINS).map(
    normalizeOrigin
  );
}

export function parseTrustProxy(
  value?: string
): boolean | number | string {
  if (!value || !value.trim()) {
    return "loopback, linklocal, uniquelocal";
  }
  const trimmed = value.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function isLocalOrPrivateProxyIp(ip: string): boolean {
  if (!ip) return false;
  if (ip === "::1") return true;
  return PRIVATE_PROXY_PREFIXES.some((prefix) => ip.startsWith(prefix));
}

export function getClientIp(req: Request): string {
  const reqIp = normalizeIp(req.ip || req.socket?.remoteAddress);
  const realIpHeader = req.headers["x-real-ip"];
  const realIp = normalizeIp(
    Array.isArray(realIpHeader) ? realIpHeader[0] : realIpHeader
  );

  // Only trust X-Real-IP when Express resolved a local/private reverse-proxy IP
  // (e.g., Nginx set X-Real-IP without X-Forwarded-For).
  if (realIp && isLocalOrPrivateProxyIp(reqIp)) {
    return realIp;
  }

  return reqIp;
}

export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: string[],
  allowedIps: string[]
): boolean {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;

  if (allowedOrigins.indexOf(normalized) !== -1) {
    return true;
  }

  // Allow http(s)://<allowed-ip>[:port] (e.g. http://159.89.175.14:3000)
  try {
    const parsed = new URL(normalized);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      allowedIps.indexOf(hostname) !== -1
    ) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

export function createGraphqlProductionGuard(
  isProduction: boolean,
  allowedIps: string[],
  allowedOrigins: string[]
) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isProduction) {
      return next();
    }

    // Block GraphQL Playground / Apollo Sandbox and GET-based GraphQL queries in production
    if (req.method === "GET" || req.method === "HEAD") {
      return res.status(403).json({
        error: "GraphQL Playground and GET requests are disabled in production.",
      });
    }

    const originHeader = req.headers.origin;
    const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
    const originAllowed = isOriginAllowed(origin, allowedOrigins, allowedIps);

    // Let allowed browser preflight requests continue to CORS middleware
    if (req.method === "OPTIONS") {
      if (originAllowed) {
        return next();
      }
      return res.status(403).json({
        error: "Forbidden: origin is not allowed.",
      });
    }

    // Browser requests include an Origin header: only allow approved frontend origins
    if (origin) {
      if (originAllowed) {
        return next();
      }
      return res.status(403).json({
        error:
          "Forbidden: origin is not allowed to access GraphQL in production.",
      });
    }

    // Non-browser / server-to-server requests (no Origin): only allow approved IPs
    const clientIp = getClientIp(req);
    if (allowedIps.indexOf(clientIp) !== -1) {
      return next();
    }

    return res.status(403).json({
      error:
        "Forbidden: direct GraphQL API access is restricted in production.",
    });
  };
}

export function createGraphqlCorsOptions(
  isProduction: boolean,
  allowedIps: string[],
  allowedOrigins: string[]
) {
  if (!isProduction) {
    return {
      origin: true,
      credentials: true,
    };
  }

  return {
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void
    ) => {
      // Requests without an Origin header are already verified by the IP allowlist guard
      if (!origin || isOriginAllowed(origin, allowedOrigins, allowedIps)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
  };
}
