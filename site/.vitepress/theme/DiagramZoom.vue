<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";

/**
 * @module site/.vitepress/theme/DiagramZoom
 * Click-to-zoom for every image in the documentation.
 *
 * Mounted once by the theme (theme/index.ts, in the layout's bottom slot), so it serves the whole
 * site: the scenario <figure class="diagram-zoom"> diagrams, the plain Markdown screenshots in page
 * bodies (.vp-doc), and the landing page's screenshots (.hl in HomeLanding.vue). Clicking the image
 * (or a diagram figure's caption button) opens a modal with the same picture, which can be panned
 * and zoomed. Pictures that are themselves links, and the logo in the top bar, are left alone.
 *
 * Zoom: mouse wheel zooms toward the cursor; +/- and 0 keys zoom/reset; the
 * image drags to pan when zoomed in. It is an <img> with the picture's own
 * source; an SVG stays crisp at any scale.
 *
 * Accessibility: a diagram's opener is a real <button>, Esc closes, focus moves into
 * the dialog and back, and the page scroll is locked while open.
 */

const open = ref(false);
const src = ref("");
const alt = ref("");
const caption = ref("");
const scale = ref(1);
const tx = ref(0);
const ty = ref(0);
const dragging = ref(false);

/** Smallest and largest scale. */
const MIN = 0.5;
const MAX = 6;

let lastX = 0;
let lastY = 0;
// What had the focus before, to give it back on closing.
let returnFocus: HTMLElement | null = null;

/**
 * Keep a scale between MIN and MAX.
 * Called by: onWheel(), onKeydown() and the zoom buttons.
 * @param v - the scale asked for
 */
function clampScale(v: number) {
  return Math.min(MAX, Math.max(MIN, v));
}

/**
 * Open the dialog with an image, unzoomed.
 * Called by: onImageClick().
 * @param img - the clicked picture
 * @param opener - what gets the focus back on closing
 */
function openDiagram(img: HTMLImageElement, opener: HTMLElement) {
  src.value = img.getAttribute("src") || "";
  alt.value = img.getAttribute("alt") || "";
  caption.value =
    img.closest("figure")?.querySelector("figcaption")?.textContent?.trim() ||
    "";
  scale.value = 1;
  tx.value = 0;
  ty.value = 0;
  returnFocus = opener;
  open.value = true;
  document.documentElement.style.overflow = "hidden";
  // The dialog exists only after Vue's next update.
  requestAnimationFrame(() => {
    document.querySelector<HTMLButtonElement>(".diagram-modal-close")?.focus();
  });
}

/**
 * Close the dialog, and give back scrolling and focus.
 * Called by: Vue, on click of the backdrop or the close button; onKeydown(), for Escape.
 */
function close() {
  open.value = false;
  document.documentElement.style.overflow = "";
  returnFocus?.focus();
}

/**
 * Zoom in or out by a step.
 * Called by: Vue, on wheel over the picture.
 * @param e - the event
 */
function onWheel(e: WheelEvent) {
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
  const next = clampScale(scale.value * factor);
  // Zoom toward the cursor: keep the point under the cursor fixed.
  tx.value = e.clientX - (e.clientX - tx.value) * (next / scale.value);
  ty.value = e.clientY - (e.clientY - ty.value) * (next / scale.value);
  scale.value = next;
}

/**
 * Start panning, if zoomed in. Capturing the pointer keeps the drag going outside the dialog.
 * Called by: Vue, on pointerdown over the picture.
 * @param e - the event
 */
function onPointerDown(e: PointerEvent) {
  if (scale.value <= 1) return;
  dragging.value = true;
  lastX = e.clientX;
  lastY = e.clientY;
  (e.target as HTMLElement).setPointerCapture(e.pointerId);
}

/**
 * Pan by how far the pointer went since the last event.
 * Called by: Vue, on pointermove over the picture.
 * @param e - the event
 */
function onPointerMove(e: PointerEvent) {
  if (!dragging.value) return;
  tx.value += e.clientX - lastX;
  ty.value += e.clientY - lastY;
  lastX = e.clientX;
  lastY = e.clientY;
}

/**
 * Stop panning.
 * Called by: Vue, on pointerup and pointercancel.
 */
function onPointerUp() {
  dragging.value = false;
}

/**
 * Escape closes, + and - zoom, 0 resets.
 * Called by: the browser, on keydown anywhere on the page; it does nothing while closed.
 * @param e - the event
 */
function onKeydown(e: KeyboardEvent) {
  if (!open.value) return;
  if (e.key === "Escape") close();
  else if (e.key === "+" || e.key === "=")
    scale.value = clampScale(scale.value * 1.2);
  else if (e.key === "-") scale.value = clampScale(scale.value / 1.2);
  else if (e.key === "0") {
    scale.value = 1;
    tx.value = 0;
    ty.value = 0;
  }
}

/**
 * Open the dialog for a click on a content image. One listener on the document, because the
 * pictures are plain Markdown HTML outside this component.
 * Called by: the browser, on every click on the page.
 * @param e - the event
 */
function onImageClick(e: MouseEvent) {
  const target = e.target as HTMLElement;
  const button = target.closest(
    "button.diagram-zoom-expand",
  ) as HTMLElement | null;
  const img = (
    target.tagName === "IMG"
      ? target
      : button?.closest("figure")?.querySelector("img")
  ) as HTMLImageElement | undefined;
  if (!img) return;
  // A picture that is itself a link keeps following its link.
  if (img.closest("a")) return;
  // Diagrams anywhere, and any other picture in the page body or the landing sections.
  // (Clicks on ordinary caption text stay inert, as do the top-bar logo and this dialog's own picture.)
  if (!img.closest("figure.diagram-zoom") && !img.closest(".vp-doc, .hl"))
    return;
  openDiagram(img, button ?? img);
}

onMounted(() => {
  document.addEventListener("click", onImageClick);
  document.addEventListener("keydown", onKeydown);
});

onUnmounted(() => {
  document.removeEventListener("click", onImageClick);
  document.removeEventListener("keydown", onKeydown);
  document.documentElement.style.overflow = "";
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="diagram-modal-backdrop"
      role="dialog"
      aria-modal="true"
      :aria-label="alt || 'Image viewer'"
      @click.self="close"
    >
      <div class="diagram-modal-box">
        <div class="diagram-modal-toolbar">
          <span class="diagram-modal-title">{{ alt }}</span>
          <span class="diagram-modal-controls">
            <button
              type="button"
              class="diagram-modal-btn"
              aria-label="Zoom out"
              @click="scale = clampScale(scale / 1.2)"
            >
              −
            </button>
            <span class="diagram-modal-scale"
              >{{ Math.round(scale * 100) }}%</span
            >
            <button
              type="button"
              class="diagram-modal-btn"
              aria-label="Zoom in"
              @click="scale = clampScale(scale * 1.2)"
            >
              +
            </button>
            <button
              type="button"
              class="diagram-modal-btn diagram-modal-reset"
              @click="
                scale = 1;
                tx = 0;
                ty = 0;
              "
            >
              Reset
            </button>
            <button
              type="button"
              class="diagram-modal-close diagram-modal-btn"
              aria-label="Close image viewer"
              @click="close"
            >
              ✕
            </button>
          </span>
        </div>
        <div
          class="diagram-modal-stage"
          @wheel.passive="false"
          @wheel="onWheel"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
        >
          <img
            class="diagram-modal-img"
            :src="src"
            :alt="alt"
            draggable="false"
            :style="{
              transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
            }"
          />
        </div>
        <p v-if="caption" class="diagram-modal-caption">{{ caption }}</p>
        <p class="diagram-modal-hint">
          Scroll to zoom · drag to pan · Esc to close
        </p>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.diagram-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(0, 0, 0, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.diagram-modal-box {
  width: min(1200px, 100%);
  max-height: 94vh;
  display: flex;
  flex-direction: column;
  background: var(--vp-c-bg, #fff);
  color: var(--vp-c-text-1, #111);
  border: 1px solid var(--vp-c-divider, #ddd);
  border-radius: 10px;
  overflow: hidden;
}
.diagram-modal-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--vp-c-divider, #ddd);
}
.diagram-modal-title {
  font-size: 0.9rem;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.diagram-modal-controls {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.diagram-modal-btn {
  min-width: 36px;
  height: 36px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider, #ddd);
  background: var(--vp-c-bg-soft, #f6f6f7);
  color: var(--vp-c-text-1, #111);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
}
.diagram-modal-btn:hover {
  border-color: var(--vp-c-brand-1, #8a6f00);
}
.diagram-modal-scale {
  min-width: 52px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  font-size: 0.9rem;
}
.diagram-modal-stage {
  overflow: hidden;
  flex: 1;
  min-height: 240px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--vp-c-bg-soft, #f6f6f7);
  touch-action: none;
}
.diagram-modal-stage:active {
  cursor: grabbing;
}
.diagram-modal-img {
  max-width: 100%;
  max-height: 100%;
  width: auto;
  height: auto;
  user-select: none;
  -webkit-user-drag: none;
  transform-origin: 0 0;
}
.diagram-modal-caption {
  margin: 0;
  padding: 10px 14px 0;
  font-size: 0.9rem;
  color: var(--vp-c-text-2, #555);
}
.diagram-modal-hint {
  margin: 0;
  padding: 6px 14px 12px;
  font-size: 0.8rem;
  color: var(--vp-c-text-3, #888);
}
</style>
