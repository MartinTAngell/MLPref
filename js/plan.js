/* plan.js — seeded randomisation of one session: which side each clip is on, and the order of the trials.
 *
 * Pure functions, no DOM. The same seed always gives the same plan (two independent streams: "sides" and "order").
 *
 *   sides   within every group of trials, the first listed clip is on the left in exactly half of the trials;
 *           a repeated trial shows its original with the sides swapped.
 *   order   "blocked": all trials without a reference (shuffled), then all trials with a reference (shuffled).
 *           "mixed": one shuffled list.
 *   rules   (within a block) a repeat comes at least `minRepeatGap` positions after its original; optionally no two
 *           consecutive trials show the same scene. Sampling is uniform over the orders that satisfy the rules
 *           (shuffle, put each repeat behind its original by swapping the two, reject and redraw otherwise).
 *           If no order is found in `maxAttempts` draws the same-scene rule is dropped, and the plan says so.
 */
(function (root) {
  'use strict';

  function xmur3(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    return function () {
      h = Math.imul(h ^ (h >>> 16), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      return (h ^= h >>> 16) >>> 0;
    };
  }

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeRng(seed, stream) {
    return mulberry32(xmur3(String(seed) + '|' + stream)());
  }

  function shuffle(arr, rnd) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }

  function assignSides(trials, seed) {
    const firstLeft = {};
    const rnd = makeRng(seed, 'sides');
    const groups = new Map();
    trials.forEach((t) => {
      if (t.repeat_of) return;
      if (!groups.has(t.group)) groups.set(t.group, []);
      groups.get(t.group).push(t);
    });
    groups.forEach((members) => {
      const n = members.length;
      const nLeft = n % 2 === 0 ? n / 2 : Math.floor(n / 2) + (rnd() < 0.5 ? 1 : 0);
      const flags = shuffle(members.map((_, i) => i < nLeft), rnd);
      members.forEach((t, i) => { firstLeft[t.id] = flags[i]; });
    });
    trials.forEach((t) => {
      if (!t.repeat_of) return;
      firstLeft[t.id] = t.repeat_of in firstLeft ? !firstLeft[t.repeat_of] : rnd() < 0.5;
    });
    return firstLeft;
  }

  function checkBlock(cand, gap, noAdjacent) {
    const pos = {};
    cand.forEach((t, i) => { pos[t.id] = i; });
    for (let i = 0; i < cand.length; i++) {
      const t = cand[i];
      if (noAdjacent && i > 0 && cand[i - 1].scene === t.scene) return false;
      if (t.repeat_of && t.repeat_of in pos && i - pos[t.repeat_of] < gap) return false;
    }
    return true;
  }

  function orderBlock(block, rnd, gap, noAdjacent, maxAttempts) {
    let attempts = 0;
    let relaxed = false;
    for (;;) {
      attempts += 1;
      const cand = shuffle(block, rnd);
      const pos = {};
      cand.forEach((t, i) => { pos[t.id] = i; });
      cand.slice().forEach((t) => {              // each repeat behind its original (distinct originals, so the swaps are independent)
        if (!t.repeat_of || !(t.repeat_of in pos)) return;
        const i = pos[t.id];
        const j = pos[t.repeat_of];
        if (i < j) {
          const o = cand[j];
          cand[j] = t; cand[i] = o;
          pos[t.id] = j; pos[o.id] = i;
        }
      });
      if (checkBlock(cand, gap, noAdjacent && !relaxed)) return { order: cand, attempts: attempts, relaxed: relaxed };
      if (attempts >= maxAttempts && !relaxed) relaxed = true;
      if (attempts >= 3 * maxAttempts) return { order: cand, attempts: attempts, relaxed: true, gapViolated: true };
    }
  }

  /* trials: [{id, scene, group, has_ref, repeat_of}] in list order. */
  function makePlan(trials, seed, opts) {
    const o = Object.assign({ order: 'blocked', minRepeatGap: 5, avoidAdjacentSameScene: true, maxAttempts: 20000 }, opts || {});
    const firstLeft = assignSides(trials, seed);
    const rnd = makeRng(seed, 'order');
    const blocked = o.order !== 'mixed';
    const blocks = blocked ? [trials.filter((t) => !t.has_ref), trials.filter((t) => t.has_ref)].filter((b) => b.length) : [trials.slice()];
    const plan = [];
    let attempts = 0;
    let relaxed = false;
    let gapViolated = false;
    blocks.forEach((block) => {
      const res = orderBlock(block, rnd, o.minRepeatGap, o.avoidAdjacentSameScene, o.maxAttempts);
      attempts += res.attempts;
      relaxed = relaxed || res.relaxed;
      gapViolated = gapViolated || !!res.gapViolated;
      res.order.forEach((t) => {
        plan.push({ id: t.id, first_left: firstLeft[t.id], block: blocked && t.has_ref ? 2 : 1 });
      });
    });
    return { seed: String(seed), order_mode: blocked ? 'blocked' : 'mixed', trials: plan, attempts: attempts,
             relaxed_same_scene_rule: relaxed, repeat_gap_violated: gapViolated };
  }

  root.AFCPlan = { makePlan: makePlan, makeRng: makeRng, shuffle: shuffle };
})(typeof window !== 'undefined' ? window : globalThis);
