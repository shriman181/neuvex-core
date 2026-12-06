// Cloudflare Pages Function: every /api request goes to the Console's Hono app.
import { handle } from "hono/cloudflare-pages";
import { createApp } from "../../src/server/app.js";

export const onRequest = handle(createApp());
