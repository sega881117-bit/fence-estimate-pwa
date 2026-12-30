'use client';

import './estimate.css';
import './gate-fields.css';
import './calculator-ux.css';

import { FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { deriveFenceUnitPrice } from '../lib/target-fence-price.mjs';
import { estimateMatches, estimateExpiresAt, isEstimateExpired, retainRecentEstimates } from '../lib/estimate-history.mjs';
import { PRICE_CACHE_KEY, makeDefaultPriceCache, readPriceCache, needsPriceCheck, recordPriceCheck, acceptPriceUpdate, fetchPriceCatalog } from '../lib/price-cache.mjs';

const PRICE_API = 'https://fence-prices.sega881117.workers.dev/v1/prices';
const materials = {
  profile_one: { label: 'Профлист односторонний', heights: ['1.5', '1.8', '2', '2.2', '2.5', '3'], priceKeys: { '1.8': 'profile_single_1_8', '2': 'profile_single_2_0' } },
  profile_two: { label: 'Профлист двусторонний', heights: ['1.5', '1.8', '2', '2.2', '2.5', '3'], priceKeys: { '1.8': 'profile_double_1_8', '2': 'profile_double_2_0' } },
  picket_single: { label: 'Евроштакетник, один ряд', heights: ['1.5', '1.8', '2', '2.2', '2.5', '3'], priceKeys: { '1.8': 'picket_single_1_8', '2': 'picket_single_2_0' } },
  // В текущем утверждённом прайсе этой отдельной позиции нет: цену задают вручную.
  picket_double_single: { label: 'Евроштакетник 2х сторонний, один ряд', heights: ['1.5', '1.8', '2', '2.2', '2.5', '3'], priceKeys: {} },
  picket_chess: { label: 'Евроштакетник, шахматка', heights: ['1.5', '1.8', '2', '2.2', '2.5', '3'], priceKeys: { '1.8': 'picket_chess_1_8', '2': 'picket_chess_2_0' } },
  mesh3d: { label: '3D-сетка', heights: ['1.7', '2'], priceKeys: { '1.7': 'mesh3d_1_7', '2': 'mesh3d_2_0' } },
  chainlink: { label: 'Сетка-рабица', heights: ['1.8', '2'], priceKeys: { '1.8': 'chainlink_1_8', '2': 'chainlink_2_0' } },
  frame: { label: 'Каркас забора', heights: ['1.8', '2'], priceKeys: {} },
} as const;
type Material = keyof typeof materials;
type PriceCatalog = Record<string, number>;
type Wicket = 'adjacent' | 'separate' | 'none';
type GateCount = number | '';
type SwingGate = { id: string; width: string; count: GateCount; price: number | '' };
type MetalOptions = { thickness?: '0.4' | '0.45' | '0.5'; wave?: 'С8' | 'С20' | 'С21' };
type FenceSection = MetalOptions & { id: string; material: Material; height: string; length: number | ''; fencePrice: number | ''; gapCm?: number | '' };
type NumericKey = 'length' | 'fencePrice' | 'targetTotal' | 'swingPrice' | 'slidingPrice' | 'swingCount' | 'slidingCount' | 'wicketPrice' | 'wicketCount' | 'deliveryPrice' | 'extension' | 'paint' | 'gravel' | 'pTrim';
type State = MetalOptions & {
  extraSections: FenceSection[]; targetSection: string; gapCm?: number | '';
  mode: 'standard' | 'fence'; material: Material; height: string; length: number; fencePrice: number; targetTotal: number;
  swingEnabled: boolean; swingWidth: string; swingPrice: number; swingCount: GateCount; extraSwingGates?: SwingGate[];
  slidingEnabled: boolean; slidingAutomation: boolean; slidingWidth: string; slidingPrice: number; slidingCount: GateCount;
  wicket: Wicket; wicketPrice: number; wicketCount: number;
  deliveryPrice: number; extension: number; paint: number; gravel: number; pTrim: number;
};
type Line = { title: string; details: string[]; unit: string; quantity: number; unitPrice: number; amount: number; manual?: boolean; requiresReview?: boolean };
type SavedCalculation = { id: string; name: string; updatedAt: string; state: State; prices: PriceCatalog; total: number };
const SAVED_KEY = 'fence-estimate-library-v1';
const DRAFT_KEY = 'fence-estimate-draft-v2';
const initial: State = {
  extraSections: [], targetSection: 'first',
  mode: 'standard', material: 'profile_one', height: '2', length: 70, fencePrice: 0, targetTotal: 0,
  swingEnabled: true, swingWidth: '4', swingPrice: 0, swingCount: 1, extraSwingGates: [],
  slidingEnabled: false, slidingAutomation: false, slidingWidth: '4', slidingPrice: 0, slidingCount: 1,
  wicket: 'adjacent', wicketPrice: 0, wicketCount: 1, deliveryPrice: 0, extension: 0, paint: 0, gravel: 0, pTrim: 0,
};
const numericRules: Record<NumericKey, { min: number; integer?: boolean; blankWhenZero?: boolean }> = {
  length: { min: 1, integer: true, blankWhenZero: true },
  fencePrice: { min: 0, blankWhenZero: true }, targetTotal: { min: 0, blankWhenZero: true }, swingPrice: { min: 0, blankWhenZero: true }, slidingPrice: { min: 0, blankWhenZero: true },
  swingCount: { min: 1, integer: true }, slidingCount: { min: 1, integer: true }, wicketCount: { min: 1, integer: true }, wicketPrice: { min: 0, blankWhenZero: true },
  deliveryPrice: { min: 0, blankWhenZero: true }, extension: { min: 0 }, paint: { min: 0 }, gravel: { min: 0 }, pTrim: { min: 0 },
};
const money = (value: number) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(value) + ' руб.';
const gateCount = (value: GateCount) => typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 1;
const rate = (prices: PriceCatalog | null, key: string) => Number(prices?.[key]) || 0;
const swingGatesFor = (s: State): SwingGate[] => s.swingEnabled ? [{ id: 'first', width: s.swingWidth, count: s.swingCount, price: s.swingPrice }, ...(s.extraSwingGates ?? [])] : [];
const swingUnitFor = (gate: SwingGate, prices: PriceCatalog | null): number | null => Number(gate.price) > 0 ? Number(gate.price) : gate.width === '5' ? rate(prices, 'swing_5') : ['3', '3.5', '4'].includes(gate.width) ? rate(prices, 'swing_3_4') : null;
const materialPriceKey = (material: Material, height: string) => (materials[material].priceKeys as Record<string, string>)[height] || '';
const heightForMaterial = (material: Material, height: string) => (materials[material].heights as readonly string[]).includes(height) ? height : material === 'mesh3d' ? '1.7' : '2';
const LENGTH_SCOPE_NOTE = 'Метраж указан с учётом ворот и калиток — это общая длина ограждения.';
const gapSettingsFor = (material: Material) => material === 'picket_single' ? { min: 1, step: 0.5, defaultValue: 3 } : material === 'picket_chess' ? { min: 4, step: 0.5, defaultValue: 7 } : null;
const gapFor = (material: Material, value?: number | '') => {
  const settings = gapSettingsFor(material);
  if (!settings) return 3;
  return typeof value === 'number' && Number.isFinite(value) && value >= settings.min && Number.isInteger(value * 2) ? value : settings.defaultValue;
};
const sectionsFor = (s: State): FenceSection[] => [{ id: 'first', material: s.material, height: s.height, length: s.length, fencePrice: s.fencePrice, gapCm: s.gapCm, thickness: s.thickness, wave: s.wave }, ...s.extraSections];
const totalLengthFor = (s: State) => sectionsFor(s).reduce((sum, section) => sum + Number(section.length), 0);
const lengthCaptionFor = (s: State) => 'Общий метраж: ' + totalLengthFor(s).toLocaleString('ru-RU') + ' м, с учётом ворот и калиток.';
const deliveryUnitFor = (s: State, prices: PriceCatalog | null) => rate(prices, totalLengthFor(s) <= 60 ? 'delivery_0_60' : totalLengthFor(s) <= 120 ? 'delivery_61_120' : 'delivery_121_plus');
// Old drafts used 1.8 as an alias for the 1.7 tariff. Correct the editable copy,
// leaving the saved snapshot untouched until a new variant is created.
const normalizeMeshHeights = (state: State): State => ({
  ...state,
  height: state.material === 'mesh3d' && state.height === '1.8' ? '1.7' : state.height,
  extraSections: state.extraSections.map(section => section.material === 'mesh3d' && section.height === '1.8' ? { ...section, height: '1.7' } : section),
});
const sectionUnit = (section: FenceSection, prices: PriceCatalog | null) => Number(section.fencePrice) > 0 ? Number(section.fencePrice) : rate(prices, materialPriceKey(section.material, section.height));
const targetFor = (s: State, fixedTotal: number, prices: PriceCatalog | null) => {
  const sections = sectionsFor(s);
  const selected = sections.find(section => section.id === s.targetSection) || sections[0];
  const otherFences = sections.filter(section => section.id !== selected.id).reduce((sum, section) => sum + Number(section.length) * sectionUnit(section, prices), 0);
  return deriveFenceUnitPrice({ targetTotal: s.targetTotal, length: Number(selected.length), fixedTotal: fixedTotal + otherFences });
};
const slidingUnitFor = (s: State, prices: PriceCatalog | null): number | null => {
  if (s.slidingPrice > 0) return s.slidingPrice;
  if (s.slidingAutomation) return s.slidingWidth === '4' ? 100000 : s.slidingWidth === '5' ? 110000 : null;
  return s.slidingWidth === '5' ? rate(prices, 'sliding_5') : ['3', '3.5', '4'].includes(s.slidingWidth) ? rate(prices, 'sliding_3_4') : null;
};
const fixedTotalFor = (s: State, prices: PriceCatalog | null) => {
  const length = totalLengthFor(s);
  const delivery = s.deliveryPrice > 0 ? s.deliveryPrice : length <= 60 ? rate(prices, 'delivery_0_60') : length <= 120 ? rate(prices, 'delivery_61_120') : rate(prices, 'delivery_121_plus');
  if (s.mode === 'fence') return delivery;
  let total = 0;
  for (const gate of swingGatesFor(s)) {
    total += (swingUnitFor(gate, prices) ?? 0) * gateCount(gate.count);
  }
  if (s.slidingEnabled) {
    const unit = slidingUnitFor(s, prices) ?? 0;
    total += unit * gateCount(s.slidingCount);
  }
  if (s.wicket !== 'none') total += (s.wicketPrice > 0 ? s.wicketPrice : s.wicket === 'separate' ? rate(prices, 'wicket_separate') : rate(prices, 'wicket_adjacent')) * Math.max(1, s.wicketCount);
  total += delivery;
  total += s.extension * 300 + s.paint * 300 + s.gravel * 300 + s.pTrim * 250;
  return total;
};
const fenceSpec = (material: Material, height: string, gapCm?: number | '', options: MetalOptions = {}) => {
  const h = height.replace('.', ',');
  const post = String(Number(height) + 1).replace('.', ',');
  const tall = Number(height) >= 2.5;
  const rails = height === '3' ? '4 лаги' : height === '2.5' ? '3 лаги' : '2 лаги';
  const thickness = (options.thickness || '0.4').replace('.', ',');
  const posts = tall ? 'столбы L-' + String(Number(height) + 1.5).replace('.', ',') + ' м, 80×80, толщина стенки 3 мм;' : null;
  const installation = 'забивание столбов на глубину ' + (tall ? '1,5' : '1,2') + ' м с шагом 2,5 м;';
  const standardPosts = 'столбы L-' + post + ' м, 60×60, толщина стенки 2 мм;';
  if (material === 'profile_one' || material === 'profile_two') {
    const twoSided = material === 'profile_two';
    return { title: 'Забор из профнастила, покрытие ' + (twoSided ? 'двухстороннее' : 'одностороннее') + '; высота Н-' + h + ' м; ' + rails + '.', details: [
      'профнастил ' + (options.wave || 'С8') + ', ' + thickness + ' мм, RAL 7024, НЛМК;', posts || standardPosts, 'лаги 40×20, толщина стенки 1,5 мм;', 'пластиковые заглушки на столбах;', 'саморезы в цвет профнастила;', installation, twoSided ? 'покраска каркаса: Эмаль Dali 3в1.' : 'грунтовка ГФ-021 светло-серого цвета.'
    ] };
  }
  if (material === 'picket_single' || material === 'picket_double_single' || material === 'picket_chess') {
    const chess = material === 'picket_chess';
    const twoSided = material !== 'picket_single';
    return { title: 'Забор из евроштакетника, покрытие ' + (twoSided ? 'двухстороннее' : 'одностороннее') + '; высота Н-' + h + ' м; ' + rails + '.', details: [
      'евроштакетник М-образный, ' + thickness + ' мм, RAL 7024, зазор ' + String(gapFor(material, gapCm)).replace('.', ',') + ' см, порядок ' + (chess ? 'Шахматный' : 'Обычный') + ';', posts || standardPosts, 'лаги 40×20, толщина стенки 1,5 мм;', 'пластиковые заглушки на столбах;', 'саморезы в цвет евроштакетника;', installation, twoSided ? 'покраска каркаса: Эмаль Dali 3в1.' : 'грунтовка ГФ-021 светло-серого цвета.'
    ] };
  }
  if (material === 'mesh3d') {
    const meshPost = String(Number(height) + 1.2).replace('.', ',');
    return { title: 'Забор 3D, высота ' + h + ' м.', details: ['секции 3D RAL 8017, толщина прутка 4 мм;', '3 скобы на 1 секцию;', 'столбы 60×60, L-' + meshPost + ' м, толщина стенки 2 мм, покраска DALI RAL 8017;', 'забивание столбов с шагом 2,5 м и заглублением 1,2 м.'] };
  }
  if (material === 'chainlink') return { title: 'Забор из сетки рабицы в натяжку; высота Н-' + h + ' м.', details: ['оцинкованная сетка-рабица с ячейками 50×50 мм, толщина 1,8 мм;', 'столбы L-' + post + ' м, 60×40, толщина стенки 1,5 мм;', 'грунтовка ГФ-021 светло-серого цвета;', 'пластиковые заглушки на столбах;', 'забивание столбов на глубину до 1 м с шагом 2,5 м.'] };
  return { title: 'Каркас забора; высота Н-' + h + ' м; 2 лаги.', details: [standardPosts, 'лаги 40×20, толщина стенки 1,5 мм;', 'пластиковые заглушки на столбах;', 'забивание столбов на глубину 1,2 м с шагом 2,5 м;', 'грунтовка ГФ-021 светло-серого цвета.'] };
};

const calculateQuote = (s: State, prices: PriceCatalog | null) => {
    const list: Line[] = [];
    const sections = sectionsFor(s);
    for (const section of sections) {
      const fence = fenceSpec(section.material, section.height, section.gapCm, section);
      const unit = sectionUnit(section, prices);
      list.push({ ...fence, unit: 'м.п.', quantity: Number(section.length), unitPrice: unit, amount: Number(section.length) * unit, manual: Number(section.fencePrice) > 0 });
    }
    if (s.mode === 'standard') {
      for (const gate of swingGatesFor(s)) {
        const unit = swingUnitFor(gate, prices);
        if (unit !== null) list.push({ title: 'Каркас распашных ворот ' + gate.width.replace('.', ',') + '×' + s.height.replace('.', ',') + ' м, открывается наружу.', details: ['каркас из профтрубы 40×20, толщина стенки 1,5 мм;', 'столбы 80×80, толщина стенки 3 мм;', 'заглубление на 1,5 м;', 'изнутри запирающее устройство «гусь» с проушинами для замка;', '2 нижних стопора;', 'петли 25×120 мм.'], unit: 'шт.', quantity: gateCount(gate.count), unitPrice: unit, amount: unit * gateCount(gate.count), manual: Number(gate.price) > 0, requiresReview: Number(gate.price) > 0 || Number(gate.width) > 5 });
      }
      if (s.slidingEnabled) {
        const unit = slidingUnitFor(s, prices);
        if (unit !== null) list.push({ title: 'Откатные ворота ' + s.slidingWidth.replace('.', ',') + '×' + s.height.replace('.', ',') + (s.slidingAutomation ? ' м, с автоматическим приводом RTech 1000.' : ' м, с ручным механизмом.'), details: [...(s.slidingAutomation ? ['Автоматика RTech 1000: мотор, 2 пульта, сигнальная лампа;'] : []), 'рама из профтрубы 60×40, толщина стенки 1,5 мм; несущая балка; роликовые каретки;', 'концевой разгрузочный ролик; нижний улавливатель;', 'направляющая с роликами; верхний улавливатель; заглушки;', 'опорный столб; ответный столб;', s.slidingAutomation ? 'фундамент для роликовых кареток: сваи 89 мм, длина 2 м, 2 шт. на тумбу.' : 'фундамент для роликовых кареток: сваи 89, 2 шт. на тумбу.'], unit: 'шт.', quantity: gateCount(s.slidingCount), unitPrice: unit, amount: unit * gateCount(s.slidingCount), manual: s.slidingPrice > 0, requiresReview: s.slidingPrice > 0 || Number(s.slidingWidth) > 5 });
      }
      if (s.wicket !== 'none') {
        const unit = s.wicketPrice > 0 ? s.wicketPrice : s.wicket === 'separate' ? rate(prices, 'wicket_separate') : rate(prices, 'wicket_adjacent');
        const separate = s.wicket === 'separate';
        list.push({ title: separate ? 'Каркас отдельно стоящей калитки 1×' + s.height.replace('.', ',') + ' м, на двух столбах, открывается наружу.' : 'Каркас рядом стоящей калитки 1×' + s.height.replace('.', ',') + ' м, на одном столбе, открывается наружу.', details: ['каркас из профтрубы 40×20, толщина стенки 1,5 мм;', separate ? 'два столба 80×80, толщина стенки 3 мм;' : 'один столб 80×80, толщина стенки 3 мм;', 'заглубление на 1,5 м;', 'петли 25×120 мм;', 'врезной замок в подарок 🎁.'], unit: 'шт.', quantity: Math.max(1, s.wicketCount), unitPrice: unit, amount: unit * Math.max(1, s.wicketCount), manual: s.wicketPrice > 0, requiresReview: s.wicketPrice > 0 });
      }
      if (s.extension) list.push({ title: 'Удлинение столбов до 1,5 м', details: [], unit: 'м.п.', quantity: s.extension, unitPrice: 300, amount: s.extension * 300, requiresReview: true });
      if (s.paint) list.push({ title: 'Покраска каркаса Эмаль 3в1 по металлу', details: [], unit: 'м.п.', quantity: s.paint, unitPrice: 300, amount: s.paint * 300, requiresReview: true });
      if (s.gravel) list.push({ title: 'Забутовка щебнем на всю глубину', details: [], unit: 'м.п.', quantity: s.gravel, unitPrice: 300, amount: s.gravel * 300 });
      if (s.pTrim) list.push({ title: 'Декоративная П-планка', details: [], unit: 'м.п.', quantity: s.pTrim, unitPrice: 250, amount: s.pTrim * 250 });
    }
    const totalLength = totalLengthFor(s);
    const automaticDelivery = totalLength <= 60 ? rate(prices, 'delivery_0_60') : totalLength <= 120 ? rate(prices, 'delivery_61_120') : rate(prices, 'delivery_121_plus');
    const delivery = s.deliveryPrice > 0 ? s.deliveryPrice : automaticDelivery;
    list.push({ title: 'Доставка', details: ['доставка материалов и бригады.'], unit: 'рейс', quantity: 1, unitPrice: delivery, amount: delivery, manual: s.deliveryPrice > 0, requiresReview: s.deliveryPrice > 0 });
    for (const line of list) line.amount = Math.round(line.amount);
    const fixedTotal = list.slice(sections.length).reduce((sum, item) => sum + item.amount, 0);
    let targetError = '';
    let targetApplied = false;
    if (s.targetTotal > 0) {
      const target = targetFor(s, fixedTotal, prices);
      if (target.ok) {
        const index = Math.max(0, sections.findIndex(section => section.id === s.targetSection));
        const fenceLine = list[index];
        // Allocate whole metres between adjacent ruble rates so both the table and PNG add up.
        const amount = Math.round(s.targetTotal) - list.reduce((sum, line, i) => i === index ? sum : sum + line.amount, 0);
        if (amount < 0) return { list, total: list.reduce((sum, line) => sum + line.amount, 0), targetApplied: false, targetLineIndex: index, targetError: 'Желаемый итог меньше суммы остальных позиций.' };
        const base = Math.floor(amount / fenceLine.quantity);
        const extra = amount % fenceLine.quantity;
        const regular = fenceLine.quantity - extra;
        list[index] = { ...fenceLine, quantity: regular, unitPrice: base, amount: regular * base, manual: false, requiresReview: false };
        if (extra > 0) {
          list.splice(index + 1, 0, { ...list[index], title: 'Остаток метража того же участка', details: [],
            quantity: extra, unitPrice: base + 1, amount: extra * (base + 1) });
        }
        targetApplied = true;
      } else targetError = target.message ?? '';
    }
    return { list, total: list.reduce((sum, item) => sum + item.amount, 0), targetError, targetApplied, targetLineIndex: Math.max(0, sections.findIndex(section => section.id === s.targetSection)) };

};

const autoCalculationName = (state: State) => {
  const parts = [totalLengthFor(state).toLocaleString('ru-RU') + ' м'];
  if (state.mode === 'standard') {
    const gates = swingGatesFor(state).reduce((sum, gate) => sum + gateCount(gate.count), 0) + (state.slidingEnabled ? gateCount(state.slidingCount) : 0);
    if (gates > 0) parts.push(gates === 1 ? 'ворота' : 'ворота ×' + gates);
    if (state.wicket !== 'none') parts.push(state.wicketCount === 1 ? 'калитка' : 'калитки ×' + state.wicketCount);
  }
  return parts.join(' · ');
};

export default function Home() {
  const [s, setS] = useState<State>(initial);
  const [result, setResult] = useState(false);
  const [error, setError] = useState('');
  const [shareMessage, setShareMessage] = useState('');
  const [numericDrafts, setNumericDrafts] = useState<Partial<Record<NumericKey, string>>>({});
  const [priceCache, setPriceCache] = useState(makeDefaultPriceCache);
  const priceCacheRef = useRef(priceCache);
  const priceRequestRef = useRef<AbortController | null>(null);
  const priceMountedRef = useRef(false);
  const [checkingPrices, setCheckingPrices] = useState(false);
  const [priceCheckMessage, setPriceCheckMessage] = useState('');
  const currentPrices = priceCache.catalog;
  const [savedPrices, setSavedPrices] = useState<PriceCatalog | null>(null);
  const prices = savedPrices ?? currentPrices;
  const [library, setLibrary] = useState<SavedCalculation[]>([]);
  const [ready, setReady] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [saveName, setSaveName] = useState('');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [storageMessage, setStorageMessage] = useState('');
  const [deleted, setDeleted] = useState<SavedCalculation | null>(null);
  const [heightChanges, setHeightChanges] = useState<Record<string, string>>({});
  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      const legacy = localStorage.getItem('fence-estimate');
      const draft = raw ? JSON.parse(raw) : null;
      if (draft?.state?.material in materials) {
        setS(normalizeMeshHeights({ ...initial, ...draft.state })); setSavedPrices(draft.prices ?? null);
        setActiveId(draft.activeId ?? null); setSaveName(draft.name ?? '');
      } else if (legacy) {
        const state = JSON.parse(legacy);
        if (state.material in materials) setS(normalizeMeshHeights({ ...initial, ...state }));
      }
      const items = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]');
      if (Array.isArray(items)) {
        const valid: SavedCalculation[] = items.filter(item => typeof item?.id === 'string' && typeof item?.name === 'string' && item?.state?.material in materials && Array.isArray(item.state.extraSections) && item.prices && Number.isFinite(item.total));
        const recent = retainRecentEstimates(valid);
        setLibrary(recent);
        if (recent.length < valid.length) {
          localStorage.setItem(SAVED_KEY, JSON.stringify(recent));
          if (draft?.activeId && !recent.some(item => item.id === draft.activeId)) setActiveId(null);
          setStorageMessage('Сметы старше 72 часов удалены автоматически.');
        }
      }
    } catch { setStorageMessage('Не удалось прочитать сохранённые данные. Можно продолжить новый расчёт.'); }
    setReady(true);
    if (!['localhost', '127.0.0.1'].includes(location.hostname)) navigator.serviceWorker?.register('./sw.js', { updateViaCache: 'none' }).then(registration => registration.update()).catch(() => {});
  }, []);
  const persistPriceCache = (next: typeof priceCache) => {
    priceCacheRef.current = next;
    setPriceCache(next);
    try { localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify(next)); } catch { /* The bundled prices remain usable when storage is unavailable. */ }
  };
  const checkPrices = (force = false) => {
    if (priceRequestRef.current || (!force && !needsPriceCheck(priceCacheRef.current))) return;
    const controller = new AbortController();
    priceRequestRef.current = controller;
    persistPriceCache({...priceCacheRef.current, attemptedAt: Date.now()});
    setCheckingPrices(true); setPriceCheckMessage('');
    fetchPriceCatalog(PRICE_API, {signal: controller.signal})
      .then(payload => {
        if (!priceMountedRef.current) return;
        const next = recordPriceCheck(priceCacheRef.current, payload);
        persistPriceCache(next);
        setPriceCheckMessage(next.available ? '' : 'Цены проверены — изменений нет.');
      })
      .catch(() => { if (priceMountedRef.current) setPriceCheckMessage('Не удалось проверить обновления. Можно считать по сохранённому прайсу.'); })
      .finally(() => {
        if (priceRequestRef.current === controller) priceRequestRef.current = null;
        if (priceMountedRef.current) setCheckingPrices(false);
      });
  };
  useEffect(() => {
    priceMountedRef.current = true;
    let cached = makeDefaultPriceCache();
    try { cached = readPriceCache(localStorage.getItem(PRICE_CACHE_KEY)); } catch { /* Use the verified bundled copy. */ }
    persistPriceCache(cached);
    checkPrices();
    const onResume = () => { if (document.visibilityState === 'visible') checkPrices(); };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      priceMountedRef.current = false; priceRequestRef.current?.abort(); priceRequestRef.current = null;
      window.removeEventListener('focus', onResume); document.removeEventListener('visibilitychange', onResume);
    };
  }, []);
  useEffect(() => {
    if (!ready) return;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ state: s, prices: savedPrices, activeId, name: saveName })); }
    catch { setStorageMessage('Не удалось сохранить черновик на устройстве. Проверьте свободное место или настройки браузера.'); }
  }, [s, savedPrices, activeId, saveName, ready]);
  useEffect(() => {
    if (!ready) return;
    const cleanup = () => {
      if (deleted && isEstimateExpired(deleted)) setDeleted(null);
      const recent = retainRecentEstimates(library);
      if (recent.length === library.length) return;
      try {
        localStorage.setItem(SAVED_KEY, JSON.stringify(recent));
        setLibrary(recent);
        if (activeId && !recent.some(item => item.id === activeId)) setActiveId(null);
        setStorageMessage('Сметы старше 72 часов удалены автоматически.');
      } catch { setStorageMessage('Не удалось удалить просроченные сметы из памяти браузера. Проверьте настройки хранения данных.'); }
    };
    cleanup();
    const deadlines = [...library, ...(deleted ? [deleted] : [])].map(estimateExpiresAt).filter(time => Number.isFinite(time));
    const timer = deadlines.length ? window.setTimeout(cleanup, Math.max(0, Math.min(...deadlines) - Date.now())) : undefined;
    const onResume = () => { if (document.visibilityState === 'visible') cleanup(); };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [ready, library, activeId, deleted]);
  const set = <K extends keyof State>(key: K, value: State[K]) => setS(previous => ({ ...previous, [key]: value }));
  const updateSection = (id: string, changes: Partial<FenceSection>) => setS(previous => ({ ...previous, extraSections: previous.extraSections.map(section => section.id === id ? { ...section, ...changes } : section) }));
  const changeMaterial = (id: string, material: Material) => {
    const section = sectionsFor(s).find(item => item.id === id);
    if (!section) return;
    const height = heightForMaterial(material, section.height);
    setHeightChanges(previous => ({ ...previous, [id]: height === section.height ? '' : `Высота ${section.height.replace('.', ',')} м недоступна для выбранного материала. Выбрано ${height.replace('.', ',')} м.` }));
    if (id === 'first') setS(previous => ({ ...previous, material, height, gapCm: undefined }));
    else updateSection(id, { material, height, gapCm: undefined });
  };
  const updateSwingGate = (id: string, changes: Partial<SwingGate>) => setS(previous => ({ ...previous, extraSwingGates: (previous.extraSwingGates ?? []).map(gate => gate.id === id ? { ...gate, ...changes } : gate) }));
  const quote = useMemo(() => { return calculateQuote(s, prices); }, [s, prices]);
  const quoteImage = () => {
    const canvas = document.createElement('canvas');
    const scale = 2;
    const width = 1400;
    const padding = 40;
    const tableWidth = width - padding * 2;
    const columns = [0.502, 0.098, 0.091, 0.143, 0.166].map(part => tableWidth * part);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas недоступен');
    const wrap = (text: string, maxWidth: number, font: string) => {
      context.font = font;
      const words = text.split(' ');
      const lines: string[] = [];
      let line = '';
      words.forEach(word => {
        const next = line ? `${line} ${word}` : word;
        if (line && context.measureText(next).width > maxWidth) { lines.push(line); line = word; } else line = next;
      });
      if (line) lines.push(line);
      return lines;
    };
    const rows = quote.list.map(item => {
      const title = wrap(item.title, columns[0] - 28, '700 23px Arial');
      const details = item.details.flatMap(detail => wrap(`— ${detail}`, columns[0] - 42, '19px Arial'));
      const leftHeight = 20 + title.length * 28 + (details.length ? 7 + details.length * 25 : 0) + 18;
      return { item, title, details, height: Math.max(68, leftHeight) };
    });
    const headerHeight = 54;
    const tableTop = 208;
    const footerHeight = 110;
    const height = tableTop + headerHeight + rows.reduce((sum, row) => sum + row.height, 0) + 72 + footerHeight;
    canvas.width = width * scale;
    canvas.height = height * scale;
    context.scale(scale, scale);
    context.fillStyle = '#f8fbff';
    context.fillRect(0, 0, width, height);
    context.fillStyle = '#ffffff';
    context.fillRect(padding, 28, tableWidth, height - 56);
    context.strokeStyle = '#d5e7f9';
    context.lineWidth = 2;
    context.strokeRect(padding, 28, tableWidth, height - 56);
    context.fillStyle = '#f8fbff';
    context.fillRect(padding, 28, tableWidth, tableTop - 28);
    context.strokeStyle = '#d5e7f9';
    context.beginPath(); context.moveTo(padding, tableTop); context.lineTo(padding + tableWidth, tableTop); context.stroke();
    context.fillStyle = '#43658c'; context.font = '700 19px Arial'; context.fillText('ПРЕДВАРИТЕЛЬНЫЙ РАСЧЁТ', padding + 24, 66);
    context.fillStyle = '#102d64'; context.font = '700 41px Arial'; context.fillText('Смета на устройство забора', padding + 24, 108);
    context.fillStyle = '#43658c'; context.font = '21px Arial'; context.fillText(`от ${new Date().toLocaleDateString('ru-RU')}`, padding + 24, 138);
    context.fillStyle = '#102d64'; context.font = '700 22px Arial'; context.fillText(lengthCaptionFor(s), padding + 24, 178);
    let y = tableTop;
    context.fillStyle = '#d7e9fb'; context.fillRect(padding, y, tableWidth, headerHeight);
    context.fillStyle = '#102d64'; context.font = '700 19px Arial';
    const labels = ['Работы и материалы', 'Ед. изм.', 'Кол-во', 'Цена, руб.', 'Сумма, руб.'];
    let x = padding;
    labels.forEach((label, index) => { context.textAlign = index === 0 ? 'left' : 'center'; context.fillText(label, x + (index === 0 ? 12 : columns[index] / 2), y + 32); x += columns[index]; });
    y += headerHeight;
    const drawCellLines = (lines: string[], xPos: number, yPos: number, font: string, color: string, align: CanvasTextAlign = 'left', lineHeight = 20) => {
      context.font = font; context.fillStyle = color; context.textAlign = align;
      lines.forEach((line, index) => context.fillText(line, xPos, yPos + index * lineHeight));
    };
    rows.forEach(({ item, title, details, height: rowHeight }) => {
      context.fillStyle = '#ffffff'; context.fillRect(padding, y, tableWidth, rowHeight);
      context.strokeStyle = '#d5e7f9'; context.beginPath(); context.moveTo(padding, y + rowHeight); context.lineTo(padding + tableWidth, y + rowHeight); context.stroke();
      let lineX = padding;
      columns.slice(0, -1).forEach(column => { lineX += column; context.beginPath(); context.moveTo(lineX, y); context.lineTo(lineX, y + rowHeight); context.stroke(); });
      drawCellLines(title, padding + 14, y + 25, '700 23px Arial', '#102d64', 'left', 28);
      drawCellLines(details, padding + 22, y + 31 + title.length * 28, '19px Arial', '#43658c', 'left', 25);
      const values = [item.unit, String(item.quantity), money(item.unitPrice), money(item.amount)];
      let valueX = padding + columns[0];
      values.forEach((value, index) => {
        const columnWidth = columns[index + 1];
        const weight = index === 3 ? '700 ' : '';
        context.font = `${weight}19px Arial`;
        const fontSize = Math.min(19, 19 * (columnWidth - 12) / Math.max(1, context.measureText(value).width));
        drawCellLines([value], valueX + columnWidth / 2, y + rowHeight / 2 + 5, `${weight}${fontSize}px Arial`, '#102d64', 'center');
        valueX += columnWidth;
      });
      y += rowHeight;
    });
    context.fillStyle = '#d7e9fb'; context.fillRect(padding, y, tableWidth, 72);
    const totalBaseline = y + 43;
    context.fillStyle = '#102d64'; context.textAlign = 'left'; context.font = '700 21px Arial'; context.fillText('Итого', padding + 14, totalBaseline);
    const captionX = padding + columns[0] + columns[1] + columns[2] + 12;
    const caption = wrap('Включая материалы и работы', columns[3] - 24, '19px Arial');
    drawCellLines(caption, captionX, y + 36 - (caption.length - 1) * 9, '19px Arial', '#102d64', 'left', 18);
    context.textAlign = 'right'; context.font = '700 23px Arial'; context.fillText(money(quote.total), padding + tableWidth - 14, totalBaseline);
    y += 72;
    context.fillStyle = '#f8fbff'; context.fillRect(padding, y, tableWidth, footerHeight);
    context.fillStyle = '#102d64'; context.textAlign = 'left'; context.font = '700 21px Arial'; context.fillText('Предварительная смета', padding + 18, y + 37);
    context.fillStyle = '#43658c'; context.font = '19px Arial'; context.fillText('Действует 7 календарных дней. Окончательная стоимость уточняется после выезда на объект.', padding + 18, y + 66);
    const data = canvas.toDataURL('image/png').split(',')[1];
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    return new File([bytes], 'smeta-zabora.png', { type: 'image/png' });
  };
  const downloadQuoteImage = (file: File) => {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url; link.download = file.name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const shareQuoteImage = () => {
    try {
      const file = quoteImage();
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        setShareMessage('');
        void navigator.share({ title: 'Смета забора', files: [file] }).catch(shareError => {
          if ((shareError as DOMException).name !== 'AbortError') { downloadQuoteImage(file); setShareMessage('Не удалось открыть меню отправки: изображение сметы скачано.'); }
        });
      } else {
        downloadQuoteImage(file);
        setShareMessage('В этом браузере файл сметы скачан: его можно приложить к сообщению вручную.');
      }
    } catch {
      setShareMessage('Не удалось подготовить изображение сметы. Попробуйте ещё раз.');
    }
  };
  const normalizeNumber = (key: NumericKey, raw: string) => {
    if (key === 'length') return Number.isSafeInteger(Number(raw)) && Number(raw) > 0 ? Number(raw) : 0;
    const rule = numericRules[key];
    const value = Number(raw);
    if (!Number.isFinite(value)) return rule.min;
    return Math.max(rule.min, rule.integer ? Math.trunc(value) : value);
  };
  const numericValue = (key: NumericKey) => {
    if (numericDrafts[key] !== undefined) return numericDrafts[key];
    const value = Number(s[key]);
    return numericRules[key].blankWhenZero && value === 0 ? '' : String(value);
  };
  const updateNumber = (key: NumericKey, raw: string) => {
    setNumericDrafts(previous => ({ ...previous, [key]: raw }));
    if (key === 'length') { set('length', normalizeNumber(key, raw)); return; }
    if (raw !== '' && Number.isFinite(Number(raw))) set(key, Number(raw) as State[typeof key]);
  };
  const normalizeInput = (key: NumericKey) => {
    const raw = numericDrafts[key];
    if (raw === undefined) return;
    set(key, normalizeNumber(key, raw) as State[typeof key]);
    setNumericDrafts(previous => { const next = { ...previous }; delete next[key]; return next; });
  };
  const normalizedState = () => {
    const next = { ...s };
    (Object.keys(numericRules) as NumericKey[]).forEach(key => {
      if (numericDrafts[key] !== undefined) next[key] = normalizeNumber(key, numericDrafts[key]!) as never;
    });
    next.extraSwingGates = (next.extraSwingGates ?? []).map(gate => ({ ...gate, count: gateCount(gate.count), price: Math.max(0, Number(gate.price) || 0) }));
    return next;
  };
  const numericInput = (label: string, key: NumericKey, placeholder?: string) => <label>{label}<input id={'field-' + key} type="number" required={key === 'length'} min={numericRules[key].min} step={numericRules[key].integer ? '1' : 'any'} inputMode={numericRules[key].integer ? 'numeric' : 'decimal'} placeholder={placeholder} value={numericValue(key)} onChange={event => updateNumber(key, event.target.value)} onBlur={() => normalizeInput(key)} /></label>;
  const metalInputs = (material: Material, options: MetalOptions, onChange: (changes: MetalOptions) => void) => {
    if (!material.startsWith('profile_') && !material.startsWith('picket_')) return null;
    return <div className="grid">
      <label>Толщина металла, мм<select value={options.thickness || '0.4'} onChange={event => onChange({ thickness: event.target.value as MetalOptions['thickness'] })}>{['0.4', '0.45', '0.5'].map(value => <option key={value} value={value}>{value.replace('.', ',')}</option>)}</select></label>
      {material.startsWith('profile_') && <label>Профиль волны<select value={options.wave || 'С8'} onChange={event => onChange({ wave: event.target.value as MetalOptions['wave'] })}>{['С8', 'С20', 'С21'].map(value => <option key={value} value={value}>{value}</option>)}</select></label>}
    </div>;
  };
  const gapInput = (material: Material, value: number | '' | undefined, onChange: (gap: number | '') => void) => {
    const settings = gapSettingsFor(material);
    return settings && <label>Зазор, см<input type="number" min={settings.min} step={settings.step} inputMode="decimal" required value={value ?? settings.defaultValue} onChange={event => onChange(event.target.value === '' ? '' : Number(event.target.value))} onBlur={() => onChange(gapFor(material, value))} /></label>;
  };
  const priceEditor = (_heading: string, _manual: number, _automatic: number | null, _unit: string, input: ReactNode, _targeted = false, _applied?: number) => <div className="price-setting">
    {input}<p className="hint">Необязательно: пустое поле использует цену прайса или правило расчёта.</p>
  </div>;
  const price = (label: string, key: 'fencePrice' | 'swingPrice' | 'slidingPrice' | 'wicketPrice' | 'deliveryPrice', placeholder: string, automatic: number | null, unit: string, targeted = false, applied?: number) => priceEditor(key === 'deliveryPrice' ? 'Доставка' : key === 'fencePrice' ? 'Цена за метр' : key === 'wicketPrice' ? 'Цена калитки' : 'Цена за комплект', s[key], automatic, unit, <label>{label}<input id={'field-' + key} type="number" min="0" step="any" inputMode="decimal" placeholder={placeholder} value={numericValue(key)} onChange={event => updateNumber(key, event.target.value)} onBlur={() => normalizeInput(key)} /></label>, targeted, applied);
  const needsManualPrice = (width: string, value: number) => !['3', '3.5', '4', '5'].includes(width) && value <= 0;
  const validationMessage = (next: State) => {
    if (sectionsFor(next).some(section => !Number.isSafeInteger(Number(section.length)) || Number(section.length) <= 0)) return 'Укажите длину каждого участка в целых метрах от 1 м.';
    if (sectionsFor(next).some(section => sectionUnit(section, prices) <= 0)) return 'Для выбранного материала и высоты нет утверждённой цены. Укажите свою цену за метр.';
    if (next.targetTotal > 0) {
      const target = targetFor(next, fixedTotalFor(next, prices), prices);
      if (!target.ok) return target.message;
      const targetError = calculateQuote(next, prices).targetError;
      if (targetError) return targetError;
    }
    const unpricedSwingGate = next.mode === 'standard' ? swingGatesFor(next).find(gate => swingUnitFor(gate, prices) === null) : undefined;
    if (unpricedSwingGate) return `Для распашных ворот шириной ${unpricedSwingGate.width.replace('.', ',')} м укажите свою цену за комплект.`;
    if (next.mode === 'standard' && next.slidingEnabled && slidingUnitFor(next, prices) === null) return `Для откатных ворот шириной ${next.slidingWidth.replace('.', ',')} м укажите свою цену за комплект.`;
    return '';
  };
  const persistLibrary = (items: SavedCalculation[]) => {
    const recent = retainRecentEstimates(items);
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(recent)); setLibrary(recent); return true; }
    catch { setStorageMessage('Не удалось сохранить расчёт. Проверьте свободное место или настройки браузера.'); return false; }
  };
  const openCalculation = (entry: SavedCalculation, copy = false) => {
    if (isEstimateExpired(entry)) {
      if (persistLibrary(library.filter(item => item.id !== entry.id))) {
        if (activeId === entry.id) setActiveId(null);
        setStorageMessage('Срок хранения этой сметы истёк — она удалена автоматически.');
      }
      return;
    }
    setS(normalizeMeshHeights({ ...initial, ...structuredClone(entry.state) })); setSavedPrices({ ...entry.prices }); setNumericDrafts({}); setHeightChanges({});
    setActiveId(copy ? null : entry.id); setSaveName(copy ? entry.name + ' — копия' : entry.name);
    setError(''); setResult(false); setLibraryOpen(false);
    setStorageMessage(copy ? 'Копия открыта. Исходный расчёт сохранён.' : `Открыт «${entry.name}». Используются сохранённые цены.`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const deleteCalculation = (entry: SavedCalculation) => {
    if (!persistLibrary(library.filter(item => item.id !== entry.id))) return;
    setDeleted(entry); if (activeId === entry.id) setActiveId(null);
    setStorageMessage(`«${entry.name}» удалён. Можно восстановить.`);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = normalizedState();
    setS(next); setNumericDrafts({});
    const message = validationMessage(next);
    if (message) { setError(message); return; }
    const calculated = calculateQuote(next, prices);
    const recent = retainRecentEstimates(library);
    const previous = recent.find(item => item.id === activeId);
    const unchanged = previous && estimateMatches(previous, next, prices, calculated.total);
    const entry: SavedCalculation = unchanged ? previous : { id: crypto.randomUUID(), name: autoCalculationName(next), updatedAt: new Date().toISOString(), state: structuredClone(next), prices: {...prices}, total: calculated.total };
    const saved = unchanged ? (recent.length === library.length || persistLibrary(recent)) : persistLibrary([entry, ...recent]);
    if (saved) {
      setActiveId(entry.id); setSaveName(entry.name); setSavedPrices(entry.prices);
      setStorageMessage(unchanged ? 'Расчёт уже сохранён. Изменений нет.' : previous ? 'Новый вариант сохранён. Предыдущая смета осталась в «Моих расчётах».' : 'Расчёт сохранён автоматически.');
    }
    setError(saved ? '' : 'Смета сформирована, но сохранить её на устройстве не удалось. Проверьте свободное место и настройки браузера.');
    setLibraryOpen(false); setResult(true);
    requestAnimationFrame(() => window.scrollTo({top: 0, behavior: 'auto'}));
  };
  const widths = (value: string, key: 'swingWidth' | 'slidingWidth') => <label><span>Ширина, м</span><select id={'field-' + key} value={value} onChange={event => set(key, event.target.value)}>{['3', '3.5', '4', '4.5', '5', '5.5', '6'].map(width => <option key={width} value={width}>{width.replace('.', ',')}</option>)}</select></label>;

  const savedArea = <section id="saved-calculations" className="calculation-footer" aria-label="Сохранённые расчёты">
    <details className="calculation-library" open={libraryOpen} onToggle={event => setLibraryOpen(event.currentTarget.open)}>
      <summary>Мои расчёты <span>{library.length}</span></summary>
      <p className="hint">Сметы хранятся в этом браузере 72 часа с момента создания, затем удаляются автоматически. Если калькулятор закрыт — при следующем открытии. На другом устройстве список будет отдельным.</p>
      {library.length === 0 ? <p className="library-empty">Нажмите «Показать результат» — расчёт сохранится здесь автоматически.</p> : <ul className="saved-list">{library.map(entry => <li key={entry.id}>
        <button type="button" className="saved-open" onClick={() => openCalculation(entry)}><strong>{entry.name}</strong><span><time dateTime={entry.updatedAt}>{new Date(entry.updatedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</time> · {totalLengthFor(entry.state)} м</span><b>{money(entry.total)}</b></button>
        <div className="saved-actions"><button type="button" onClick={() => openCalculation(entry)}>Открыть</button><button type="button" onClick={() => openCalculation(entry, true)}>Создать копию</button><button type="button" className="delete-action" aria-label={`Удалить расчёт ${entry.name}`} onClick={() => deleteCalculation(entry)}>Удалить</button></div>
      </li>)}</ul>}
    </details>
    {storageMessage && <p className="storage-status" role="status">{storageMessage} {deleted && <button type="button" onClick={() => { if (isEstimateExpired(deleted)) { setDeleted(null); setStorageMessage('Срок хранения этой сметы истёк. Восстановить её уже нельзя.'); } else if (persistLibrary([deleted, ...library])) { setDeleted(null); setStorageMessage('Расчёт восстановлен.'); } }}>Восстановить</button>}</p>}
    {savedPrices && <aside className="saved-price-note"><strong>{saveName || 'Сохранённый расчёт'}</strong><p>Цены этой сметы зафиксированы. Если изменить параметры и нажать «Показать результат», сохранится новая смета; эта останется в списке.</p><button type="button" disabled={!currentPrices} onClick={() => { setSavedPrices(null); setStorageMessage('Применён текущий прайс. Проверьте итог и сохраните изменения.'); }}>{currentPrices ? 'Пересчитать по текущему прайсу' : 'Загружаем текущий прайс…'}</button></aside>}
    <aside className="saved-price-note" aria-label="Обновление прайса">
      <p>Прайс от {priceCache.asOf.split('-').reverse().join('.')} · проверка раз в неделю.</p>
      <button type="button" disabled={checkingPrices} onClick={() => checkPrices(true)}>{checkingPrices ? 'Проверяем цены в фоне…' : 'Проверить цены сейчас'}</button>
      {priceCache.available && <div><p>Доступен новый прайс от {priceCache.available.asOf.split('-').reverse().join('.')}. Текущий расчёт пока использует прежние цены.</p><button type="button" onClick={() => { persistPriceCache(acceptPriceUpdate(priceCacheRef.current)); setSavedPrices(null); setPriceCheckMessage('Новый прайс применён к текущему расчёту.'); setError(''); }}>Применить новый прайс</button></div>}
      {priceCheckMessage && <p role="status">{priceCheckMessage}</p>}
    </aside>
  </section>;
  if (result) return <main className="result">
    <button className="back" onClick={() => setResult(false)}>‹ Изменить расчёт</button>
    {error && <p className="error" role="alert">{error}</p>}
    <article className="quote quote-table">
      <header><div><small>Предварительный расчёт</small><strong>Смета на устройство забора</strong><span>от {new Date().toLocaleDateString('ru-RU')}</span><p className="quote-length-scope">{lengthCaptionFor(s)}</p></div></header>
      <div className="estimate-table" role="table" aria-label="Подробная смета">
        <div className="estimate-head" role="row">{['Работы и материалы', 'Ед. изм.', 'Кол-во', 'Цена, руб.', 'Сумма, руб.'].map(label => <span key={label} role="columnheader">{label}</span>)}</div>
        {quote.list.map((item, index) => <div className="estimate-row" role="row" key={index}><div role="cell"><b>{item.title}</b>{item.details.length > 0 && <ul className="estimate-details">{item.details.map(detail => <li key={detail}>{detail}</li>)}</ul>}</div><span role="cell">{item.unit}</span><span role="cell">{item.quantity}</span><span role="cell">{money(item.unitPrice)}</span><b role="cell">{money(item.amount)}</b></div>)}
        <div className="estimate-total" role="row"><b role="cell">Итого</b><span role="cell">Включая материалы и работы</span><b role="cell">{money(quote.total)}</b></div>
      </div>
      <footer><b>Предварительная смета</b><p>Действует 7 календарных дней. Окончательная стоимость уточняется после выезда на объект.</p></footer>
    </article>
    <button className="primary" onClick={shareQuoteImage}>Поделиться сметой</button>
    {shareMessage && <p className="share-message" role="status">{shareMessage}</p>}
    <p>Смета использует прайс «Цены для Авито».</p>{savedArea}
  </main>;
  return <main className="app"><header className="head"><span className="mark">⌁</span><div><small>Локальный расчёт</small><h1>Смета забора</h1></div></header>
    <section className="hero"><span>Предварительная смета</span><b>{!prices ? 'Загрузка…' : sectionsFor(s).some(section => !Number(section.length)) ? '—' : money(quote.total)}</b></section><p className="length-scope-note">{LENGTH_SCOPE_NOTE}</p><form onSubmit={submit}>
    <section className="card mode-card"><small>Режим расчёта</small><label>Выберите режим<select value={s.mode} onChange={event => set('mode', event.target.value as State['mode'])}><option value="standard">Полная смета</option><option value="fence">Только забор</option></select></label><p className="hint">{s.mode === 'fence' ? 'В этом режиме не учитываются ворота, калитка и допработы. Доставка рассчитывается по длине участка.' : 'Настройте состав и при необходимости замените цены прайса своими.'}</p></section>
    <section className="card fence-card"><small>01 · Участок забора</small><label>Материал<select value={s.material} onChange={event => changeMaterial('first', event.target.value as Material)}>{Object.entries(materials).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}</select></label><div className="grid"><label>Высота, м<select value={s.height} onChange={event => { set('height', event.target.value); setHeightChanges(previous => ({ ...previous, first: '' })); }}>{materials[s.material].heights.map(height => <option key={height} value={height}>{height.replace('.', ',')}</option>)}</select></label>{numericInput('Длина, м', 'length')}</div>{heightChanges.first && <p className="height-change-note" role="status">{heightChanges.first}</p>}{metalInputs(s.material, s, changes => setS(previous => ({ ...previous, ...changes })))}{gapInput(s.material, s.gapCm, gap => set('gapCm', gap))}{price('Своя цена забора за метр, руб.', 'fencePrice', 'Например, 2800', rate(prices, materialPriceKey(s.material, s.height)), 'м.п.', quote.targetApplied && quote.targetLineIndex === 0, quote.list[0]?.unitPrice)}</section>
    {s.extraSections.map((section, index) => <section className="card fence-card" key={section.id}>
      <small>01 · Участок забора {index + 2}</small>
      <label>Материал<select value={section.material} onChange={event => changeMaterial(section.id, event.target.value as Material)}>{Object.entries(materials).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}</select></label>
      <div className="grid">
        <label>Высота, м<select value={section.height} onChange={event => { updateSection(section.id, { height: event.target.value }); setHeightChanges(previous => ({ ...previous, [section.id]: '' })); }}>{materials[section.material].heights.map(height => <option key={height} value={height}>{height.replace('.', ',')}</option>)}</select></label>
        <label>Длина, м<input type="number" min="1" step="1" inputMode="numeric" required value={section.length} onChange={event => updateSection(section.id, { length: event.target.value === '' ? '' : Number(event.target.value) })} /></label>
      </div>
      {heightChanges[section.id] && <p className="height-change-note" role="status">{heightChanges[section.id]}</p>}
      {metalInputs(section.material, section, changes => updateSection(section.id, changes))}
      {gapInput(section.material, section.gapCm, gap => updateSection(section.id, { gapCm: gap }))}
      {priceEditor('Цена за метр', Number(section.fencePrice) || 0, rate(prices, materialPriceKey(section.material, section.height)), 'м.п.', <label>Своя цена забора за метр, руб.<input type="number" min="0" step="any" inputMode="decimal" placeholder="По прайсу" value={section.fencePrice || ''} onChange={event => updateSection(section.id, { fencePrice: event.target.value === '' ? '' : Number(event.target.value) })} /></label>, quote.targetApplied && quote.targetLineIndex === index + 1, quote.list[index + 1]?.unitPrice)}
      <button type="button" className="reset" onClick={() => setS(previous => ({ ...previous, extraSections: previous.extraSections.filter(item => item.id !== section.id), targetSection: previous.targetSection === section.id ? 'first' : previous.targetSection }))}>Удалить участок {index + 2}</button>
    </section>)}
    <button type="button" className="reset" onClick={() => setS(previous => ({ ...previous, extraSections: [...previous.extraSections, { id: crypto.randomUUID(), material: 'picket_single', height: '2', length: '', fencePrice: '' }] }))}>+ Добавить участок забора</button>
    <section className="card total-card"><small>Общий расчёт</small><p className="hint">{lengthCaptionFor(s)} Доставка рассчитывается один раз на все участки.</p>
      {numericInput('Желаемый итог всей сметы, руб.', 'targetTotal', 'Например, 100000')}
      {s.targetTotal > 0 && <>
        {s.extraSections.length > 0 && <label>Рассчитать цену за метр для участка<select value={s.targetSection} onChange={event => set('targetSection', event.target.value)}>{sectionsFor(s).map((section, index) => <option key={section.id} value={section.id}>Участок {index + 1} — {materials[section.material].label}</option>)}</select></label>}
        <p className="hint">Цена выбранного участка рассчитывается из остатка желаемого итога. Цены остальных участков сохраняются.</p>
      </>}
      {quote.targetError && <p className="error">{quote.targetError}</p>}
    </section>
    {s.mode === 'standard' && <><section className="card gates-card"><small>02 · Ворота и калитка</small>
      <label className="toggle-line"><input type="checkbox" checked={s.swingEnabled} onChange={event => set('swingEnabled', event.target.checked)} /><span>Добавить распашные ворота</span></label>
      {s.swingEnabled && <>
        <fieldset className="swing-gate-fields" aria-label="Распашные ворота 1"><div className="grid gate-grid">{widths(s.swingWidth, 'swingWidth')}{numericInput('Количество распашных ворот', 'swingCount')}</div>{price('Своя цена распашных ворот за комплект, руб.', 'swingPrice', 'По прайсу', swingUnitFor({ id: 'first', width: s.swingWidth, count: s.swingCount, price: 0 }, prices), 'комплект')}{needsManualPrice(s.swingWidth, s.swingPrice) && <p className="price-warning">Для ширины {s.swingWidth.replace('.', ',')} м назначьте свою цену за комплект: автоматической цены нет.</p>}</fieldset>
        {(s.extraSwingGates ?? []).map((gate, index) => <fieldset className="swing-gate-fields" key={gate.id} aria-label={'Распашные ворота ' + (index + 2)}>
          <div className="grid gate-grid">
            <label>Ширина, м<select value={gate.width} onChange={event => updateSwingGate(gate.id, { width: event.target.value })}>{['3', '3.5', '4', '4.5', '5', '5.5', '6'].map(width => <option key={width} value={width}>{width.replace('.', ',')}</option>)}</select></label>
            <label>Количество распашных ворот<input type="number" min="1" step="1" inputMode="numeric" value={gate.count} onChange={event => updateSwingGate(gate.id, { count: event.target.value === '' ? '' : Number(event.target.value) })} onBlur={() => updateSwingGate(gate.id, { count: gateCount(gate.count) })} /></label>
          </div>
          {priceEditor('Цена за комплект', Number(gate.price) || 0, swingUnitFor({ ...gate, price: 0 }, prices), 'комплект', <label>Своя цена распашных ворот за комплект, руб.<input type="number" min="0" step="any" inputMode="decimal" placeholder="По прайсу" value={gate.price || ''} onChange={event => updateSwingGate(gate.id, { price: event.target.value === '' ? '' : Number(event.target.value) })} /></label>)}
          {swingUnitFor(gate, prices) === null && <p className="price-warning">Для ширины {gate.width.replace('.', ',')} м назначьте свою цену за комплект: автоматической цены нет.</p>}
          <button type="button" className="swing-gate-remove" aria-label={'Удалить распашные ворота ' + (index + 2)} onClick={() => setS(previous => ({ ...previous, extraSwingGates: (previous.extraSwingGates ?? []).filter(item => item.id !== gate.id) }))}>Удалить эти ворота</button>
        </fieldset>)}
        <button type="button" className="reset" onClick={() => setS(previous => ({ ...previous, extraSwingGates: [...(previous.extraSwingGates ?? []), { id: crypto.randomUUID(), width: '4', count: 1, price: '' }] }))}>+ Ещё распашные ворота</button>
      </>}
      <label className="toggle-line"><input type="checkbox" checked={s.slidingEnabled} onChange={event => { set('slidingEnabled', event.target.checked); if (event.target.checked) set('slidingWidth', '4'); }} /><span>Добавить откатные ворота</span></label>
      {s.slidingEnabled && <><label className="toggle-line"><input type="checkbox" checked={s.slidingAutomation} onChange={event => set('slidingAutomation', event.target.checked)} /><span>Автоматика RTech 1000</span></label>{s.slidingAutomation && <p className="hint">Ворота с автоматикой: 4 м — 100 000 руб., 5 м — 110 000 руб. за штуку.</p>}<div className="grid gate-grid">{widths(s.slidingWidth, 'slidingWidth')}{numericInput('Количество откатных ворот', 'slidingCount')}</div>{price('Своя цена откатных ворот за комплект, руб.', 'slidingPrice', 'По прайсу', slidingUnitFor({ ...s, slidingPrice: 0 }, prices), 'комплект')}{slidingUnitFor(s, prices) === null && <p className="price-warning">Для ширины {s.slidingWidth.replace('.', ',')} м назначьте свою цену за комплект: автоматической цены нет.</p>}</>}
      <label>Калитка<select id="field-wicket" value={s.wicket} onChange={event => set('wicket', event.target.value as Wicket)}><option value="adjacent">Калитка рядом с воротами</option><option value="separate">Калитка отдельно стоящая</option><option value="none">Нет калитки</option></select></label>
      {s.wicket !== 'none' && <>{numericInput('Количество калиток', 'wicketCount')}{price('Своя цена калитки за единицу, руб.', 'wicketPrice', 'По прайсу', rate(prices, s.wicket === 'separate' ? 'wicket_separate' : 'wicket_adjacent'), 'шт.')}</>}
    </section><section className="card extras-card"><small>03 · Дополнительно</small><details className="extras-options" open={s.extension > 0 || s.paint > 0 || s.gravel > 0 || s.pTrim > 0 || undefined}><summary>Дополнительные работы{[s.extension, s.paint, s.gravel, s.pTrim].filter(value => value > 0).length > 0 && <span> · выбрано {[s.extension, s.paint, s.gravel, s.pTrim].filter(value => value > 0).length}</span>}</summary><div className="grid additional-grid">{numericInput('Удлинение столбов, м', 'extension')}{numericInput('Покраска каркаса, м', 'paint')}{numericInput('Забутовка щебнем на всю глубину, м', 'gravel')}{numericInput('Декоративная П-планка, м', 'pTrim')}</div></details>{price('Своя стоимость доставки, руб.', 'deliveryPrice', 'По метражу', deliveryUnitFor(s, prices), 'рейс')}</section></>}
    {s.mode === 'fence' && <section className="card delivery-card"><small>02 · Доставка</small>{price('Своя стоимость доставки, руб.', 'deliveryPrice', 'По метражу', deliveryUnitFor(s, prices), 'рейс')}</section>}
    {error && <p className="error" role="alert">{error}</p>}<button className="primary calc-submit">Показать результат →</button><button type="button" className="reset" onClick={() => { setS(initial); setNumericDrafts({}); setActiveId(null); setSavedPrices(null); setSaveName(''); setError(''); setStorageMessage(''); setDeleted(null); setHeightChanges({}); }}>Сбросить параметры</button><p className="hint reset-explanation">Вернуть начальные значения полей. Сохранённые сметы останутся.</p>
  </form>{savedArea}<p className="note">Цены загружаются из таблицы «Цены для Авито». Данные расчёта остаются на устройстве.</p><details><summary>Как установить на iPhone</summary><p>Откройте сайт в Safari → «Поделиться» → «На экран Домой».</p></details></main>;
}
