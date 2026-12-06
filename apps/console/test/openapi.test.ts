import { describe, expect, it } from "vitest";
import { draftRules, looksPersonal, looksSecret, readOperations, suggestName } from "../src/shared/openapi.ts";

describe("OpenAPI import", () => {
  it("names primitives <area>.<operation>", () => {
    expect(suggestName({ method: "get", path: "/orders", operationId: null, tag: "Orders" })).toBe("orders.list_orders");
    expect(suggestName({ method: "get", path: "/orders/{id}", operationId: null, tag: null })).toBe("orders.get_order");
    expect(suggestName({ method: "post", path: "/orders", operationId: null, tag: "Shop API" })).toBe("shop_api.create_order");
    expect(suggestName({ method: "patch", path: "/v2/invoices/{id}", operationId: "updateInvoiceStatus", tag: "Billing" })).toBe("billing.update_invoice_status");
    expect(suggestName({ method: "delete", path: "/categories/{id}", operationId: null, tag: null })).toBe("categories.delete_category");
  });

  it("refuses Swagger 2.0 and documents without operations", () => {
    expect(() => readOperations({ swagger: "2.0", paths: {} })).toThrow(/Swagger 2.0/);
    expect(() => readOperations({ openapi: "3.0.3", paths: {} })).toThrow(/no operations/);
    expect(() => readOperations("hello")).toThrow();
  });

  it("follows $ref and allOf to find response fields", () => {
    const ops = readOperations({
      openapi: "3.0.3",
      paths: {
        "/users/{id}": {
          get: {
            tags: ["Users"],
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: { allOf: [{ $ref: "#/components/schemas/Base" }, { type: "object", properties: { email: {}, password_hash: {}, address: { $ref: "#/components/schemas/Addr" } } }] },
                  },
                },
              },
            },
          },
        },
      },
      components: { schemas: { Base: { properties: { id: {}, created_at: {} } }, Addr: { properties: { street: {}, city: {} } } } },
    });
    expect(ops[0]!.responseFields).toEqual(["id", "created_at", "email", "password_hash", "address"]);
    expect(ops[0]!.nestedFields).toEqual(["address.street", "address.city"]);
    const rules = draftRules(ops[0]!);
    expect(rules.allow.actions).toEqual(["read"]);
    expect(rules.redact).toEqual(expect.arrayContaining(["email", "address"]));
  });

  it("spots personal and secret field names", () => {
    for (const f of ["email", "phone_number", "first_name", "date_of_birth", "address"]) expect(looksPersonal(f)).toBe(true);
    for (const f of ["password", "api_key", "refresh_token", "client_secret"]) expect(looksSecret(f)).toBe(true);
    for (const f of ["id", "subject", "status", "total"]) {
      expect(looksPersonal(f)).toBe(false);
      expect(looksSecret(f)).toBe(false);
    }
  });
});
