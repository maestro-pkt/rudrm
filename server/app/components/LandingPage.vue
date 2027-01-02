<script setup lang="ts">
/**
 * @module components/LandingPage
 * LandingPage: the marketing About page, rendered at `/about` for signed-in
 * users (see `pages/about.vue`). Purely presentational — no props, no state,
 * no `/api` calls, and no client certificate is needed for the content itself
 * (access control lives in mTLS middleware on the route).
 *
 * Data flow: all copy comes from `assets/landing.json`, which is shared with
 * the VitePress docs home (`site/index.md`); edit claims there, not in this
 * template. Screenshots are imported as bundled assets and matched to the
 * JSON by filename below.
 * Lifecycle: static render; identical server/client markup, no hydration
 * caveats.
 */
// What RUDRM is, why it is different, and how it compares: the About page
// (/about, signed-in only). The words live in assets/landing.json, shared
// with the VitePress docs home (site/index.md); edit them there. Competitor
// cells are category-level and dated; re-check them (and
// .agents/product-marketing.md) before changing a claim.
import viewer from "~/assets/landing/viewer.jpg";
import create from "~/assets/landing/create.jpg";
import rules from "~/assets/landing/rules.jpg";
import inbox from "~/assets/landing/inbox.jpg";
import landing from "~/assets/landing.json";

/** Screenshot names in landing.json, mapped to the hashed URLs the bundler gives them. */
const shotsByFile: Record<string, string> = {
  "viewer.jpg": viewer,
  "create.jpg": create,
  "rules.jpg": rules,
  "inbox.jpg": inbox,
};
const { reasons, useCases, compare, limits } = landing;
const hero = landing.hero;
const shots = landing.shots.map((s) => ({
  ...s,
  img: shotsByFile[s.img] ?? s.img,
}));
</script>

<template>
  <main class="lp">
    <section class="hero">
      <h1>Sharing that keeps both sides in control.</h1>
      <p class="lede">{{ hero.lede }}</p>
      <figure class="frame">
        <img
          :src="viewer"
          :width="hero.viewer.w"
          :height="hero.viewer.h"
          :alt="hero.viewer.alt"
          fetchpriority="high"
        />
        <figcaption>{{ hero.viewer.caption }}</figcaption>
      </figure>
    </section>

    <section aria-labelledby="why">
      <h2 id="why">Why it is different</h2>
      <ul class="reasons">
        <li v-for="r in reasons" :key="r.title">
          <h3>{{ r.title }}</h3>
          <p>{{ r.body }}</p>
        </li>
      </ul>
    </section>

    <section aria-labelledby="uses">
      <h2 id="uses">Where it fits</h2>
      <ul class="reasons uses">
        <li v-for="u in useCases" :key="u.title">
          <h3>{{ u.title }}</h3>
          <p>{{ u.body }}</p>
        </li>
      </ul>
      <p class="fine">
        For text and images shared with people you can name. It does not cover
        audio or video.
      </p>
    </section>

    <section aria-labelledby="how">
      <h2 id="how">What it looks like</h2>
      <div
        v-for="(s, i) in shots"
        :key="s.title"
        class="row"
        :class="{ flip: i % 2 === 1 }"
      >
        <div class="copy">
          <h3>{{ s.title }}</h3>
          <p>{{ s.body }}</p>
        </div>
        <img
          :src="s.img"
          :width="s.w"
          :height="s.h"
          :alt="s.alt"
          loading="lazy"
        />
      </div>
    </section>

    <section aria-labelledby="compare">
      <h2 id="compare">How it compares</h2>
      <div
        class="table-wrap"
        role="region"
        aria-label="Comparison table"
        tabindex="0"
      >
        <table>
          <caption class="sr">
            RUDRM compared with commercial rights management and open-source
            building blocks
          </caption>
          <thead>
            <tr>
              <th scope="col"><span class="sr">Feature</span></th>
              <th
                v-for="c in compare.cols"
                :key="c"
                scope="col"
                :class="{ us: c === 'RUDRM' }"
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
                :class="{ us: j === 0 }"
              >
                {{ c }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="fine">{{ compare.note }}</p>
    </section>

    <section class="limits" aria-labelledby="limits">
      <h2 id="limits">What it cannot do</h2>
      <p>{{ limits }}</p>
    </section>
  </main>
</template>

<style scoped>
.lp {
  max-width: 1120px;
  margin: 0 auto;
  padding: 3rem 1.5rem 5rem;
}
.lp h1,
.lp h2,
.lp h3 {
  font-family: var(--pq-display);
  font-weight: 800;
  letter-spacing: -0.01em;
}
.lp h1 {
  font-size: clamp(2.4rem, 6vw, 4.2rem);
  line-height: 1.05;
  margin: 0 0 1rem;
  max-width: 14ch;
}
.lp h2 {
  font-size: 1.7rem;
  margin: 4.5rem 0 1.25rem;
}
.lp h3 {
  font-size: 1.1rem;
  margin: 0 0 0.4rem;
}
.lp p {
  margin: 0;
}
.lede {
  font-size: 1.2rem;
  max-width: 56ch;
  line-height: 1.55;
}

.frame {
  margin: 2.5rem 0 0;
}
.frame img {
  display: block;
  width: 100%;
  height: auto;
  border: 3px solid var(--pq-ink);
  box-shadow: 14px 14px 0 var(--pq-brand);
  background: var(--pq-paper);
}
.frame figcaption {
  margin-top: 1.6rem;
  color: var(--pq-steel);
  max-width: 70ch;
}

.reasons {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(19rem, 1fr));
  gap: 2rem 2.5rem;
}
.reasons p {
  line-height: 1.55;
  max-width: 48ch;
}

.row {
  display: grid;
  grid-template-columns: 1fr 1.6fr;
  gap: 2.5rem;
  align-items: center;
  margin-bottom: 3.5rem;
}
.row.flip {
  grid-template-columns: 1.6fr 1fr;
}
.row.flip .copy {
  order: 2;
}
.row img {
  width: 100%;
  height: auto;
  border: 1px solid var(--pq-line);
  box-shadow: 0 1px 2px rgba(var(--pq-ink-rgb), 0.12);
}
.row .copy p {
  line-height: 1.55;
}

.table-wrap {
  overflow-x: auto;
  border: 1px solid var(--pq-line);
  background: var(--pq-paper);
}
table {
  border-collapse: collapse;
  width: 100%;
  min-width: 56rem;
  font-size: 0.95rem;
}
th,
td {
  padding: 0.7rem 0.9rem;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--pq-line);
}
thead th {
  font-weight: 700;
}
tbody th {
  font-weight: 600;
  width: 16rem;
}
.us {
  background: color-mix(in srgb, var(--pq-brand) 22%, transparent);
}
thead th.us {
  box-shadow: inset 0 -4px 0 var(--pq-brand);
}
.fine {
  margin-top: 0.9rem;
  color: var(--pq-steel);
  font-size: 0.85rem;
  max-width: 80ch;
}

.limits {
  margin-top: 1rem;
  padding: 1.5rem;
  background: var(--pq-paper);
  border: 1px solid var(--pq-line);
}
.limits h2 {
  margin-top: 0;
}
.limits p {
  max-width: 70ch;
  line-height: 1.6;
}

/* For screen readers only: out of sight, but still read aloud (display: none would not be). */
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

@media (max-width: 820px) {
  .row,
  .row.flip {
    grid-template-columns: 1fr;
    gap: 1rem;
  }
  .row.flip .copy {
    order: 0;
  }
  .frame img {
    box-shadow: 8px 8px 0 var(--pq-brand);
  }
}
</style>
