import { createRace } from '/site/preview/sim.js';
import { graphicFeedData } from '/site/preview/feeds.js';
const catalogue = await (await fetch('/catalogue.json')).json();
const results = [];
const errors = [];
addEventListener('error', e => errors.push(e.message));
addEventListener('unhandledrejection', e => errors.push(String(e.reason?.stack || e.reason)));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const settle = async () => {
  await frames();
  for (const gfx of document.querySelector('#host').firstElementChild?.shadowRoot?.querySelectorAll('.gfx') || []) {
    for (const animation of gfx.getAnimations({ subtree: true })) {
      if (Number.isFinite(animation.effect.getComputedTiming().activeDuration)) animation.finish();
    }
  }
  await frames();
};
const capture = async name => { await settle(); await fetch(`/capture?name=${encodeURIComponent(name)}`, { method: 'POST' }); };
// SMPTE ST 2046-1 action safe area (93% of 1920 × 1080): nothing a graphic draws may leave it.
const SAFE = { left: 67.2, top: 37.8, right: 1852.8, bottom: 1042.2 };
const assertActionSafe = (el, id) => {
  // measured in the graphic's own 1920 × 1080 (the stage is scaled to the output size)
  const stage = el.shadowRoot.querySelector('.stage')?.getBoundingClientRect();
  if (!stage?.width) return;
  const k = stage.width / 1920;
  for (const node of el.shadowRoot.querySelectorAll('.gfx *')) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
    const box = node.getBoundingClientRect();
    const r = { left: (box.left - stage.left) / k, top: (box.top - stage.top) / k, right: (box.right - stage.left) / k, bottom: (box.bottom - stage.top) / k,
      width: box.width / k, height: box.height / k };
    if (r.width < 1 || r.height < 1) continue;
    const over = Math.max(SAFE.left - r.left, SAFE.top - r.top, r.right - SAFE.right, r.bottom - SAFE.bottom);
    assert(over <= 0.5, `${id}: ${node.className || node.tagName} is ${Math.round(over)} px outside the action safe area (${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)})`);
  }
};
// Looks whose straps have the club on a line of its own under the name
const CLUB_BELOW = new Set(['bold']);
const textBox = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
const assertClubBelow = (el, id) => {
  const name = el.shadowRoot.querySelector('.panel--strap .c-name'), club = el.shadowRoot.querySelector('.panel--strap .id-club');
  if (!name || !club) return;
  const a = textBox(name), b = textBox(club), size = parseFloat(getComputedStyle(name).fontSize);
  assert(b.top + b.height / 2 > a.top + a.height / 2 + size / 2, `${id}: the club is not on the line under the name`);
  assert(Math.abs(a.left - b.left) <= 3, `${id}: the club starts ${Math.round(b.left - a.left)} px from the start of the name`);
};
/** Does all of the text show? Measures the text itself: scrollWidth misses text that ends inside the padding, where it already gets its ellipsis. */
const showsAll = node => {
  const style = getComputedStyle(node), scale = node.getBoundingClientRect().width / node.offsetWidth;
  return textBox(node).width / scale <= node.offsetWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 1;
};
const LONG = { name: 'Maximiliana Österreicher-Lindqvist', club: 'Orienteringsklubben Skogsluffarna' };
/** The leader's label stays on the progress bar, by its mark, wherever on the course the leader is. */
const assertLeaderLabel = async (el, data, id) => {
  for (const at of [0, 4, 9, 30, 50, 79, 85, 97, 100]) {
    await el.updateAction({ data: { ...data, x: { ...data.x, 'trace-track': { leaderName: LONG.name, leaderPercent: at } } }, skipAnimation: true });
    await frames();
    for (const move of el.shadowRoot.querySelector('.gfx').getAnimations({ subtree: true })) if (move instanceof CSSTransition) move.finish();
    const [bar, mark, label] = ['.gps-bar', '.gps-leader', '.gps-leader-label'].map(part => el.shadowRoot.querySelector(part)?.getBoundingClientRect());
    assert(label, `${id}: no leader at ${at} %`);
    assert(label.left >= bar.left - 2 && label.right <= bar.right + 2, `${id}: the leader's label is ${Math.round(Math.max(bar.left - label.left, label.right - bar.right))} px outside the bar at ${at} %`);
    assert(label.left <= mark.right + 2 && label.right >= mark.left - 2, `${id}: the leader's label is not by its mark at ${at} %`);
  }
};
const race = createRace({ firstStart: Date.parse('2026-11-03T10:00:00Z') });
const timing = race.data(race.end, 'F');
let sequence = 0;
for (const { manifest, folder } of catalogue) {
  const errorStart = errors.length;
  let el;
  const result = { id: manifest.id, kind: manifest.v_olgrafik_kind, ok: false };
  try {
    const mod = await import(`${folder}/${manifest.main}`);
    const tag = `template-test-${++sequence}`;
    customElements.define(tag, mod.default);
    el = document.createElement(tag);
    document.querySelector('#host').append(el);
    const defaults = Object.fromEntries(Object.entries(manifest.schema?.properties || {}).filter(([, s]) => s.default !== undefined).map(([key, s]) => [key, s.default]));
    const first = race.runners[0];
    const data = {
      ...defaults, ...graphicFeedData({ desk: manifest.v_olgrafik_desk, schema: manifest.schema }, timing),
      results: timing.results.map((r, i) => ({ ...r, favourite: i === 0 || i === 3 })),
      runnerName: first.name, runnerClub: first.club, runnerBib: first.bib,
      className: race.className, name: first.name, club: first.club, country: first.country,
      title: 'Template regression · Å Ä Ö', text: 'Welcome to the race',
      series: 'Split Control', detail: 'Runner presentation', bio: 'European champion',
      commentators: 'Anna Andersson, Erik Berg', targetTime: '14:00:00', label: 'Race time', mode: 'time-of-day', time: '14:00:00',
      rowsPerPage: 5, maxControls: 4, clockOffsetMs: race.end - Date.now(), frozenAt: Date.now(),
      presentation: { language: 'en', identity: 'club', logoMode: 'template' },
      event: { name: 'Template regression', location: 'Arena', date: timing.competitionDate },
    };
    if (manifest.v_olgrafik_kind === 'finish-watch') {
      data.triggerControl = String(timing.splitControls[0].code);
      data.measureControl = 'F';
      data.className = '';
      data.results = data.results.map((r, i) => i < 2 ? { ...r, className: i ? 'H21' : 'D21', statusCode: 10, time: '--:--',
        startTimeMs: race.end - (35 + i) * 60000 } : { ...r, className: 'D21' });
    }
    // OGraf v1: load() gets renderType and renderCharacteristics; returns use statusCode/statusMessage
    const loaded = await el.load({ data, renderType: 'realtime', renderCharacteristics: { resolution: { width: 1920, height: 1080 }, frameRate: 50 } });
    assert(loaded === undefined || (loaded.statusCode === 200 && !('message' in loaded)), 'load() must return { statusCode, statusMessage? }');
    // Steps are zero-based: the first play shows step 0
    const shown = await el.playAction({ skipAnimation: true });
    assert(shown.currentStep === 0, `First play must report step 0, got ${shown.currentStep}`);
    assert(!('totalSteps' in shown), 'Vendor fields need the v_ prefix (v_totalSteps)');
    await document.fonts.ready;
    await frames();
    assert(el.shadowRoot?.textContent?.trim(), 'Empty graphic');
    assert(!el.shadowRoot.textContent.includes('Unknown graphic:'), 'Unknown graphic renderer');
    const panel = el.shadowRoot.querySelector('.panel');
    if (panel) {
      const rect = panel.getBoundingClientRect();
      result.geometry = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      assert(rect.width > 0 && rect.height > 0, 'Zero-sized panel');
      assert(rect.left >= -1 && rect.top >= -1 && rect.right <= 1921 && rect.bottom <= 1081, `Panel outside 1920×1080: ${JSON.stringify(result.geometry)}`);
      assert(getComputedStyle(el.shadowRoot.querySelector('.gfx')).visibility !== 'hidden', 'Graphic remains hidden after Show');
    }
    assertActionSafe(el, manifest.id);
    for (const img of el.shadowRoot.querySelectorAll('img')) {
      try { await img.decode(); } catch { throw new Error(`Broken image: ${img.src}`); }
    }
    await capture(manifest.id);
    if (CLUB_BELOW.has(manifest.v_olgrafik_set) && el.shadowRoot.querySelector('.panel--strap .c-id')) {
      assertClubBelow(el, manifest.id);
      await el.updateAction({ data: { ...data, ...LONG, runnerName: LONG.name, runnerClub: LONG.club, results: data.results.map((r, i) => (r.bib === first.bib || !i ? { ...r, ...LONG } : r)) } });
      await document.fonts.ready;
      await frames();
      assertClubBelow(el, `${manifest.id} (long name)`);
      for (const text of el.shadowRoot.querySelectorAll('.panel--strap :is(.c-name, .id-club)')) assert(showsAll(text), `${manifest.id}: "${text.textContent}" is cut off`);
      const size = parseFloat(getComputedStyle(el.shadowRoot.querySelector('.panel--strap .c-name')).fontSize);
      assert(size >= 36, `${manifest.id}: a long name shrinks to ${size} px`);
      assertActionSafe(el, `${manifest.id} (long name)`);
      await capture(`${manifest.id}-long`);
      await el.updateAction({ data });
    }
    if (manifest.v_olgrafik_kind === 'gps-progress') {
      await assertLeaderLabel(el, data, manifest.id);
      await el.updateAction({ data });
    }
    result.steps = shown.v_totalSteps ?? el.steps ?? 1;
    if (result.steps > 1) {
      const next = await el.playAction({ delta: 1, skipAnimation: true });
      assert(next.currentStep === 1, 'Next did not advance to step 1');
      await capture(`${manifest.id}-step2`);
      if (manifest.v_olgrafik_kind === 'runner-presentations') {
        const focus = el.shadowRoot.querySelector('.is-presented');
        assert(focus, 'Favourite did not receive focus');
        assert(getComputedStyle(focus).transform !== 'none', 'Focused runner is not elevated');
        assert(getComputedStyle(focus.querySelector('.presentation-focus-name')).opacity === '1', 'Focused name did not finish fading in');
      }
      const previous = await el.playAction({ delta: -1, skipAnimation: true });
      assert(previous.currentStep === 0, 'Previous did not reverse to step 0');
      const last = await el.playAction({ goto: result.steps - 1, skipAnimation: true });
      assert(last.currentStep === result.steps - 1, 'goto (zero-based) cannot reach the last step');
      await capture(`${manifest.id}-last`);
    }
    if (manifest.v_olgrafik_kind === 'finish-watch') {
      assert(el.shadowRoot.querySelectorAll('.is-approaching').length === 2, 'Prewarning did not show both classes');
      assert(el.shadowRoot.textContent.includes('35:00'), 'Clock must show total race time, not the radio interval');
      const activeRunner = el.shadowRoot.querySelector('.is-approaching');
      const activeKey = activeRunner.dataset.key;
      const registered = { ...data, results: data.results.map((r, i) => i ? r : { ...r, statusCode: 0, time: '35:12', finishTimeMs: 2112000, position: 1 }) };
      await el.updateAction({ data: registered });
      assert(el.shadowRoot.querySelector('.is-registered'), 'Finish did not freeze the runner');
      assert(el.shadowRoot.querySelector('.is-registered .c-time').getAnimations().length > 0, 'Finish registration did not animate');
      assert(el.shadowRoot.querySelector('.is-registered .c-time').textContent === '35:12', 'Wrong official finish time');
      await capture(`${manifest.id}-registered`);
      await el.updateAction({ data: { ...registered, frozenAt: data.frozenAt + 4000 } });
      const leavingRunner = el.shadowRoot.querySelector('.is-leaving');
      assert(leavingRunner, 'Expired runner must animate before removal');
      assert(leavingRunner.getAnimations().some(animation => animation.playState === 'running'), 'Completed runner must animate out');
      assert(!activeRunner.getAnimations().some(animation => animation.playState === 'running'), 'Active runner must not animate when another runner expires');
      await el.updateAction({ data: { ...registered, frozenAt: data.frozenAt + 5000 } });
      assert(!el.shadowRoot.querySelector('.is-registered'), 'Completed runner did not leave after the hold');
      assert(el.shadowRoot.querySelector('.is-approaching') === activeRunner, 'Active runner must remain in place when a completed runner is removed');
      assert(activeRunner.dataset.key === activeKey, 'Active runner identity changed while another runner left');
      await capture(`${manifest.id}-after-hold`);
      await el.updateAction({ data: { ...data, title: '', presentation: { ...data.presentation, language: 'sv' } } });
      assert(el.shadowRoot.textContent.includes('På väg mot Mål'), 'Swedish finish-watch labels did not apply');
      await capture(`${manifest.id}-sv`);
    }
    await el.updateAction({ data: { ...data, title: 'Updated title', text: 'Updated text' } });
    await frames();
    await el.updateAction({ data: { ...data, presentation: { ...data.presentation, identity: 'both', logoMode: 'custom', logoUrl: '/templates/sets/standard/split-control-logo.svg' } } });
    for (const img of el.shadowRoot.querySelectorAll('img')) { await img.decode(); }
    await capture(`${manifest.id}-custom-logo`);
    await el.updateAction({ data: { ...data, results: [], presentation: { ...data.presentation, logoMode: 'none' } } });
    await frames();
    assert(!el.shadowRoot.textContent.includes('Unknown graphic:'), 'Empty data broke view');
    if (manifest.stepCount === undefined || manifest.stepCount === 1) {
      // OGraf v1: playing past the last step of a graphic with a known step count ends it
      const end = await el.playAction({ delta: 1, skipAnimation: true });
      assert(end.currentStep === undefined, 'Playing past the only step must report no step');
      const ended = el.shadowRoot.querySelector('.gfx');
      if (ended) assert(ended.dataset.state === 'out', 'Playing past the only step must take the graphic off');
      const again = await el.playAction({ skipAnimation: true });
      assert(again.currentStep === 0, 'Play after the end must show step 0 again');
    }
    const stopped = await el.stopAction({ skipAnimation: true });
    assert(stopped === undefined || !('currentStep' in stopped), 'stopAction() returns no step');
    const gfx = el.shadowRoot.querySelector('.gfx');
    if (gfx) assert(gfx.dataset.state === 'out', 'Hide did not set out state');
    await el.dispose();
    assert(!el.shadowRoot.childNodes.length, 'Dispose left DOM nodes');
    assert(errors.length === errorStart, errors.slice(errorStart).join('\n'));
    result.ok = true;
  } catch (error) {
    result.error = error.stack || String(error);
  } finally {
    try { await el?.dispose?.(); } catch { /* failure already recorded */ }
    el?.remove();
  }
  results.push(result);
}
for (const { manifest } of catalogue.filter(x => x.manifest.v_olgrafik_kind === 'runner-presentations')) {
  const normal = results.find(r => r.id === `${manifest.v_olgrafik_set}-start-list`)?.geometry;
  const presentation = results.find(r => r.id === manifest.id);
  if (normal && presentation?.geometry && (normal.x !== presentation.geometry.x || normal.y !== presentation.geometry.y || normal.width !== presentation.geometry.width)) {
    presentation.ok = false;
    presentation.error = 'Presentation placement/width differs from the normal start list';
  }
}
await fetch('/result', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ total: results.length, failed: results.filter(r => !r.ok).length, results }) });
