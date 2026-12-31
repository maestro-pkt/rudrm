import { defineEventHandler } from "h3";
import spec from "../../shared/openapi.json";

/**
 * @module api/openapi.json.get
 * GET /api/openapi.json - the OpenAPI 3.1 description of the integration API
 * (shared/openapi.json). Needs a client certificate like any other route.
 * tests/api/p23-openapi.test.ts holds it to what the routes answer.
 *
 * Called by: pages/api-docs.vue and integrators' tools.
 */
export default defineEventHandler(() => spec);
