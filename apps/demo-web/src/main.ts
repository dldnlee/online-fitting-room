import type { BodyKey, Locale, SampleProduct, Sex, SizeResult, Verdict, Zone } from '@fitting-room/fit-engine';
import './style.css';
import * as api from './api';
import { STRINGS, type Strings } from './i18n';
import { figureTop } from './bodyGeometry';
import { Stage, type ZoneVerdicts } from './mannequin';

// ---- slider configuration ----------------------------------------------------------------------------------

type SliderGroup = 'girthGroup' | 'lengthGroup';

const SLIDERS: Array<{ key: BodyKey; min: number; max: number; group: SliderGroup }> = [
  { key: 'chest', min: 60, max: 140, group: 'girthGroup' },
  { key: 'waist', min: 50, max: 130, group: 'girthGroup' },
  { key: 'hip', min: 70, max: 150, group: 'girthGroup' },
  { key: 'thigh', min: 38, max: 80, group: 'girthGroup' },
  { key: 'shoulder', min: 30, max: 60, group: 'lengthGroup' },
  { key: 'sleeve', min: 40, max: 80, group: 'lengthGroup' },
  { key: 'backLength', min: 30, max: 55, group: 'lengthGroup' },
  { key: 'legLength', min: 65, max: 125, group: 'lengthGroup' },
];

/** Size-chart columns, in display order. The engine's ZONES, kept here so the browser bundle holds no engine code. */
const CHART_ZONES = ['chest', 'waist', 'hip', 'thigh', 'shoulder', 'sleeve', 'length'] as const satisfies readonly Zone[];
const LINEAR_CHART_ZONES: readonly Zone[] = ['shoulder', 'sleeve', 'length'];

// ---- state ----------------------------------------------------------------------------------------------------

interface State {
  locale: Locale;
  sex: Sex;
  heightCm: number;
  weightKg: number;
  body: Record<BodyKey, number>;
  products: SampleProduct[];
  productId: string;
  fit: api.FitResponse | null;
  selected: string | null;
  userPicked: boolean;
  error: string | null;
  loading: boolean;
}

const state: State = {
  locale: navigator.language.startsWith('ko') ? 'ko' : 'en',
  sex: 'female',
  heightCm: 165,
  weightKg: 58,
  body: { chest: 86, waist: 71, hip: 93, thigh: 54, shoulder: 39, sleeve: 53, backLength: 38, legLength: 95 },
  products: [],
  productId: '',
  fit: null,
  selected: null,
  userPicked: false,
  error: null,
  loading: true,
};

const t = (): Strings => STRINGS[state.locale];

// ---- tiny DOM helpers -----------------------------------------------------------------------------------------

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { class?: string; text?: string; attrs?: Record<string, string> } = {},
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.text !== undefined) node.textContent = props.text;
  for (const [k, v] of Object.entries(props.attrs ?? {})) node.setAttribute(k, v);
  for (const c of children) node.append(c);
  return node;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number): (...a: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

const zoneLabel = (z: Zone): string => t()[z];

/** Label of a body measurement slider. Differs from the garment zone label for the lengths (e.g. sleeve -> arm length). */
function bodyLabel(key: BodyKey): string {
  const s = t();
  switch (key) {
    case 'shoulder':
      return s.shoulderWidth;
    case 'sleeve':
      return s.armLength;
    case 'backLength':
      return s.backLength;
    case 'legLength':
      return s.legLength;
    default:
      return s[key];
  }
}

/** The engine reports below/above range as tight/loose; for lengths that reads as narrow/wide and short/long. */
function zoneVerdictLabel(zone: Zone, verdict: Verdict): string {
  const s = t();
  if (verdict === 'fit') return s.fit;
  if (zone === 'shoulder') return verdict === 'tight' ? s.narrow : s.wide;
  if (zone === 'sleeve' || zone === 'length') return verdict === 'tight' ? s.short : s.long;
  return verdict === 'tight' ? s.tight : s.loose;
}

// ---- stage ------------------------------------------------------------------------------------------------------

const stage = new Stage({ container: $('stage') });

function currentProduct(): SampleProduct | undefined {
  return state.products.find((p) => p.id === state.productId);
}

function refreshMannequin(): void {
  const params = { heightCm: state.heightCm, ...state.body };
  stage.mannequin.update(params);
  stage.ensureFits(figureTop(params)); // long legs or back make the figure taller than the height field
  stage.requestRender();
}

function refreshVerdicts(): void {
  const size = state.fit?.fit.sizes.find((s) => s.label === state.selected);
  const verdicts: ZoneVerdicts = {};
  for (const z of size?.zones ?? []) verdicts[z.zone] = z.verdict;
  stage.mannequin.setVerdicts(verdicts);
  stage.requestRender();
}

// ---- static UI -----------------------------------------------------------------------------------------------

const sliderEls = new Map<BodyKey, { input: HTMLInputElement; output: HTMLOutputElement; label: HTMLElement }>();

function buildSliders(): void {
  const root = $('sliders');
  let group: SliderGroup | null = null;
  for (const { key, min, max, group: g } of SLIDERS) {
    if (g !== group) {
      group = g;
      root.append(h('h3', { class: 'small-title', attrs: { 'data-i18n': g } })); // text set by applyLocale
    }
    const label = h('label', { attrs: { for: `slider-${key}` } });
    const input = h('input', {
      attrs: { id: `slider-${key}`, type: 'range', min: String(min), max: String(max), step: '0.5' },
    });
    const output = h('output', { attrs: { for: `slider-${key}` } });
    input.addEventListener('input', () => {
      state.body[key] = Number(input.value);
      output.textContent = `${Number(input.value).toFixed(1)} ${t().cm}`;
      refreshMannequin();
      scheduleFit();
    });
    root.append(h('div', { class: 'slider' }, label, input, output));
    sliderEls.set(key, { input, output, label });
  }
}

function syncSliders(): void {
  for (const [key, el] of sliderEls) {
    el.input.value = String(state.body[key]);
    el.output.textContent = `${state.body[key].toFixed(1)} ${t().cm}`;
    el.label.textContent = bodyLabel(key);
  }
}

function applyLocale(): void {
  document.documentElement.lang = state.locale;
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset.i18n as keyof Strings;
    const v = t()[key];
    if (typeof v === 'string') el.textContent = v;
  }
  $('lang').textContent = t().language;

  const sex = $<HTMLSelectElement>('sex');
  sex.replaceChildren(
    ...(['female', 'male', 'unspecified'] as const).map((s) => {
      const o = h('option', { text: t()[s], attrs: { value: s } });
      o.selected = s === state.sex;
      return o;
    }),
  );

  const product = $<HTMLSelectElement>('product');
  product.replaceChildren(
    ...state.products.map((p) => {
      const o = h('option', { text: p.name[state.locale], attrs: { value: p.id } });
      o.selected = p.id === state.productId;
      return o;
    }),
  );

  const legend = $('legend');
  legend.replaceChildren(
    h('span', {}, h('i', { class: 'dot tight' }), t().legendTight),
    h('span', {}, h('i', { class: 'dot fit' }), t().fit),
    h('span', {}, h('i', { class: 'dot loose' }), t().legendLoose),
  );

  syncSliders();
  renderChart();
  renderResult();
}

// ---- size chart + result rendering ------------------------------------------------------------------------

function renderChart(): void {
  const product = currentProduct();
  const root = $('chart');
  if (!product) {
    root.replaceChildren();
    return;
  }
  const { chart } = product;
  const zones = CHART_ZONES.filter((z) => chart.sizes.some((s) => s[z] !== undefined));
  const basis = chart.basis === 'girth' ? t().girthWord : t().flat;
  const linearNote = zones.some((z) => LINEAR_CHART_ZONES.includes(z)) ? `; ${t().linearNote}` : '';
  $('chart-note').textContent = `(${t().chartNote(basis)}${linearNote})`;

  const head = h('tr', {}, h('th', { text: '' }), ...zones.map((z) => h('th', { text: zoneLabel(z) })));
  const rows = chart.sizes.map((s) =>
    h('tr', {}, h('td', { text: s.label }), ...zones.map((z) => h('td', { text: s[z] === undefined ? '–' : String(s[z]) }))),
  );
  root.replaceChildren(h('table', {}, h('thead', {}, head), h('tbody', {}, ...rows)));
}

const overallClass = (o: SizeResult['overall']): string => (o === 'mixed' ? 'mixed' : o);

function renderResult(): void {
  const root = $('result');
  if (state.error) {
    root.replaceChildren(h('p', { class: 'error', text: state.error }));
    return;
  }
  if (!state.fit) {
    root.replaceChildren(h('p', { class: 'muted', text: t().loading }));
    return;
  }

  const { fit } = state.fit;
  const selected = fit.sizes.find((s) => s.label === state.selected) ?? fit.sizes[0]!;

  const headline = h('div', { class: `headline ${fit.status}`, text: fit.explanation });

  const chips = h(
    'div',
    { class: 'chips', attrs: { role: 'group' } },
    ...fit.sizes.map((s) => {
      const isBest = s.label === (fit.recommended ?? fit.closest);
      const chip = h(
        'button',
        { class: 'chip', attrs: { type: 'button', 'aria-pressed': String(s.label === selected.label) } },
        h('i', { class: `dot ${overallClass(s.overall)}` }),
        s.label,
      );
      if (isBest) chip.append(h('span', { class: 'star', text: `★ ${fit.recommended ? t().recommended : t().closest}` }));
      chip.addEventListener('click', () => {
        state.selected = s.label;
        state.userPicked = true;
        renderResult();
        refreshVerdicts();
      });
      return chip;
    }),
  );

  const table = h(
    'table',
    {},
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        h('th', { text: t().zone }),
        h('th', { text: t().bodyGirth }),
        h('th', { text: t().garmentGirth }),
        h('th', { text: t().ease }),
        h('th', { text: t().verdict }),
      ),
    ),
    h(
      'tbody',
      {},
      ...selected.zones.map((z) =>
        h(
          'tr',
          {},
          h('td', { text: zoneLabel(z.zone) }),
          h('td', { text: z.bodyGirth.toFixed(1) }),
          h('td', { text: z.garmentGirth.toFixed(1) }),
          h('td', { text: `${z.ease > 0 ? '+' : ''}${z.ease.toFixed(1)}` }),
          h('td', {}, h('span', { class: `badge-verdict ${z.verdict}`, text: zoneVerdictLabel(z.zone, z.verdict) })),
        ),
      ),
    ),
  );

  root.replaceChildren(headline, chips, table);
}

// ---- data flow ---------------------------------------------------------------------------------------------------

let fitSeq = 0;
async function runFit(): Promise<void> {
  const product = currentProduct();
  if (!product) return;
  const seq = ++fitSeq;
  try {
    const res = await api.fit(state.body, product.chart, state.locale);
    if (seq !== fitSeq) return; // a newer request superseded this one
    state.fit = res;
    state.error = null;
    const labels = res.fit.sizes.map((s) => s.label);
    if (!state.userPicked || !state.selected || !labels.includes(state.selected)) {
      state.selected = res.fit.recommended ?? res.fit.closest;
      state.userPicked = false;
    }
  } catch (e) {
    if (seq !== fitSeq) return;
    state.fit = null;
    state.error = e instanceof api.ApiRequestError && e.code === 'NETWORK' ? t().apiDown : `${t().apiError}: ${(e as Error).message}`;
  }
  state.loading = false;
  renderResult();
  refreshVerdicts();
}
const scheduleFit = debounce(() => void runFit(), 90);

let estimateSeq = 0;
async function applyEstimate(): Promise<void> {
  const seq = ++estimateSeq;
  try {
    const est = await api.estimateBody(state.heightCm, state.weightKg, state.sex);
    if (seq !== estimateSeq) return;
    Object.assign(state.body, est.measurements);
    syncSliders();
    refreshMannequin();
  } catch (e) {
    if (seq !== estimateSeq) return;
    state.error = e instanceof api.ApiRequestError && e.code === 'NETWORK' ? t().apiDown : `${t().apiError}: ${(e as Error).message}`;
    renderResult();
    return;
  }
  await runFit();
}
const scheduleEstimate = debounce(() => void applyEstimate(), 250);

function wireInputs(): void {
  const height = $<HTMLInputElement>('height');
  const weight = $<HTMLInputElement>('weight');
  height.value = String(state.heightCm);
  weight.value = String(state.weightKg);

  const onBodyBasics = (): void => {
    const hVal = Number(height.value);
    const wVal = Number(weight.value);
    if (!(hVal >= 100 && hVal <= 230 && wVal >= 25 && wVal <= 300)) return; // wait until both are valid
    const heightChanged = hVal !== state.heightCm;
    state.heightCm = hVal;
    state.weightKg = wVal;
    if (heightChanged) stage.frame(hVal);
    scheduleEstimate();
  };
  height.addEventListener('input', onBodyBasics);
  weight.addEventListener('input', onBodyBasics);

  $<HTMLSelectElement>('sex').addEventListener('change', (e) => {
    state.sex = (e.target as HTMLSelectElement).value as Sex;
    scheduleEstimate();
  });

  $<HTMLSelectElement>('product').addEventListener('change', (e) => {
    state.productId = (e.target as HTMLSelectElement).value;
    state.userPicked = false;
    state.selected = null;
    state.fit = null;
    renderChart();
    renderResult();
    void runFit();
  });

  $('lang').addEventListener('click', () => {
    state.locale = state.locale === 'ko' ? 'en' : 'ko';
    applyLocale();
    void runFit(); // explanation text comes from the API in the chosen locale
  });
}

// ---- boot --------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  buildSliders();
  wireInputs();
  applyLocale();
  stage.frame(state.heightCm);
  refreshMannequin();

  try {
    state.products = await api.getSamples();
    state.productId = state.products[0]?.id ?? '';
  } catch (e) {
    state.error = e instanceof api.ApiRequestError && e.code === 'NETWORK' ? t().apiDown : `${t().apiError}: ${(e as Error).message}`;
    state.loading = false;
    applyLocale();
    return;
  }
  applyLocale();
  await applyEstimate();
}

void main();
