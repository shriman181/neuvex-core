// Inboxly: the made-up email product used by the sample workspace and the Playground.
// Its three primitives and contracts match the Playground's demo vendor exactly.

import type { ContractRules } from "@neuvex/contracts";

export interface SamplePrimitive {
  name: string;
  description: string;
  method: "get" | "patch";
  path: string;
  operationId: string;
  responseFields: string[];
  rules: ContractRules;
}

export const SAMPLE_PRIMITIVES: SamplePrimitive[] = [
  {
    name: "email.list_messages",
    description: "List messages in a folder, newest first.",
    method: "get",
    path: "/folders/{folder}/messages",
    operationId: "listMessages",
    responseFields: ["id", "from", "subject", "snippet", "received_at", "labels", "body", "thread_token"],
    rules: { allow: { actions: ["read"], fields: ["id", "from", "subject", "received_at", "labels"] }, redact: ["from.address"], rateLimit: 120 },
  },
  {
    name: "email.get_message",
    description: "Read one message, including its body.",
    method: "get",
    path: "/messages/{id}",
    operationId: "getMessage",
    responseFields: ["id", "from", "to", "subject", "body", "received_at", "labels", "headers"],
    rules: {
      allow: { actions: ["read"], fields: ["id", "from", "subject", "body", "received_at"] },
      deny: { fields: ["headers"] },
      redact: ["from.address"],
      rateLimit: 60,
    },
  },
  {
    name: "email.update_labels",
    description: "Add or remove labels on a message. Cannot send, move or delete.",
    method: "patch",
    path: "/messages/{id}/labels",
    operationId: "updateLabels",
    responseFields: ["id", "labels"],
    rules: { allow: { actions: ["update"], fields: ["labels"] }, deny: { actions: ["send", "delete", "move"] }, rateLimit: 30 },
  },
];

export const SAMPLE_INBOX = [
  {
    id: "msg_1042",
    from: { name: "Priya Nair", address: "priya@northwind.example" },
    subject: "Q4 budget review",
    received_at: "2026-11-25T09:14:00Z",
    labels: ["finance"],
    body: "Hi team, the draft budget is attached. Numbers are confidential until Friday.",
    thread_token: "tt_9f2c41d7",
  },
  {
    id: "msg_1043",
    from: { name: "Lucas Martin", address: "lucas@contoso.example" },
    subject: "Lunch on Friday?",
    received_at: "2026-11-25T11:02:00Z",
    labels: [],
    body: "Are you free on Friday? The new place near the office.",
    thread_token: "tt_1a7b88e0",
  },
];

export const SAMPLE_MESSAGE = {
  id: "msg_1042",
  from: { name: "Priya Nair", address: "priya@northwind.example" },
  subject: "Q4 budget review",
  body: "Hi team, the draft budget is attached. Numbers are confidential until Friday.",
  received_at: "2026-11-25T09:14:00Z",
  headers: { Received: "from mx1.northwind.example", "DKIM-Signature": "v=1; a=rsa-sha256; d=northwind.example" },
};

/** Sample data the test bench offers for a primitive, by name. */
export function sampleDataFor(primitive: string): unknown {
  if (primitive === "email.list_messages") return SAMPLE_INBOX;
  if (primitive === "email.get_message") return SAMPLE_MESSAGE;
  if (primitive === "email.update_labels") return { id: "msg_1042", labels: ["finance", "q4"] };
  return { id: "example_1" };
}

/**
 * The Playground's scenarios. Run through the real gateway when a sample is added, so
 * its audit log starts with real decisions.
 */
export const SAMPLE_SCENARIOS: Array<{ primitive: string; action: string; fields?: string[]; data?: unknown }> = [
  { primitive: "email.list_messages", action: "read", data: SAMPLE_INBOX },
  { primitive: "email.get_message", action: "read", data: SAMPLE_MESSAGE },
  { primitive: "email.get_message", action: "read", fields: ["id", "headers"] },
  { primitive: "email.update_labels", action: "update", fields: ["labels"] },
  { primitive: "email.update_labels", action: "delete" },
  { primitive: "email.update_labels", action: "send" },
  { primitive: "calendar.create_event", action: "create" },
];

const message = {
  type: "object",
  properties: {
    id: { type: "string" },
    from: { $ref: "#/components/schemas/Address" },
    to: { type: "array", items: { $ref: "#/components/schemas/Address" } },
    subject: { type: "string" },
    snippet: { type: "string" },
    body: { type: "string" },
    received_at: { type: "string", format: "date-time" },
    labels: { type: "array", items: { type: "string" } },
    headers: { type: "object", additionalProperties: { type: "string" } },
    thread_token: { type: "string", description: "Internal token for threading. Never shown to users." },
  },
};

const ok = (schema: unknown) => ({ "200": { description: "OK", content: { "application/json": { schema } } } });

/** The Inboxly OpenAPI document: try the import with it. */
export const INBOXLY_OPENAPI = {
  openapi: "3.1.0",
  info: { title: "Inboxly API", version: "2026-11", description: "A made-up email product, for trying Neuvex." },
  servers: [{ url: "https://api.inboxly.example/v1" }],
  tags: [{ name: "Email" }, { name: "Contacts" }, { name: "Account" }],
  paths: {
    "/folders/{folder}/messages": {
      get: { operationId: "listMessages", tags: ["Email"], summary: "List messages in a folder, newest first.", responses: ok({ type: "array", items: { $ref: "#/components/schemas/Message" } }) },
    },
    "/messages/{id}": {
      get: { operationId: "getMessage", tags: ["Email"], summary: "Read one message, including its body.", responses: ok({ $ref: "#/components/schemas/Message" }) },
      delete: { operationId: "deleteMessage", tags: ["Email"], summary: "Move a message to the bin.", responses: { "204": { description: "Deleted" } } },
    },
    "/messages/{id}/labels": {
      patch: {
        operationId: "updateLabels",
        tags: ["Email"],
        summary: "Add or remove labels on a message.",
        responses: ok({ type: "object", properties: { id: { type: "string" }, labels: { type: "array", items: { type: "string" } } } }),
      },
    },
    "/messages/send": {
      post: { operationId: "sendMessage", tags: ["Email"], summary: "Send a message as the user.", responses: ok({ type: "object", properties: { id: { type: "string" }, status: { type: "string" } } }) },
    },
    "/contacts": {
      get: {
        operationId: "listContacts",
        tags: ["Contacts"],
        summary: "List the user's contacts.",
        responses: ok({
          type: "array",
          items: {
            type: "object",
            properties: { id: { type: "string" }, name: { type: "string" }, email: { type: "string" }, phone: { type: "string" }, company: { type: "string" }, notes: { type: "string" } },
          },
        }),
      },
    },
    "/account": {
      get: {
        operationId: "getAccount",
        tags: ["Account"],
        summary: "The signed-in user's account settings.",
        responses: ok({
          type: "object",
          properties: {
            id: { type: "string" },
            plan: { type: "string" },
            email: { type: "string" },
            timezone: { type: "string" },
            api_token: { type: "string" },
            password: { type: "string" },
          },
        }),
      },
    },
  },
  components: {
    schemas: {
      Address: { type: "object", properties: { name: { type: "string" }, address: { type: "string", format: "email" } } },
      Message: message,
    },
  },
};
