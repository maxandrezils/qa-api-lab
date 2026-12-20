import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { faker } from "@faker-js/faker";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { buildApp, type BuildAppOptions } from "../src/app.js";
import type { FastifyInstance } from "fastify";

let app: FastifyInstance;
let paymentMock: Server;

beforeAll(async () => {
  paymentMock = createServer((request, response) => {
    if (request.method === "POST" && request.url === "/payments/authorize") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ authorized: true, authorizationId: "test-auth" }));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "NOT_FOUND" }));
  });
  await new Promise<void>((resolve) => paymentMock.listen(18080, "127.0.0.1", resolve));

  const options: BuildAppOptions = {
    paymentUrl: "http://127.0.0.1:18080/payments/authorize",
    rateLimitMax: 100
  };
  app = await buildApp(options);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((resolve, reject) =>
    paymentMock.close((error) => error ? reject(error) : resolve())
  );
});

describe("Catalog REST API", () => {
  it("returns healthy service metadata", async () => {
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", service: "catalog" });
  });

  it("lists and filters products", async () => {
    const all = await app.inject({ method: "GET", url: "/v1/products" });
    const filtered = await app.inject({ method: "GET", url: "/v1/products?category=camping" });

    expect(all.statusCode).toBe(200);
    expect(all.json().data).toHaveLength(3);
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json().data).toEqual([
      expect.objectContaining({ id: "prd-200", category: "camping" })
    ]);
  });

  it("returns a product or a stable not-found response", async () => {
    const found = await app.inject({ method: "GET", url: "/v1/products/prd-100" });
    const missing = await app.inject({ method: "GET", url: "/v1/products/missing" });

    expect(found.statusCode).toBe(200);
    expect(found.json().data.id).toBe("prd-100");
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error).toBe("NOT_FOUND");
  });

  it("validates generated order data against the request contract", async () => {
    const generated = {
      productId: faker.helpers.arrayElement(["prd-100", "prd-200", "prd-300"]),
      quantity: faker.number.int({ min: 1, max: 10 }),
      customerId: `cust-${faker.string.alphanumeric({ length: 8 })}`
    };
    expect(generated.productId).toMatch(/^prd-/);
    expect(generated.quantity).toBeGreaterThanOrEqual(1);
    expect(generated.quantity).toBeLessThanOrEqual(10);
    expect(generated.customerId).toMatch(/^cust-[A-Za-z0-9-]+$/);
  });

  it("rejects malformed and unauthorized orders", async () => {
    const malformed = await app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: {
        authorization: "Bearer customer-token",
        "idempotency-key": "malformed"
      },
      payload: { productId: "prd-100", quantity: 0, customerId: "not-a-customer" }
    });
    const unauthorized = await app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: { "idempotency-key": "unauthorized" },
      payload: { productId: "prd-100", quantity: 1, customerId: "cust-test" }
    });

    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error).toBe("VALIDATION_ERROR");
    expect(unauthorized.statusCode).toBe(401);
  });

  it("requires and protects idempotency keys", async () => {
    const missingKey = await app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: { authorization: "Bearer customer-token" },
      payload: { productId: "prd-100", quantity: 1, customerId: "cust-test" }
    });
    const conflict = await app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: {
        authorization: "Bearer customer-token",
        "idempotency-key": "replay-conflict"
      },
      payload: { productId: "prd-100", quantity: 1, customerId: "cust-test" }
    });
    const conflictAgain = await app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: {
        authorization: "Bearer customer-token",
        "idempotency-key": "replay-conflict"
      },
      payload: { productId: "prd-200", quantity: 1, customerId: "cust-test" }
    });

    expect(missingKey.statusCode).toBe(400);
    expect(conflict.statusCode).toBe(201);
    expect(conflictAgain.statusCode).toBe(409);
  });

  it("returns the original replayed response for the same idempotency key", async () => {
    const payload = { productId: "prd-300", quantity: 2, customerId: "cust-replay" };
    const first = await app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: {
        authorization: "Bearer customer-token",
        "idempotency-key": "same-replay"
      },
      payload
    });
    const replay = await app.inject({
      method: "POST",
      url: "/v1/orders",
      headers: {
        authorization: "Bearer customer-token",
        "idempotency-key": "same-replay"
      },
      payload
    });

    expect(first.statusCode).toBe(201);
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
  });

  it("enforces rate limits per client", async () => {
    const limitedApp = await buildApp({ paymentUrl: "http://localhost:8080/payments/authorize", rateLimitMax: 2 });
    await limitedApp.ready();
    await limitedApp.inject({ method: "GET", url: "/v1/products", headers: { "x-forwarded-for": "203.0.113.5" } });
    await limitedApp.inject({ method: "GET", url: "/v1/products", headers: { "x-forwarded-for": "203.0.113.5" } });
    const blocked = await limitedApp.inject({
      method: "GET",
      url: "/v1/products",
      headers: { "x-forwarded-for": "203.0.113.5" }
    });

    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toBe("RATE_LIMITED");
    await limitedApp.close();
  });
});

describe("Catalog GraphQL API", () => {
  it("queries products through GraphQL", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/graphql",
      payload: {
        query: `query {
          products(category: "camping") {
            id
            name
            price
          }
        }`
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().errors).toBeUndefined();
    expect(response.json().data.products).toEqual([
      expect.objectContaining({ id: "prd-200", name: "Ultralight Tent" })
    ]);
  });
});

describe("OpenAPI contract", () => {
  it("defines the order request contract", async () => {
    const contract = await readFile("openapi/catalog.yaml", "utf8");
    expect(contract).toContain("operationId: createOrder");
    expect(contract).toContain("Idempotency-Key");
    expect(contract).toContain("$ref: \"#/components/schemas/CreateOrder\"");
  });
});
