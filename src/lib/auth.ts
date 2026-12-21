import { betterAuth } from "better-auth";
import { client, db } from "../app/config/db.js";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";


export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,

    trustedOrigins: [
  "http://localhost:3000",
  "http://localhost:5000",
],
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