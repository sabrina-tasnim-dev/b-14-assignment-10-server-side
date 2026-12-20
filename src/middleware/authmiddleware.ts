import { createRemoteJWKSet, jwtVerify } from "jose";
import type { RequestHandler } from "express";
import { auth } from "../lib/auth.js";

declare global {
  namespace Express {
    interface Request {
      user?: typeof auth.$Infer.Session.user;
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

// Verify logged-in user
export const verifyToken: RequestHandler = async (req, res, next) => {
  try {
   const authHeader = req.headers.authorization;

     if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }
  const token = authHeader.split(" ")[1];

   const { payload } = await jwtVerify(token, JWKS, {
      issuer: authBaseURL,
      audience: authBaseURL,
    });

       const userId =
      typeof payload.id === "string" ? payload.id : payload.sub;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Invalid token",
      });
    }
    req.user = {
        ...auth.$Infer.Session.user,
      id: userId,
      email: typeof payload.email === "string" ? payload.email : "",
      name: typeof payload.name === "string" ? payload.name : "",
      role: typeof payload.role === "string" ? payload.role : undefined,
    };

    next();
  } catch {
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
