/**
 * Smol3dLab — расчётный движок калькулятора печати.
 *
 * Логика:
 *   материал      = вес (г) / 1000 × цена (₽/кг)
 *   время печати  = вес / производительность (г/ч) × коэффициент качества
 *   электричество = мощность (Вт) / 1000 × тариф × часы
 *   амортизация   = цена принтера / ресурс (ч) × часы
 *   обслуживание  = ₽/ч × часы
 *   постобработка = минуты × ₽/минута   (один раз на заказ, не на деталь)
 *   брак          = внутренний коэффициент (по умолчанию 0, обсуждается с заказчиком)
 *   накладные     = % от прямых затрат (внутренний, по умолчанию 10%)
 *   цена          = себестоимость × (1 + маржа%)
 *   но не ниже    = прайса ₽/г и минимума 3000 ₽ (минимум снимается, если нужна разработка модели)
 *
 * Клиент видит: цену, срок и состав из четырёх строк.
 * Вы видите: всю калькуляцию, часы, маржу и сравнение с текущим прайсом.
 *
 * UMD: <script>, CommonJS, import. Настройки — CONFIG ниже или SmolCalc.configure({...}).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.SmolCalc = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const CONFIG = {
    currency: "₽",
    electricityTariff: 8,
    qualityLabels: { draft: "Черновое (0.3 мм)", normal: "Обычное (0.2 мм)", fine: "Точное (0.12 мм)" },
    modeling: { price: 3000, isFrom: true, label: "Разработка модели" },

    technologies: {
      FDM: {
        label: "FDM — филамент",
        printerName: "Qidi Q1 Pro",
        short: "FDM",
        printerPrice: 50000,
        lifespanH: 5000,
        powerW: 150,              // среднее потребление; паспортный максимум выше
        maintenancePerHour: 3,
        // материалы: цена и производительность правятся здесь
        materials: {
          PLA: { label: "PLA", pricePerKg: 1500, gramsPerHour: 15 },
          PETG: { label: "PETG", pricePerKg: 1800, gramsPerHour: 12 },
          ABS: { label: "ABS", pricePerKg: 1700, gramsPerHour: 10 },
          Nylon: { label: "Nylon", pricePerKg: 3500, gramsPerHour: 8 },
          TPU: { label: "TPU", pricePerKg: 3200, gramsPerHour: 6 },
        },
        qualityFactor: { draft: 1.6, normal: 1, fine: 0.65 },
        // ручные операции: минуты и расходники
        postBase: { minutes: 8, consumables: 20 },   // съём со стола, поддержки
        postOptions: {
          "Без обработки": { minutes: 0, consumables: 0 },
          "Шлифовка": { minutes: 12, consumables: 40 },
          "Грунтовка и покраска": { minutes: 30, consumables: 320 },
          "Полировка": { minutes: 20, consumables: 60 },
          "Склейка / сборка": { minutes: 15, consumables: 50 },
        },
        minuteRate: 8,            // ₽ за минуту ручной работы
        defectPct: 0,             // внутренний, обсуждается с заказчиком
        overheadPct: 10,          // внутренний
        packaging: 30,
        marginPct: 80,            // маржа к себестоимости (на сайте фиксирована)
        minOrderPrice: 3000,
        roundStep: 10,
        priceAnchorPerGram: 6,    // ваш текущий прайс — нижняя граница
      },

      SLA: {
        label: "SLA — фотополимер",
        printerName: "Elegoo Mars 4 Ultra",
        short: "SLA",
        printerPrice: 50000,
        lifespanH: 2000,
        powerW: 100,
        maintenancePerHour: 5,
        materials: {
          "Standard Resin": { label: "Standard Resin", pricePerKg: 5000, gramsPerHour: 20 },
          "Tough Resin": { label: "Tough Resin", pricePerKg: 6500, gramsPerHour: 18 },
        },
        qualityFactor: { draft: 1.4, normal: 1, fine: 0.7 },
        postBase: { minutes: 40, consumables: 100 },  // мойка, сушка, засветка, снятие поддержек
        postOptions: {
          "Без обработки": { minutes: 0, consumables: 0 },
          "Шлифовка": { minutes: 20, consumables: 60 },
          "Грунтовка и покраска": { minutes: 40, consumables: 400 },
          "Полировка": { minutes: 30, consumables: 120 },
          "Склейка / сборка": { minutes: 25, consumables: 80 },
        },
        minuteRate: 8,
        defectPct: 0,
        overheadPct: 10,
        packaging: 40,
        marginPct: 80,
        minOrderPrice: 3000,
        roundStep: 10,
        priceAnchorPerGram: 12,
      },
    },
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  /** Глубокое слияние: объекты — рекурсивно, массивы и примитивы — заменой. */
  function merge(base, patch) {
    if (!patch || typeof patch !== "object") return base;
    const out = Array.isArray(base) ? base.slice() : { ...base };
    Object.keys(patch).forEach((key) => {
      const value = patch[key];
      out[key] = value && typeof value === "object" && !Array.isArray(value)
        ? merge(base && base[key] ? base[key] : {}, value)
        : value;
    });
    return out;
  }

  function configure(overrides) {
    return merge(clone(CONFIG), overrides);
  }

  function num(value, fallback) {
    if (value === null || value === undefined) return fallback;
    if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
    const text = String(value).trim();
    if (!text) return fallback;
    const n = Number(text.replace(",", "."));
    return Number.isFinite(n) ? n : fallback;
  }

  function roundUp(value, step) {
    if (!step || step <= 0) return value;
    return Math.ceil(value / step - 1e-9) * step;
  }

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function leadTime(techKey, hours) {
    const postHours = techKey === "SLA" ? 0.75 : 0.35;
    const total = hours + postHours;
    if (total <= 24) return "от 1 рабочего дня";
    if (total <= 72) return "2–4 рабочих дня";
    return "от 5 рабочих дней";
  }

  /**
   * @param {object} input
   *   technology, material, materialPricePerKg?, quality?, weight (г на деталь),
   *   quantity?, postProcessing?, postMinutes?, modeling?, hours? (часы из слайсера)
   * @param {object} [config]
   */
  function compute(input, config) {
    const cfg = config || (typeof globalThis !== "undefined" && globalThis.SmolCalcConfig) || CONFIG;
    const opts = input || {};
    const errors = {};

    const techKey = cfg.technologies[opts.technology] ? opts.technology : "FDM";
    const tech = cfg.technologies[techKey];

    const materialKey = tech.materials[opts.material]
      ? opts.material
      : Object.keys(tech.materials)[0];
    const material = tech.materials[materialKey];

    const weight = num(opts.weight, 0);
    const quantity = Math.max(1, Math.round(num(opts.quantity, 1)));
    const quality = tech.qualityFactor[opts.quality] !== undefined ? opts.quality : "normal";
    const postKey = tech.postOptions[opts.postProcessing] ? opts.postProcessing : "Без обработки";
    const pricePerKg = num(opts.materialPricePerKg, material.pricePerKg);

    if (!(weight > 0)) errors.weight = "Укажите вес детали в граммах.";
    if (weight > 5000) errors.weight = "Больше 5 кг одной деталью — это ручной расчёт, калькулятор не подходит.";
    if (!(pricePerKg > 0)) errors.materialPricePerKg = "Укажите цену материала за килограмм.";

    if (Object.keys(errors).length) return { ok: false, errors, client: null, internal: null };

    const totalWeight = weight * quantity;

    // ---------- время ----------
    const gramsPerHour = material.gramsPerHour * tech.qualityFactor[quality];
    const hoursEstimated = totalWeight / gramsPerHour;
    const hours = num(opts.hours, hoursEstimated) > 0 ? num(opts.hours, hoursEstimated) : hoursEstimated;
    const hoursFromSlicer = opts.hours !== undefined && opts.hours !== null && String(opts.hours).trim() !== "";

    // ---------- прямые затраты ----------
    const materialCost = (totalWeight / 1000) * pricePerKg;
    const electricity = (tech.powerW / 1000) * cfg.electricityTariff * hours;
    const amortization = (tech.printerPrice / tech.lifespanH) * hours;
    const maintenance = tech.maintenancePerHour * hours;

    const post = tech.postOptions[postKey];
    const postMinutes = num(opts.postMinutes, tech.postBase.minutes + post.minutes);
    const postLabor = postMinutes * tech.minuteRate;
    const postConsumables = tech.postBase.consumables + post.consumables;

    const direct = materialCost + electricity + amortization + maintenance + postLabor + postConsumables;

    // ---------- внутренние надбавки ----------
    const defectFactor = 1 / (1 - Math.min(90, num(tech.defectPct, 0)) / 100);
    const defect = direct * (defectFactor - 1);
    const withDefect = direct * defectFactor;
    const overhead = withDefect * (num(tech.overheadPct, 0) / 100);
    const cost = withDefect + overhead + tech.packaging;

    // ---------- цена ----------
    // Клиент видит цену за штуку; минимум заказа 3000 ₽ применяется при оформлении.
    const modeling = !!opts.modeling;
    const modelingPrice = modeling ? num(cfg.modeling.price, 0) : 0;

    const rawPrice = cost * (1 + num(tech.marginPct, 0) / 100);
    const anchorPrice = totalWeight * tech.priceAnchorPerGram;
    const marketPrice = Math.max(rawPrice, anchorPrice);          // без минимума
    const unitPrice = roundUp(marketPrice / quantity, tech.roundStep);
    const floor = modeling ? 0 : tech.minOrderPrice;              // с разработкой минимум не действует
    const printPrice = roundUp(Math.max(marketPrice, floor), tech.roundStep);
    const total = printPrice + modelingPrice;
    const minOrderApplied = !modeling && marketPrice < floor;

    const profit = printPrice - cost;
    const marginFromPrice = total > 0 ? ((profit + modelingPrice) / total) * 100 : 0;
    const perUnit = (value) => value / quantity;

    // ---------- что видит заказчик ----------
    const client = {
      technology: techKey,
      technologyLabel: tech.label,
      material: materialKey,
      postProcessing: postKey,
      quantity,
      weightTotal: round2(totalWeight),
      printHours: round2(hours),
      leadTimeText: leadTime(techKey, hours),
      modeling,
      modelingPrice: round2(modelingPrice),
      modelingFrom: modeling && cfg.modeling.isFrom ? true : false,
      unitPrice: Math.round(unitPrice),          // цена за штуку, без минимума заказа
      unitWithModeling: Math.round(unitPrice + (modeling ? modelingPrice / quantity : 0)),
      total: Math.round(total),                  // к оформлению, с минимумом
      minOrderPrice: tech.minOrderPrice,
      minOrderApplied,
      rows: [
        { label: "Материал", value: Math.round(perUnit(materialCost)) },
        { label: "Печать", value: Math.round(perUnit(electricity + amortization + maintenance + defect + overhead)) },
        { label: "Постобработка", value: Math.round(perUnit(postLabor + postConsumables)) },
        { label: "Упаковка", value: Math.round(perUnit(tech.packaging)) },
      ],
      note: "Цена предварительная: точная — после проверки модели.",
    };

    // ---------- что видите вы ----------
    const internal = {
      technology: techKey,
      printerName: tech.printerName,
      material: materialKey,
      quality,
      postProcessing: postKey,
      pricePerKg: round2(pricePerKg),
      gramsPerHour: round2(gramsPerHour),
      hours: round2(hours),
      hoursEstimated: round2(hoursEstimated),
      hoursFromSlicer,
      postMinutes: round2(postMinutes),
      minuteRate: tech.minuteRate,
      rows: [
        { key: "material", label: "Материал", value: round2(materialCost), hint: `${round2(totalWeight)} г × ${round2(pricePerKg)} ₽/кг` },
        { key: "electricity", label: "Электричество", value: round2(electricity), hint: `${tech.powerW} Вт × ${round2(hours)} ч × ${cfg.electricityTariff} ₽` },
        { key: "amortization", label: "Амортизация принтера", value: round2(amortization), hint: `${tech.printerPrice} ₽ ÷ ${tech.lifespanH} ч × ${round2(hours)} ч` },
        { key: "maintenance", label: "Обслуживание", value: round2(maintenance), hint: `${tech.maintenancePerHour} ₽/ч × ${round2(hours)} ч` },
        { key: "postLabor", label: "Постобработка: работа", value: round2(postLabor), hint: `${round2(postMinutes)} мин × ${tech.minuteRate} ₽/мин` },
        { key: "postConsumables", label: "Постобработка: расходники", value: round2(postConsumables), hint: postKey },
        { key: "defect", label: `Брак ${tech.defectPct}%`, value: round2(defect), hint: "обсуждается с заказчиком" },
        { key: "overhead", label: `Накладные ${tech.overheadPct}%`, value: round2(overhead), hint: "аренда, инструмент, мелочь" },
        { key: "packaging", label: "Упаковка", value: round2(tech.packaging), hint: "коробка, наполнитель" },
      ],
      cost: round2(cost),
      rawPrice: round2(rawPrice),
      marketPrice: round2(marketPrice),
      printPrice: round2(printPrice),
      floorPrice: floor,
      floorApplied: !modeling && printPrice <= floor + 0.001 && marketPrice < floor,
      modelingPrice: round2(modelingPrice),
      total: round2(total),
      unitPrice: round2(unitPrice),
      pricePerGram: round2(printPrice / totalWeight),
      anchorPrice: round2(anchorPrice),
      anchorPerGram: tech.priceAnchorPerGram,
      priceVsAnchorPct: anchorPrice > 0 ? round2(((printPrice - anchorPrice) / anchorPrice) * 100) : 0,
      profit: round2(profit),
      profitWithModeling: round2(profit + modelingPrice),
      marginPct: round2(marginFromPrice),
      markupPct: tech.marginPct,
      minOrderApplied,
      batch: {
        quantity,
        weightTotal: round2(totalWeight),
        hours: round2(hours),
        cost: round2(cost),
        total: round2(total),
      },
    };

    return { ok: true, errors: {}, client, internal };
  }

  return { CONFIG, compute, configure, merge, clone, roundUp, round2, leadTime };
});
