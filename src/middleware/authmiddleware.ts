
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { RequestHandler } from "express";

interface AuthUser {
  id: string;
  email: string;
  name: string;
  image?: string | null;
  role?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const authBaseURL = process.env.BETTER_AUTH_URL;

if (!authBaseURL) {
  throw new Error("BETTER_AUTH_URL is missing");
}

const JWKS = createRemoteJWKSet(
  new URL("/api/auth/jwks", authBaseURL)
);

// Verify a raw JWT and return the user claims, or null when the token is
// valid but carries no usable user id.
async function verifyJwtToken(token: string): Promise<AuthUser | null> {
  const { payload } = await jwtVerify(token, JWKS, {
    issuer: authBaseURL,
    audience: authBaseURL,
  });

  const userId =
    typeof payload.id === "string"
      ? payload.id
      : payload.sub;

  if (!userId) {
    return null;
  }

  return {
    id: userId,
    email:
      typeof payload.email === "string" ? payload.email : "",
    name:
      typeof payload.name === "string" ? payload.name : "",
    role:
      typeof payload.role === "string" ? payload.role : undefined,
  };
}

// Verify JWT token
export const verifyToken: RequestHandler = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    const token = authHeader.slice(7);

    const user = await verifyJwtToken(token);

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Invalid token",
      });
    }

    req.user = user;

    next();
  } catch (error) {
    console.error("JWT verification failed:", error);

    return res.status(401).json({
      success: false,
      message: "Invalid or expired token",
    });
  }
};

// Verify JWT token when one is supplied, but let anonymous requests through.
// A supplied token that is malformed, invalid or expired is rejected.
export const optionalVerifyToken: RequestHandler = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (authHeader === undefined) {
    return next();
  }

  if (!authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired token",
    });
  }

  try {
    const user = await verifyJwtToken(authHeader.slice(7));

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired token",
      });
    }

    req.user = user;

    next();
  } catch (error) {
    console.error("JWT verification failed:", error);

    return res.status(401).json({
      success: false,
      message: "Invalid or expired token",
    });
  }
};

// Verify user role
export const verifyRole = (...allowedRoles: string[]): RequestHandler => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    if (!req.user.role || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission",
      });
    }

    next();
  };
};

export const verifyCustomer = verifyRole("customer");
export const verifyManager = verifyRole("manager");
export const verifyAdmin = verifyRole("admin");
