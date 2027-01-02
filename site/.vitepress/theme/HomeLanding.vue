<script setup lang="ts">
/**
 * @module site/.vitepress/theme/HomeLanding
 * The marketing sections of the public home (index.md), below the VitePress
 * hero/features. The words are the same ones the server's About page uses
 * (server/app/components/LandingPage.vue): server/app/assets/landing.json,
 * imported here by relative path so there is one copy to edit. Screenshots
 * are served from site/public/landing/. Registered in theme/index.ts.
 */
import landing from "../../../server/app/assets/landing.json";

const { hero, reasons, useCases, shots, compare, limits } = landing;
/**
 * A screenshot's URL.
 * Called by: the template, for each picture.
 * @param img - its file name in landing.json
 */
const shot = (img: string) => `/landing/${img}`;
</script>

<template>
  <div class="hl">
    <section class="hl-hero" aria-labelledby="hl-why">
      <h2 id="hl-why">Why it is different</h2>
      <p class="hl-lede">{{ hero.lede }}</p>
      <figure class="hl-frame">
        <img
          :src="shot(hero.viewer.img)"
          :width="hero.viewer.w"
          :height="hero.viewer.h"
          :alt="hero.viewer.alt"
          loading="lazy"
        />
        <figcaption>{{ hero.viewer.caption }}</figcaption>
      </figure>
      <ul class="hl-reasons">
        <li v-for="r in reasons" :key="r.title">
          <h3>{{ r.title }}</h3>
          <p>{{ r.body }}</p>
        </li>
      </ul>
    </section>

    <section aria-labelledby="hl-uses">
      <h2 id="hl-uses">Where it fits</h2>
      <ul class="hl-reasons">
        <li v-for="u in useCases" :key="u.title">
          <h3>{{ u.title }}</h3>
          <p>{{ u.body }}</p>
        </li>
      </ul>
      <p class="hl-fine">
        For text and images shared with people you can name. It does not cover
        audio or video.
      </p>
    </section>

    <section aria-labelledby="hl-how">
      <h2 id="hl-how">What it looks like</h2>
      <div
        v-for="(s, i) in shots"
        :key="s.title"
        class="hl-row"
        :class="{ 'hl-flip': i % 2 === 1 }"
      >
        <div class="hl-copy">
          <h3>{{ s.title }}</h3>
          <p>{{ s.body }}</p>
        </div>
        <img
          :src="shot(s.img)"
          :width="s.w"
          :height="s.h"
          :alt="s.alt"
          loading="lazy"
        />
      </div>
    </section>

    <section aria-labelledby="hl-compare">
      <h2 id="hl-compare">How it compares</h2>
      <div
        class="hl-table-wrap"
        role="region"
        aria-label="Comparison table"
        tabindex="0"
      >
        <table>
          <caption class="hl-sr">
            RUDRM compared with commercial rights management and open-source
            building blocks
          </caption>
          <thead>
            <tr>
              <th scope="col"><span class="hl-sr">Feature</span></th>
              <th
                v-for="c in compare.cols"
                :key="c"
                scope="col"
                :class="{ 'hl-us': c === 'RUDRM' }"
              >
                {{ c }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in compare.rows" :key="r[0]">
              <th scope="row">{{ r[0] }}</th>
              <td
                v-for="(c, j) in r.slice(1)"
                :key="j"
                :class="{ 'hl-us': j === 0 }"
              >
                {{ c }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="hl-fine">{{ compare.note }}</p>
    </section>

    <section class="hl-limits" aria-labelledby="hl-limits">
      <h2 id="hl-limits">What it cannot do</h2>
      <p>{{ limits }}</p>
    </section>
  </div>
</template>

<style scoped>
.hl {
  max-width: 64rem;
  margin: 0 auto;
  padding: 0 1.5rem 4rem;
}
.hl h2 {
  font-size: 1.7rem;
  font-weight: 800;
  margin: 3.5rem 0 1.25rem;
}
.hl h3 {
  font-size: 1.1rem;
  font-weight: 700;
  margin: 0 0 0.4rem;
}
.hl-lede {
  max-width: 56ch;
  line-height: 1.55;
  margin: 0 0 1.5rem;
}
.hl-frame {
  margin: 0 0 2.5rem;
}
.hl-frame img {
  display: block;
  width: 100%;
  height: auto;
  border: 1px solid var(--vp-c-divider);
}
.hl-frame figcaption {
  margin-top: 0.9rem;
  color: var(--vp-c-text-2);
  max-width: 70ch;
}
.hl-reasons {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(19rem, 1fr));
  gap: 2rem 2.5rem;
}
.hl-reasons p {
  line-height: 1.55;
  max-width: 48ch;
  margin: 0;
}
.hl-row {
  display: grid;
  grid-template-columns: 1fr 1.6fr;
  gap: 2.5rem;
  align-items: center;
  margin-bottom: 3rem;
}
.hl-row.hl-flip {
  grid-template-columns: 1.6fr 1fr;
}
.hl-row.hl-flip .hl-copy {
  order: 2;
}
.hl-row img {
  width: 100%;
  height: auto;
  border: 1px solid var(--vp-c-divider);
}
.hl-copy p {
  line-height: 1.55;
  margin: 0;
}
.hl-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--vp-c-divider);
}
.hl table {
  border-collapse: collapse;
  width: 100%;
  min-width: 56rem;
  font-size: 0.95rem;
}
.hl th,
.hl td {
  padding: 0.7rem 0.9rem;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--vp-c-divider);
}
.hl thead th {
  font-weight: 700;
}
.hl tbody th {
  font-weight: 600;
  width: 16rem;
}
.hl-us {
  background: var(--vp-c-brand-soft);
}
.hl-fine {
  margin-top: 0.9rem;
  color: var(--vp-c-text-2);
  font-size: 0.85rem;
  max-width: 80ch;
}
.hl-limits {
  margin-top: 2rem;
  padding: 1.5rem;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-soft);
}
.hl-limits h2 {
  margin-top: 0;
}
.hl-limits p {
  max-width: 70ch;
  line-height: 1.6;
  margin: 0;
}
/* For screen readers only: out of sight, but still read aloud. */
.hl-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
@media (max-width: 820px) {
  .hl-row,
  .hl-row.hl-flip {
    grid-template-columns: 1fr;
    gap: 1rem;
  }
  .hl-row.hl-flip .hl-copy {
    order: 0;
  }
}
</style>
