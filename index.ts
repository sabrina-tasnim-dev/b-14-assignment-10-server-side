import express from "express";
import cors from"cors";
import 'dotenv/config';
import { isAllowedOrigin } from "./src/lib/allowedOrigins.js";
import { connectToMongoDB } from "./src/app/config/db.js";
import { auth } from "./src/lib/auth.js";
import { toNodeHandler } from "better-auth/node";
import categoryRoutes from "./src/routes/categoryRoutes.js";
import packageRoutes from "./src/routes/packageRoutes.js";
import bookingRoutes from "./src/routes/bookingRoutes.js";
import menuCategoryRoutes from "./src/routes/manuCategoryRoutes.js";
import reviewRoutes from "./src/routes/reviewRoutes.js";
import managerApplicationRoutes from "./src/routes/managerApplicationRoutes.js";
import userRoutes from "./src/routes/userRoutes.js";
import paymentRoutes from "./src/routes/paymentRoutes.js";
import { createIndexes } from "./src/app/config/indexes.js";
import { errorHandler } from "./src/middleware/errorHandler.js";
import uploadRoutes from "./src/routes/uploadRoutes.js";
import aiRoutes from "./src/routes/aiRoutes.js";


const app = express();

// Strict allowlist: exact production origin (FRONTEND_URL), this project's
// Vercel preview origins (anchored pattern), and localhost. Only a validated
// origin is reflected in Access-Control-Allow-Origin; any other origin gets
// no CORS grant at all. Never `*`, never bare `*.vercel.app`.
app.use(cors({
  origin: (origin, callback) => {
    callback(null, isAllowedOrigin(origin) ? origin : false);
  },
  credentials: true,
}
));
app.use(express.json());

app.use("/api/auth/", async (req, res) => {
  try {
    console.log("AUTH ROUTE HIT:", req.originalUrl);
    const response = await auth.handler(
      
      new Request(
        `${process.env.BETTER_AUTH_URL}${req.originalUrl}`,
        {
          method: req.method,
          headers: new Headers(req.headers as Record<string, string>),
          ...(req.method !== "GET" && req.method !== "HEAD"
            ? { body: JSON.stringify(req.body ?? {}) }
            : {}),
            
        }
      )
    );
    console.log("BETTER AUTH STATUS:", response.status);

    res.status(response.status);

    // A Better Auth response can carry several Set-Cookie headers (session
    // token + dont_remember expiry + session cleanup). Express' setHeader
    // replaces the previous value, so copying them one by one silently kept
    // only the last one and dropped the session cookie itself. Collect them
    // and write the whole array at once, exactly like better-auth/node does.
    const setCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [];

    response.headers.forEach((value, key) => {
      if (key.toLowerCase() === "set-cookie") {
        if (setCookies.length === 0) setCookies.push(value);
        return;
      }
      res.setHeader(key, value);
    });

    if (setCookies.length > 0) {
      res.setHeader("Set-Cookie", setCookies);
    }

    res.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error("Auth handler error:", error);
    res.status(500).json({ message: "Authentication failed" });
  }
});


const PORT = process.env.PORT || 5000;

app.get("/", (req, res) => {
  res.send("CaterPro Backend is Running!");
});

app.use("/api/categories", categoryRoutes);

app.use("/api/packages", packageRoutes);

app.use("/api/bookings", bookingRoutes);

app.use("/api/payments", paymentRoutes);

app.use("/api/menu-categories", menuCategoryRoutes);
app.use("/api/reviews", reviewRoutes);

app.use("/api/manager-applications", managerApplicationRoutes);

app.use("/api/users", userRoutes);

app.use("/api/uploads", uploadRoutes);

app.use("/api/ai", aiRoutes);

const startServer=async()=>{
  try{
    const db=await connectToMongoDB();
    app.locals.db=db;

await createIndexes(db);

    app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
  }
  catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }

}
app.use(errorHandler);

startServer();

// Vercel (@vercel/node) needs the Express app as the module handler. Without
// a default export it looks for one captured via `app.listen()` during import,
// but listen only runs inside async `startServer()` after MongoDB connects —
// so the runtime never obtains a handler and every request fails with
// FUNCTION_INVOCATION_FAILED (production-only; local `tsx`/`nodemon` still
// binds via listen). The default export makes the handler available
// synchronously regardless of listen timing.
export default app;



