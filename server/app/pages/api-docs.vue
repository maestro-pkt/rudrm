<script setup lang="ts">
/**
 * @module pages/api-docs
 * The integration API, rendered with Swagger UI from GET /api/openapi.json.
 * Swagger UI is served from this server (no CDN, the CSP forbids one) and its
 * calls use the signed-in person's own certificate, so "Try it out" acts as
 * them. Loaded in the browser only.
 */
import "swagger-ui-dist/swagger-ui.css";

const host = ref<HTMLElement | null>(null);
const problem = ref("");

onMounted(async () => {
  try {
    const { default: SwaggerUIBundle } =
      await import("swagger-ui-dist/swagger-ui-es-bundle.js");
    SwaggerUIBundle({
      domNode: host.value!,
      spec: await api("/api/openapi.json"),
      validatorUrl: null, // its validator badge would send the address to swagger.io
    });
  } catch (e) {
    problem.value = (e as Error).message;
  }
});
</script>

<template>
  <main class="pq-page">
    <p v-if="problem" class="pq-error">
      Couldn't load the API description: {{ problem }}
    </p>
    <!-- Swagger UI is made for a light background. -->
    <div ref="host" class="docs" />
  </main>
</template>

<style scoped>
.docs {
  background: #fff;
  color: #3b4151;
  border-radius: 6px;
}
</style>
