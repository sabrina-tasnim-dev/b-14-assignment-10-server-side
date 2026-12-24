import { betterAuth } from "better-auth";
import { client, db } from "../app/config/db.js";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { TRUSTED_ORIGINS } from "./allowedOrigins.js";


// Cookie protocol for this deployment. Better Auth decides both the cookie
// name prefix (`__Secure-`) and the `Secure` attribute from this flag, and it
// uses the very same resolved value when a session cookie is read back, so the
// name created on login always matches the name validated on get-session.
// HTTPS (production) -> `__Secure-better-auth.session_token` + Secure,
// HTTP (local)       -> `better-auth.session_token`.
const useSecureCookies = process.env.BETTER_AUTH_URL
  ? process.env.BETTER_AUTH_URL.startsWith("https://")
  : process.env.NODE_ENV === "production";

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,

  advanced: {
    useSecureCookies,
    // The client (b-14-assignment-10-client-side.vercel.app) and this API are
    // separate `*.vercel.app` hosts. `vercel.app` is a public suffix, so the two
    // are different sites: a `SameSite=Lax` cookie is never attached to the
    // browser's cross-site fetch of /api/auth/get-session or /api/auth/token,
    // which made production sessions vanish right after a successful login
    // (localhost is same-site, so Lax worked there). `SameSite=None` is only
    // accepted together with the `Secure` flag enabled above, and CSRF stays
    // covered by Better Auth's trustedOrigins + Fetch Metadata origin checks.
    // crossSubDomainCookies is deliberately not used: it would require
    // `Domain=vercel.app`, which browsers reject because vercel.app is a
    // public suffix (only valid with a shared parent domain such as example.com).
    defaultCookieAttributes: {
      sameSite: useSecureCookies ? "none" : "lax",
    },
  },

  // Exact production origin, this project's Vercel preview wildcard
  // (https://b-14-assignment-10-client-side-*.vercel.app) and localhost.
  // Origin/CSRF protection stays enabled — never `*` or bare `*.vercel.app`.
  trustedOrigins: TRUSTED_ORIGINS,
  database: mongodbAdapter(db, {
    client,
  }),
    emailAndPassword: { 
    enabled: true, 
  }, 
  socialProviders: { 
    google: { 
      clientId: process.env.GOOGLE_CLIENT_ID!,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    }, 
  },
  user: {
  additionalFields: {
    role: {
      type: "string",
      required: false,
      defaultValue: "customer",
      input: false,
    },
  },
},
  plugins: [jwt()]
    // jwt({
    //   jwt: {
    //     definePayload: ({ user }) => ({
    //       id: user.id,
    //        name: user.name,
    //       email: user.email,
    //       role: user.role,
    //     }),
    //   },
    // }),
  ,
});