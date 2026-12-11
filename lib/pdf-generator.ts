import { PDFDocument, PageSizes, rgb, type PDFDocument as PDFDoc, type PDFFont, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import robotoData from "@expo-google-fonts/roboto/400Regular/Roboto_400Regular.ttf?inline";
import robotoBoldData from "@expo-google-fonts/roboto/700Bold/Roboto_700Bold.ttf?inline";
// Newsreader и PT Serif сознательно НЕ используются: у первого нет кириллицы,
// второй pdf-lib сабсетит с потерей глифов. Lora покрывает кириллицу и
// корректно встраивается (проверено рендером).
import loraData from "@expo-google-fonts/lora/400Regular/Lora_400Regular.ttf?inline";

import type { ReportJSON, ScoreProfile } from "@/lib/assessment-engine";
import { legacyTraitKk } from "@/lib/adult-kk";
import { OB_STRINGS } from "@/lib/site-strings";
import { TEEN_CAREER_CATALOG_V1, teenCareerEntry } from "@/lib/t-skills/teen/careers";
import { teenTraitName } from "@/lib/t-skills/teen/runtime";
import type { TeenTraitId } from "@/lib/t-skills/teen/taxonomy";
import { getTeenTraitInterpretation } from "@/lib/t-skills/teen/trait-interpretations";
import { domainOfTraitId, taxonomyForAssessmentVersion, type DomainCode, type TraitTaxonomy } from "@/lib/trait-domains";
import { isTSkillsTeenVersion, T_SKILLS_ADAPTIVE_MAX_QUESTIONS, T_SKILLS_STATIC_ITEM_COUNT, T_SKILLS_TEEN_V1_VERSION_IDS } from "@/lib/t-skills/versions";

export type PdfLocale = "ru" | "kk";

/**
 * 24-страничный (с карьерными направлениями — 25) отчёт в духе референса Gallup CliftonStrengths:
 * обложка, инструкция, ранжированные списки «Укрепляйте/Изучайте»,
 * детальные разборы топ-качеств с цветовыми метками доменов,
 * полный профиль, команда, план, методология, границы.
 * Своя палитра и тексты; трейд-дресс Gallup не копируется.
 */

const ink = rgb(0.102, 0.094, 0.082);
const muted = rgb(0.431, 0.396, 0.345);
const accent = rgb(0.545, 0.42, 0.239);
const paper = rgb(0.965, 0.945, 0.91);
const card = rgb(0.984, 0.969, 0.933);
const rule = rgb(0.788, 0.745, 0.651);

const DOMAIN_COLORS = [
  rgb(0.561, 0.659, 0.533),
  rgb(0.486, 0.576, 0.659),
  rgb(0.78, 0.604, 0.357),
  rgb(0.761, 0.514, 0.435),
  rgb(0.718, 0.553, 0.592),
  rgb(0.608, 0.576, 0.71),
];

const DOMAIN_ORDER = ["D1", "D2", "D3", "D4", "D5", "D6"] as const;

/** Та же палитра, что в интерфейсе; цвет — по домену ID качества, не по позиции. */
const FALLBACK_COLOR = rgb(0.541, 0.561, 0.596);

/** Base page count; a report with career directions adds one page. */
const BASE_PAGES = 24;

type Fonts = { serif: PDFFont; sans: PDFFont; sansBold: PDFFont; totalPages: number };

type PdfSection = { label: string; body: string };
type PdfPageSpec = { kicker: string; title: string; lead?: string; sections?: PdfSection[] };

function decodeDataUrl(value: string) {
  const base64 = value.includes(",") ? value.slice(value.indexOf(",") + 1) : value;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function fontBytes(data: string) {
  if (data.startsWith("data:")) return decodeDataUrl(data);
  const response = await fetch(data);
  if (!response.ok) throw new Error("PDF_FONT_UNAVAILABLE");
  return new Uint8Array(await response.arrayBuffer());
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number) {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = word;
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

function drawWrapped(
  page: PDFPage,
  text: string,
  font: PDFFont,
  x: number,
  y: number,
  width: number,
  size: number,
  color = ink,
  lineHeight = size * 1.45,
) {
  let cursor = y;
  for (const line of wrapText(text, font, size, width)) {
    page.drawText(line, { x, y: cursor, size, font, color });
    cursor -= lineHeight;
  }
  return cursor;
}

function addHeader(pdf: PDFDoc, fonts: Fonts, kicker: string, title: string, lead: string | undefined, pageNumber: number, locale: PdfLocale = "ru") {
  const page = pdf.addPage(PageSizes.A4);
  const { width, height } = page.getSize();
  page.drawRectangle({ x: 0, y: 0, width, height, color: paper });
  page.drawText("T-SKILLS", { x: 46, y: height - 52, size: 10, font: fonts.sansBold, color: ink });
  page.drawText(kicker.toUpperCase(), { x: 46, y: height - 88, size: 9, font: fonts.sansBold, color: accent });
  let cursor = drawWrapped(page, title, fonts.serif, 46, height - 128, width - 92, 29, ink, 36) - 12;
  if (lead) cursor = drawWrapped(page, lead, fonts.sans, 46, cursor, width - 92, 12.5, muted, 19) - 14;
  page.drawLine({ start: { x: 46, y: 48 }, end: { x: width - 46, y: 48 }, thickness: 0.7, color: rule });
  page.drawText(PDF_STRINGS[locale].footer, { x: 46, y: 29, size: 8, font: fonts.sans, color: muted });
  page.drawText(`${String(pageNumber).padStart(2, "0")} / ${fonts.totalPages}`, { x: width - 92, y: 29, size: 8, font: fonts.sans, color: muted });
  return { page, cursor };
}

function drawSections(page: PDFPage, fonts: Fonts, sections: PdfSection[] | undefined, startY: number) {
  const { width } = page.getSize();
  let cursor = startY;
  for (const section of sections ?? []) {
    page.drawText(section.label.toUpperCase(), { x: 46, y: cursor, size: 9, font: fonts.sansBold, color: accent });
    cursor -= 19;
    cursor = drawWrapped(page, section.body, fonts.sans, 46, cursor, width - 92, 11.5, ink, 17.5) - 24;
  }
  return cursor;
}

function drawQuote(page: PDFPage, fonts: Fonts, text: string, x: number, y: number, width: number, tint = card) {
  const lines = wrapText(text, fonts.sans, 11.5, width - 28);
  const height = lines.length * 17.5 + 24;
  const top = y + 6;
  page.drawRectangle({ x, y: top - height, width, height, color: tint });
  page.drawRectangle({ x, y: top - height, width: 3.5, height, color: accent });
  let cursor = top - 22;
  for (const line of lines) {
    page.drawText(line, { x: x + 16, y: cursor, size: 11.5, font: fonts.sans, color: ink });
    cursor -= 17.5;
  }
  return top - height - 12;
}

function domainColor(traitCode: string, taxonomy: TraitTaxonomy) {
  const domain = domainOfTraitId(traitCode, taxonomy);
  if (!domain) return FALLBACK_COLOR;
  return DOMAIN_COLORS[DOMAIN_ORDER.indexOf(domain)] ?? FALLBACK_COLOR;
}

type PdfContourConfig = {
  id: string;
  domainCodes: readonly DomainCode[];
  color: ReturnType<typeof rgb>;
  name: Record<PdfLocale, string>;
  desc: Record<PdfLocale, string>;
};

const PDF_CONTOURS: readonly PdfContourConfig[] = [
  {
    id: "cognitive",
    domainCodes: ["D1"],
    color: DOMAIN_COLORS[0],
    name: { ru: "Когнитивный", kk: "Танымдық" },
    desc: { ru: "Анализ и осмысление", kk: "Ойлау және талдау" },
  },
  {
    id: "creative",
    domainCodes: ["D2"],
    color: DOMAIN_COLORS[1],
    name: { ru: "Творческий", kk: "Шығармашылық" },
    desc: { ru: "Создание и адаптация", kk: "Жаңа шешім табу" },
  },
  {
    id: "execution",
    domainCodes: ["D3", "D6"],
    color: DOMAIN_COLORS[2],
    name: { ru: "Волевой", kk: "Жігерлік" },
    desc: { ru: "Действие и устойчивость", kk: "Істі орындау және табандылық" },
  },
  {
    id: "communication",
    domainCodes: ["D4", "D5"],
    color: DOMAIN_COLORS[4],
    name: { ru: "Коммуникативный", kk: "Қарым-қатынас" },
    desc: { ru: "Взаимодействие и влияние", kk: "Ынтымақтастық пен ықпал" },
  },
];

const PDF_STRINGS: Record<PdfLocale, {
  footer: string;
  contoursTitle: string;
  inTop10: (count: number) => string;
  coverKicker: string;
  coverTitle: string;
  strengthenPrefix: string;
  strengthenTop10: string;
  top5Prefix: string;
  executiveSummary: (topNames: string) => string;
  legacyTeenWarning: string;
  scoreNoteUnavailable: string;
  scoreNoteTeen: (profileIndex: number, warning: string) => string;
  scoreNoteAdult: (standardScore: number, profileIndex: number, low: string | number, high: string | number) => string;
  practiceKicker: string;
  practiceTitle: (traitName: string) => string;
  overuseLabel: string;
  actionsLabel: string;
  selfQuestionLabel: string;
  selfQuestionBody: (traitName: string) => string;
  careerKicker: string;
  careerTitle: string;
  careerLead: string;
  importantForYou: string;
  profileKicker: (start: number, end: number, total: number) => string;
  profileTitle: string;
  profileLead: string;
  howToRead: PdfPageSpec;
  strengthenKicker: string;
  strengthenTitle: string;
  strengthenLead: string;
  studyKicker: string;
  studyTitle: string;
  studyLead: string;
  studyEmptyLead: string;
  combinationsKicker: string;
  combinationsTitle: string;
  combinationsLead: string;
  combinationsItemTitle: string;
  combinationsItemText: (topNames: string) => string;
  teamKicker: string;
  teamTitle: string;
  teamGivesLabel: string;
  teamGivesBody: string;
  teamNeedsLabel: string;
  teamNeedsBody: string;
  teamCollabLabel: string;
  teamCollabBody: string;
  teamCommLabel: string;
  teamCommBody: string;
  decisionsKicker: string;
  decisionsTitle: string;
  decisionsLead: string;
  decisionsThinkingLabel: string;
  decisionsThinkingBody: string;
  decisionsExecutionLabel: string;
  decisionsExecutionBody: string;
  decisionsInfluenceLabel: string;
  decisionsInfluenceBody: string;
  decisionsCheckLabel: string;
  decisionsCheckBody: string;
  conditionsKicker: string;
  conditionsTitle: string;
  conditionsEnvLabel: string;
  conditionsEnvList: string[];
  conditionsSelfLabel: string;
  conditionsSelfBody: string;
  conditionsStressLabel: string;
  conditionsStressBody: string;
  conditionsPrincipleLabel: string;
  conditionsPrincipleBody: string;
  planKicker: string;
  planTitle: string;
  planLead: string;
  planStepLabel: (index: number) => string;
  planSteps: string[];
  methodologyKicker: string;
  methodologyTitle: string;
  methodologyConstructLabel: string;
  methodologyConstructBody: (traitCount: number, coreCount: number, adaptiveCount: number, isTeen: boolean) => string;
  methodologyScoringLabel: string;
  methodologyScoringBody: (warning: string) => string;
  methodologyNormsLabel: string;
  methodologyNormsBody: (normStatus: string) => string;
  methodologyQualityLabel: string;
  methodologyQualityBody: (rqiPercent: number) => string;
  boundariesKicker: string;
  boundariesTitle: string;
  boundariesLead: string;
  boundariesDoNotUseLabel: string;
  boundariesDoNotUseBody: string;
  boundariesCanUseLabel: string;
  boundariesCanUseBody: string;
  boundariesNextStepLabel: string;
  boundariesNextStepBody: string;
}> = {
  ru: {
    footer: "Развивающий профиль · не диагностика · не прогноз",
    contoursTitle: "БАЛАНС 4 КОНТУРОВ",
    inTop10: (count) => `${count} в топ-10`,
    coverKicker: "ПЕРСОНАЛЬНЫЙ РАЗВИВАЮЩИЙ ОТЧЁТ",
    coverTitle: "Ваши сильные стороны.",
    strengthenPrefix: "Укрепляйте",
    strengthenTop10: "УКРЕПЛЯЙТЕ · ТОП-10",
    top5Prefix: "Top 5",
    executiveSummary: (topNames) =>
      `Ваш текущий профиль строится вокруг сочетания качеств: ${topNames}. Это развивающий срез, который лучше проверять небольшими карьерными и учебными экспериментами.`,
    legacyTeenWarning: " Сохранённый профиль teen-v1 рассчитан с ошибкой направления парных ответов. Не используйте его для выбора направления или карьеры.",
    scoreNoteUnavailable: "Числовой контекст недоступен.",
    scoreNoteTeen: (profileIndex, warning) =>
      `Относительный пилотный индекс профиля ${profileIndex}; популяционные нормы и статистический интервал неопределённости не калиброваны.${warning}`,
    scoreNoteAdult: (standardScore, profileIndex, low, high) =>
      `Standard score ${standardScore}; пилотный индекс профиля ${profileIndex}; диапазон неопределённости ${low}—${high}.`,
    practiceKicker: "Практика",
    practiceTitle: (traitName) => `Использовать ${traitName} бережно.`,
    overuseLabel: "Риск overuse",
    actionsLabel: "Наблюдаемые шаги",
    selfQuestionLabel: "Вопрос к себе",
    selfQuestionBody: (traitName) => `В каких ситуациях качество «${traitName}» уже помогало, а где его становилось слишком много?`,
    careerKicker: "Карьерные направления",
    careerTitle: "С чего начать исследование.",
    careerLead: "Это не предписание, а стартовая точка: направления, которые согласуются с вашими ответами.",
    importantForYou: "Для вас важно",
    profileKicker: (start, end, total) => `Полный профиль · ${start}–${end} из ${total}`,
    profileTitle: "Все шкалы в одном поле",
    profileLead: "Числа показывают текущий срез.",
    howToRead: {
      kicker: "Как читать",
      title: "Сначала смысл, потом число.",
      lead: "T-Skills описывает предпочтительные режимы действия. Это не ярлык и не рейтинг ценности человека. Начните с первых десяти качеств, затем изучите остальные.",
      sections: [
        { label: "Укрепляйте", body: "Качества в верхней части профиля проявляются чаще всего. Опирайтесь на них в первую очередь и учитесь описывать их другим людям." },
        { label: "Изучайте", body: "Остальные шкалы — контекст и материал для наблюдений. Они могут включаться в отдельных ситуациях." },
        { label: "Слабые места", body: "" },
        { label: "Граница применения", body: "Результат подходит для самоанализа, разговора о взаимодействии и планирования развития. Он не предназначен для медицинских, кадровых, кредитных или иных высокозначимых решений." },
      ],
    },
    strengthenKicker: "Укрепляйте",
    strengthenTitle: "Десять опор.",
    strengthenLead: "Наиболее выраженные способы действия в текущем профиле.",
    studyKicker: "Изучайте",
    studyTitle: "Остальной профиль.",
    studyLead: "Контекст и материал для наблюдений, а не второй сорт.",
    studyEmptyLead: "Все качества уже отражены выше.",
    combinationsKicker: "Сочетания",
    combinationsTitle: "Силы работают не по одной.",
    combinationsLead: "Сочетания помогают перейти от списка к наблюдаемым ситуациям.",
    combinationsItemTitle: "Сочетание ведущих качеств",
    combinationsItemText: (topNames) => `В работе могут одновременно проявляться ${topNames}. Смотрите, какие условия помогают этому сочетанию приносить пользу.`,
    teamKicker: "Команда",
    teamTitle: "Что вы даёте и что полезно получать.",
    teamGivesLabel: "Ваш вклад",
    teamGivesBody: "",
    teamNeedsLabel: "Полезная поддержка",
    teamNeedsBody: "",
    teamCollabLabel: "Совместная работа",
    teamCollabBody: "",
    teamCommLabel: "Коммуникация",
    teamCommBody: "",
    decisionsKicker: "Решения",
    decisionsTitle: "Ваш способ двигаться к выбору.",
    decisionsLead: "",
    decisionsThinkingLabel: "Мышление",
    decisionsThinkingBody: "",
    decisionsExecutionLabel: "Выполнение",
    decisionsExecutionBody: "",
    decisionsInfluenceLabel: "Влияние",
    decisionsInfluenceBody: "",
    decisionsCheckLabel: "Проверка",
    decisionsCheckBody: "Перед решением отделите наблюдаемые факты от предположений и заранее назовите сигнал, который заставит пересмотреть выбор.",
    conditionsKicker: "Условия",
    conditionsTitle: "Где рисунок может раскрываться.",
    conditionsEnvLabel: "Рабочие среды",
    conditionsEnvList: [],
    conditionsSelfLabel: "Самоуправление",
    conditionsSelfBody: "",
    conditionsStressLabel: "Стресс и слепые зоны",
    conditionsStressBody: "",
    conditionsPrincipleLabel: "Принцип",
    conditionsPrincipleBody: "Среда не обязана совпадать с профилем целиком. Важнее, чтобы были понятны условия, в которых сильные режимы доступны, и способы компенсации остальных.",
    planKicker: "30 дней",
    planTitle: "План одного наблюдаемого месяца.",
    planLead: "Выберите шаги, которые можно увидеть в календаре или в разговоре, а не только почувствовать.",
    planStepLabel: (index) => `Шаг ${index + 1}`,
    planSteps: [],
    methodologyKicker: "Методология",
    methodologyTitle: "Что находится под результатом.",
    methodologyConstructLabel: "Конструкт",
    methodologyConstructBody: (traitCount, coreCount, adaptiveCount, isTeen) =>
      `${traitCount} оригинальных шкал. Эта версия использует ${coreCount} фиксированных парных сравнений и ${adaptiveCount} ${isTeen ? "ситуативных" : "карьерных"} уточнений.`,
    methodologyScoringLabel: "Scoring",
    methodologyScoringBody: (warning) =>
      `Числа рассчитываются детерминированным engine. Интерпретационный слой не может изменить score JSON, rank, пилотный индекс профиля или диапазоны неопределённости.${warning}`,
    methodologyNormsLabel: "Статус норм",
    methodologyNormsBody: (normStatus) =>
      `normStatus: ${normStatus}; нормативная выборка и валидированные популяционные нормы не заявляются.`,
    methodologyQualityLabel: "Качество",
    methodologyQualityBody: (rqiPercent) =>
      `RQI ${rqiPercent}%. Флаги качества показываются как повод для осторожного чтения, а не как автоматическое обнуление результата.`,
    boundariesKicker: "Границы",
    boundariesTitle: "Этот отчёт не решает за вас.",
    boundariesLead: "T-Skills — развивающий инструмент персональной оценки и самопознания, а не клинический диагноз или экспертное заключение для найма.",
    boundariesDoNotUseLabel: "Нельзя использовать",
    boundariesDoNotUseBody: "Для диагностики, оценки здоровья или интеллекта, автоматического найма/увольнения, кредита, страхования, допуска к образованию или другого решения, где цена ошибки высока.",
    boundariesCanUseLabel: "Можно использовать",
    boundariesCanUseBody: "Для рефлексии, подготовки к разговору, распределения ролей и небольших экспериментов развития.",
    boundariesNextStepLabel: "Следующий шаг",
    boundariesNextStepBody: "Сверьте выводы с собственными наблюдениями и обратной связью людей, которым вы доверяете. Если они расходятся, это повод исследовать контекст, а не выбрать «правильную» версию себя.",
  },
  kk: {
    footer: "Дамытушы бейін · диагностика емес · болжам емес",
    contoursTitle: "4 НЕГІЗГІ КОНТУР ТЕҢГЕРІМІ",
    inTop10: (count) => `${count} топ-10-да`,
    coverKicker: "ЖЕКЕ ДАМЫТУШЫ ЕСЕП",
    coverTitle: "Сіздің мықты жақтарыңыз.",
    strengthenPrefix: "Күшейтіңіз",
    strengthenTop10: "КҮШЕЙТІҢІЗ · ТОП-10",
    top5Prefix: "Топ-5",
    executiveSummary: (topNames) =>
      `Сіздің қазіргі бейініңіз мына қасиеттердің үйлесіміне негізделген: ${topNames}. Бұл — шағын мансаптық және оқу тәжірибелерімен тексеруге қолайлы дамытушы срез.`,
    legacyTeenWarning: " Сақталған teen-v1 бейіні жұптық жауаптар бағытының қатесімен есептелген. Оны бағыт не мамандық таңдау үшін қолданбаңыз.",
    scoreNoteUnavailable: "Сандық контекст қолжетімсіз.",
    scoreNoteTeen: (profileIndex, warning) =>
      `Салыстырмалы пилоттық бейін индексі ${profileIndex}; популяциялық нормалар мен статистикалық белгісіздік аралығы калибрленбеген.${warning}`,
    scoreNoteAdult: (standardScore, profileIndex, low, high) =>
      `Стандартты балл ${standardScore}; пилоттық бейін индексі ${profileIndex}; белгісіздік аралығы ${low}—${high}.`,
    practiceKicker: "Тәжірибе",
    practiceTitle: (traitName) => `«${traitName}» қасиетін ұқыпты қолдану.`,
    overuseLabel: "Артық қолдану тәуекелі",
    actionsLabel: "Бақыланатын қадамдар",
    selfQuestionLabel: "Өзіңізге сұрақ",
    selfQuestionBody: (traitName) => `Қандай жағдайларда «${traitName}» қасиеті көмектесті, ал қай кезде шамадан тыс көрінді?`,
    careerKicker: "Мансап бағыттары",
    careerTitle: "Зерттеуді неден бастауға болады.",
    careerLead: "Бұл — шешім емес, сіздің жауаптарыңызға сәйкес келетін бағыттарды зерттеуге арналған бастапқы нүкте.",
    importantForYou: "Сіз үшін маңызды",
    profileKicker: (start, end, total) => `Толық бейін · ${start}–${end} / ${total}`,
    profileTitle: "Барлық шкалалар бір өрісте",
    profileLead: "Сандар ағымдағы кесіндіні көрсетеді.",
    howToRead: {
      kicker: "Қалай оқу керек",
      title: "Алдымен мағына, содан кейін сан.",
      lead: "T-Skills әрекет етудің басым режимдерін сипаттайды. Бұл — таңба да, адамның құндылық рейтингі де емес. Алдымен алғашқы он қасиеттен бастаңыз, кейін қалғанын қараңыз.",
      sections: [
        { label: "Күшейтіңіз", body: "Бейіннің жоғарғы бөлігіндегі қасиеттер жиірек көрінеді. Ең алдымен соларға сүйеніп, оларды басқаларға түсіндіруді үйреніңіз." },
        { label: "Зерттеңіз", body: "Қалған шкалалар — контекст пен бақылауға арналған материал. Олар жекелеген жағдайларда іске қосылуы мүмкін." },
        { label: "Шектеулі аймақ", body: "Бұл — жұптық салыстырулар мен жағдаяттық нақтылаулар бойынша детерминирленген жұмыс кесіндісі. Ол диагноз, болжам немесе үкімді шешім болып табылмайды." },
        { label: "Қолдану шекарасы", body: "Нәтиже өзіндік талдау, өзара әрекеттесуді талқылау және дамуды жоспарлау үшін жарамды. Ол медициналық, кадрлық, несиелік немесе өзге де жоғары жауапты шешімдерге арналмаған." },
      ],
    },
    strengthenKicker: "Күшейтіңіз",
    strengthenTitle: "Он тірек.",
    strengthenLead: "Қазіргі бейінде ең айқын көрінетін әрекет ету тәсілдері.",
    studyKicker: "Зерттеңіз",
    studyTitle: "Қалған бейін.",
    studyLead: "Екінші сорт емес, бақылау мен контекстке арналған материал.",
    studyEmptyLead: "Барлық қасиет жоғарыда көрсетілген.",
    combinationsKicker: "Үйлесімдер",
    combinationsTitle: "Мықты жақтар жалғыз жұмыс істемейді.",
    combinationsLead: "Үйлесімдер тізімнен нақты бақыланатын жағдайларға өтуге көмектеседі.",
    combinationsItemTitle: "Жетекші қасиеттердің үйлесімі",
    combinationsItemText: (topNames) => `Жұмыста ${topNames} қатар көрінуі мүмкін. Осы үйлесімнің пайда әкелуіне қандай жағдайлар көмектесетінін бақылаңыз.`,
    teamKicker: "Команда",
    teamTitle: "Сіз не бересіз және қандай қолдау пайдалы.",
    teamGivesLabel: "Сіздің үлесіңіз",
    teamGivesBody: "Сіз өз жетекші қасиеттеріңіз бен нақты келісімдер арқылы үлес қоса аласыз.",
    teamNeedsLabel: "Пайдалы қолдау",
    teamNeedsBody: "Рөлдерді, нәтиже критерийлерін және кері байланыс тәсілін алдын ала нақтылаған пайдалы.",
    teamCollabLabel: "Бірлескен жұмыс",
    teamCollabBody: "Командамен тапсырманың қай бөлігін өзіңіз алатыныңызды және қандай қолдау қажет екенін келісіңіз.",
    teamCommLabel: "Қарым-қатынас",
    teamCommBody: "Қарым-қатынас форматын бейіннің бір санына емес, тапсырма мен сұхбаттасушыға қарай таңдаңыз.",
    decisionsKicker: "Шешімдер",
    decisionsTitle: "Таңдауға қарай жүру тәсіліңіз.",
    decisionsLead: "Бірнеше нұсқаны салыстырып, шешімді қай белгі бойынша қайта қарайтыныңызды алдын ала анықтаңыз.",
    decisionsThinkingLabel: "Ойлау",
    decisionsThinkingBody: "Бейін ойлаудың жалғыз стилін емес, 25 қасиеттің салыстырмалы арақатынасын көрсетеді.",
    decisionsExecutionLabel: "Орындау",
    decisionsExecutionBody: "Әрекеттерді нақты жобалар, мерзімдер және алынған нәтиже бойынша бағалаған дұрыс.",
    decisionsInfluenceLabel: "Ықпал",
    decisionsInfluenceBody: "Ықпал ету түсіндіру, үйлестіру, дәлел келтіру немесе жеке үлгі арқылы көрінуі мүмкін.",
    decisionsCheckLabel: "Тексеру",
    decisionsCheckBody: "Шешім қабылдар алдында бақыланатын фактілерді болжамдардан бөліп алыңыз және таңдауды қайта қарауға итермелейтін белгіні алдын ала атаңыз.",
    conditionsKicker: "Жағдайлар",
    conditionsTitle: "Өрнек қай жерде ашыла алады.",
    conditionsEnvLabel: "Жұмыс орталары",
    conditionsEnvList: [
      "Түсінікті тапсырмасы мен кері байланыс алу мүмкіндігі бар орта.",
      "Гипотезаларды шағын қадамдармен тексеруге болатын жобалар.",
    ],
    conditionsSelfLabel: "Өзін-өзі басқару",
    conditionsSelfBody: "Шағын бақыланатын тәжірибелер нәтижені әртүрлі жағдайда тексеруге көмектеседі.",
    conditionsStressLabel: "Стресс және соқыр аймақтар",
    conditionsStressBody: "16–25 орындар — ипсативті рейтингтегі әлсіздік немесе тапшылық емес, жай ғана сиректеу көрінетін қасиеттер.",
    conditionsPrincipleLabel: "Қағидат",
    conditionsPrincipleBody: "Орта бейінмен толық сәйкес келуі міндетті емес. Мықты режимдер қолжетімді болатын жағдайлар мен қалғандарын өтеу тәсілдері түсінікті болуы маңызды.",
    planKicker: "30 күн",
    planTitle: "Бір бақыланатын айдың жоспары.",
    planLead: "Тек сезініп қана қоймай, күнтізбеден немесе әңгімеден көруге болатын қадамдарды таңдаңыз.",
    planStepLabel: (index) => `${index + 1}-қадам`,
    planSteps: [
      "Шағын жобаны таңдап, қандай қасиеттердің көрінгенін белгілеңіз.",
      "Жұмысыңызды көрген адаммен сөйлесіп, бақылауларды салыстырыңыз.",
      "Келесі бір мансаптық тәжірибені жазып қойыңыз.",
    ],
    methodologyKicker: "Әдістеме",
    methodologyTitle: "Нәтиженің астарында не тұр.",
    methodologyConstructLabel: "Конструкт",
    methodologyConstructBody: (traitCount, coreCount, adaptiveCount, isTeen) =>
      `${traitCount} авторлық шкала. Бұл нұсқа ${coreCount} тіркелген жұптық салыстыру мен ${adaptiveCount} ${isTeen ? "жағдаяттық" : "мансаптық"} нақтылауды қолданады.`,
    methodologyScoringLabel: "Scoring",
    methodologyScoringBody: (warning) =>
      `Сандар детерминирленген қозғалтқышпен есептеледі. Түсіндіру қабаты score JSON, rank, пилоттық бейін индексін немесе белгісіздік аралықтарын өзгерте алмайды.${warning}`,
    methodologyNormsLabel: "Нормалар мәртебесі",
    methodologyNormsBody: (normStatus) =>
      `normStatus: ${normStatus}; нормативтік іріктеме және валидацияланған популяциялық нормалар мәлімделмейді.`,
    methodologyQualityLabel: "Сапа",
    methodologyQualityBody: (rqiPercent) =>
      `RQI ${rqiPercent}%. Сапа белгілері нәтижені автоматты түрде жоққа шығару емес, мұқият оқуға себеп ретінде көрсетіледі.`,
    boundariesKicker: "Шекаралар",
    boundariesTitle: "Бұл есеп сіздің орныңызға шешім қабылдамайды.",
    boundariesLead: "T-Skills — клиникалық диагноз немесе жалдауға арналған сараптамалық қорытынды емес, жеке бағалау мен өзін-өзі танудың дамытушы құралы.",
    boundariesDoNotUseLabel: "Қолдануға болмайды",
    boundariesDoNotUseBody: "Диагностика, денсаулық не зияткерлікті бағалау, автоматты жалдау/жұмыстан шығару, несие, сақтандыру, білімге жіберу немесе қате бағасы жоғары басқа да шешімдер үшін.",
    boundariesCanUseLabel: "Қолдануға болады",
    boundariesCanUseBody: "Рефлексия, әңгімеге дайындық, рөлдерді бөлу және шағын даму тәжірибелері үшін.",
    boundariesNextStepLabel: "Келесі қадам",
    boundariesNextStepBody: "Қорытындыларды өз бақылауларыңызбен және сенетін адамдардың кері байланысымен салыстырыңыз. Егер олар сәйкес келмесе, бұл өзіңіздің «дұрыс» нұсқаңызды таңдау емес, контекстті зерттеуге себеп.",
  },
};

function displayTraitName(code: string, fallbackName: string, assessmentVersion: string, locale: PdfLocale) {
  if (locale !== "kk") return fallbackName;
  if (isTSkillsTeenVersion(assessmentVersion)) return teenTraitName(code, "kk") ?? fallbackName;
  return legacyTraitKk(code)?.name ?? fallbackName;
}

/** Баланс 4 контуров на обложке вместо полосы из 25 шкал. */
function drawContoursOverview(
  page: PDFPage,
  fonts: Fonts,
  traits: ScoreProfile["traits"],
  taxonomy: TraitTaxonomy,
  x: number,
  y: number,
  width: number,
  locale: PdfLocale = "ru",
) {
  const t = PDF_STRINGS[locale];
  page.drawText(t.contoursTitle, { x, y, size: 8.5, font: fonts.sansBold, color: muted });
  const topY = y - 14;
  const colGap = 12;
  const rowGap = 10;
  const cardWidth = (width - colGap) / 2;
  const cardHeight = 58;

  PDF_CONTOURS.forEach((contour, index) => {
    const col = index % 2;
    const row = Math.floor(index / 2);
    const cardX = x + col * (cardWidth + colGap);
    const cardTopY = topY - row * (cardHeight + rowGap);
    const cardBottomY = cardTopY - cardHeight;

    const contourTraits = traits.filter((trait) => {
      const domain = domainOfTraitId(String(trait.code), taxonomy);
      return domain && (contour.domainCodes as readonly string[]).includes(domain);
    });
    const topCount = contourTraits.filter((trait) => trait.rank <= 10).length;
    const avgScore = contourTraits.length > 0
      ? Math.round(contourTraits.reduce((sum, trait) => sum + trait.standardScore, 0) / contourTraits.length)
      : 50;

    page.drawRectangle({
      x: cardX,
      y: cardBottomY,
      width: cardWidth,
      height: cardHeight,
      color: card,
      borderColor: rule,
      borderWidth: 0.6,
    });

    // Цветной маркер контура + название + средний процент
    page.drawRectangle({
      x: cardX + 12,
      y: cardTopY - 19,
      width: 6,
      height: 6,
      color: contour.color,
    });
    page.drawText(contour.name[locale], {
      x: cardX + 24,
      y: cardTopY - 19,
      size: 10.5,
      font: fonts.sansBold,
      color: ink,
    });
    const scoreText = `${avgScore}%`;
    const scoreWidth = fonts.sansBold.widthOfTextAtSize(scoreText, 10);
    page.drawText(scoreText, {
      x: cardX + cardWidth - 12 - scoreWidth,
      y: cardTopY - 19,
      size: 10,
      font: fonts.sansBold,
      color: muted,
    });

    // Трек и заполнение шкалы контура
    const trackX = cardX + 12;
    const trackY = cardTopY - 31;
    const trackWidth = cardWidth - 24;
    const trackHeight = 4;
    page.drawRectangle({
      x: trackX,
      y: trackY,
      width: trackWidth,
      height: trackHeight,
      color: rule,
      opacity: 0.45,
    });
    const fillWidth = Math.max(4, Math.min(trackWidth, (trackWidth * avgScore) / 100));
    page.drawRectangle({
      x: trackX,
      y: trackY,
      width: fillWidth,
      height: trackHeight,
      color: contour.color,
    });

    // Описание и количество качеств в топ-10
    page.drawText(contour.desc[locale], {
      x: cardX + 12,
      y: cardBottomY + 11,
      size: 8.5,
      font: fonts.sans,
      color: muted,
    });
    const tagText = t.inTop10(topCount);
    const tagWidth = fonts.sansBold.widthOfTextAtSize(tagText, 8);
    page.drawText(tagText, {
      x: cardX + cardWidth - 12 - tagWidth,
      y: cardBottomY + 11,
      size: 8,
      font: fonts.sansBold,
      color: accent,
    });
  });

  return topY - 2 * cardHeight - rowGap;
}

function drawRankedList(
  pdf: PDFDoc,
  fonts: Fonts,
  traits: ScoreProfile["traits"],
  taxonomy: TraitTaxonomy,
  assessmentVersion: string,
  locale: PdfLocale,
  pageNumber: number,
  kicker: string,
  title: string,
  lead: string,
) {
  const { page, cursor: afterHeader } = addHeader(pdf, fonts, kicker, title, lead, pageNumber, locale);
  const { width } = page.getSize();
  const columnWidth = (width - 92 - 40) / 2;
  const half = Math.ceil(traits.length / 2);
  const columns = [traits.slice(0, half), traits.slice(half)];
  columns.forEach((column, columnIndex) => {
    const x = 46 + columnIndex * (columnWidth + 40);
    let y = afterHeader;
    column.forEach((trait) => {
      const color = domainColor(String(trait.code), taxonomy);
      const name = displayTraitName(String(trait.code), trait.name, assessmentVersion, locale);
      page.drawRectangle({ x, y: y - 13, width: 5, height: 18, color });
      page.drawText(String(trait.rank).padStart(2, "0"), { x: x + 12, y, size: 11, font: fonts.sans, color: muted });
      drawWrapped(page, name, fonts.sansBold, x + 44, y + 1, columnWidth - 48, 12, ink, 16);
      y -= 30;
      page.drawLine({ start: { x, y }, end: { x: x + columnWidth, y }, thickness: 0.5, color: rule });
      y -= 14;
    });
  });
}

function coverPage(pdf: PDFDoc, fonts: Fonts, profile: ScoreProfile, report: ReportJSON, locale: PdfLocale) {
  const t = PDF_STRINGS[locale];
  const taxonomy = taxonomyForAssessmentVersion(report.assessmentVersion);
  const page = pdf.addPage(PageSizes.A4);
  const { width, height } = page.getSize();
  page.drawRectangle({ x: 0, y: 0, width, height, color: paper });
  page.drawText("T-SKILLS", { x: 52, y: height - 72, size: 13, font: fonts.sansBold, color: ink });
  page.drawText(t.coverKicker, { x: 52, y: height - 96, size: 9, font: fonts.sans, color: muted });
  drawWrapped(page, t.coverTitle, fonts.serif, 52, height - 210, width - 104, 40, ink, 46);
  const top5Names = profile.traits.slice(0, 5).map((trait) => displayTraitName(String(trait.code), trait.name, report.assessmentVersion, locale));
  const top10Names = profile.traits.slice(0, 10).map((trait) => displayTraitName(String(trait.code), trait.name, report.assessmentVersion, locale));
  const summaryText = locale === "kk" ? t.executiveSummary(top5Names.join(", ")) : report.executiveSummary;
  let cursor = drawWrapped(page, summaryText, fonts.sans, 52, height - 300, width - 104, 13, muted, 20) - 26;
  cursor = drawWrapped(
    page,
    `${t.strengthenPrefix}: ${top10Names.join(" · ")}`,
    fonts.sans,
    52,
    cursor,
    width - 104,
    10.5,
    ink,
    16,
  ) - 10;
  drawContoursOverview(page, fonts, profile.traits, taxonomy, 52, cursor - 12, width - 104, locale);
  page.drawText(t.strengthenTop10, { x: 52, y: 108, size: 8, font: fonts.sans, color: muted });
  page.drawText(`${t.top5Prefix} · ${top5Names.join(" · ")}`, { x: 52, y: 88, size: 9, font: fonts.sans, color: accent });
  page.drawText(`01 / ${fonts.totalPages}`, { x: width - 92, y: 29, size: 8, font: fonts.sans, color: muted });
}

function pageFromSpec(pdf: PDFDoc, fonts: Fonts, spec: PdfPageSpec, pageNumber: number, locale: PdfLocale = "ru") {
  const { page, cursor } = addHeader(pdf, fonts, spec.kicker, spec.title, spec.lead, pageNumber, locale);
  drawSections(page, fonts, spec.sections, cursor);
}

function strengthPages(pdf: PDFDoc, fonts: Fonts, profile: ScoreProfile, report: ReportJSON, startPage: number, locale: PdfLocale) {
  const t = PDF_STRINGS[locale];
  const isTeenResult = isTSkillsTeenVersion(report.assessmentVersion);
  let pageNumber = startPage;
  const legacyTeenScoringWarning = report.assessmentVersion === T_SKILLS_TEEN_V1_VERSION_IDS.assessment
    ? t.legacyTeenWarning
    : "";
  for (const strength of report.topStrengths.slice(0, 5)) {
    const trait = profile.traits.find((candidate) => candidate.code === strength.trait);
    const traitName = displayTraitName(String(strength.trait), trait?.name ?? String(strength.trait), report.assessmentVersion, locale);
    const kkInterp = locale === "kk" && isTeenResult ? getTeenTraitInterpretation(strength.trait as TeenTraitId, "kk") : null;
    const contribution = kkInterp?.contribution ?? strength.contribution;
    const manifestations = kkInterp?.manifestations ?? strength.manifestations;
    const overuseRisk = kkInterp?.overuseRisk ?? strength.overuseRisk;
    const developmentActions = kkInterp?.developmentActions ?? strength.developmentActions;
    {
      const { page, cursor } = addHeader(
        pdf,
        fonts,
        `${locale === "kk" ? "Топ" : "Top"} ${trait?.rank ?? pageNumber - startPage + 1}`,
        traitName,
        contribution,
        pageNumber,
        locale,
      );
      pageNumber += 1;
      let y = cursor;
      const { width } = page.getSize();
      for (const line of manifestations) {
        y = drawQuote(page, fonts, line, 46, y, width - 92);
      }
      const scoreNote = !trait
        ? t.scoreNoteUnavailable
        : isTeenResult
          ? t.scoreNoteTeen(trait.profileIndex, legacyTeenScoringWarning)
          : t.scoreNoteAdult(trait.standardScore, trait.profileIndex, trait.uncertaintyRange?.[0] ?? "—", trait.uncertaintyRange?.[1] ?? "—");
      drawWrapped(
        page,
        scoreNote,
        fonts.sans,
        46,
        y,
        width - 92,
        10,
        muted,
        15,
      );
    }
    {
      const { page, cursor } = addHeader(pdf, fonts, t.practiceKicker, t.practiceTitle(traitName), overuseRisk, pageNumber, locale);
      pageNumber += 1;
      drawSections(page, fonts, [
        { label: t.overuseLabel, body: overuseRisk },
        { label: t.actionsLabel, body: developmentActions.join("\n") },
        { label: t.selfQuestionLabel, body: t.selfQuestionBody(traitName) },
      ], cursor);
    }
  }
  return pageNumber;
}

function careerText(entry: Record<string, unknown>, key: string) {
  return typeof entry[key] === "string" ? (entry[key] as string).trim() : "";
}

/** Career directions: top professions plus the values and subjects that fed the ranking. */
function careerPage(pdf: PDFDoc, fonts: Fonts, career: NonNullable<ReportJSON["career"]>, assessmentVersion: string, pageNumber: number, locale: PdfLocale) {
  const t = PDF_STRINGS[locale];
  const isTeen = isTSkillsTeenVersion(assessmentVersion);
  const catalogVersion = career.versions?.careerCatalog ?? TEEN_CAREER_CATALOG_V1;
  const { page, cursor } = addHeader(
    pdf,
    fonts,
    t.careerKicker,
    t.careerTitle,
    t.careerLead,
    pageNumber,
    locale,
  );
  const { width } = page.getSize();
  let y = cursor;
  career.ranking.slice(0, 5).forEach((entry, index) => {
    const professionId = careerText(entry, "professionId");
    const localizedEntry = isTeen && professionId ? teenCareerEntry(catalogVersion, professionId, locale) : null;
    const title = localizedEntry?.title || careerText(entry, "title") || professionId || `#${index + 1}`;
    const sphere = localizedEntry?.sphere || careerText(entry, "sphere");
    const education = localizedEntry?.education || careerText(entry, "education");
    const meta = [sphere, education].filter(Boolean).join(" · ");
    const description = localizedEntry?.description || careerText(entry, "description");
    page.drawText(String(index + 1).padStart(2, "0"), { x: 46, y, size: 11, font: fonts.sans, color: muted });
    y = drawWrapped(page, title, fonts.sansBold, 80, y, width - 126, 12.5, ink, 17);
    if (meta) y = drawWrapped(page, meta, fonts.sans, 80, y + 1, width - 126, 9.5, accent, 14);
    if (description) y = drawWrapped(page, description, fonts.sans, 80, y - 1, width - 126, 10.5, ink, 15);
    y -= 8;
    page.drawLine({ start: { x: 46, y: y + 4 }, end: { x: width - 46, y: y + 4 }, thickness: 0.5, color: rule });
    y -= 16;
  });
  const labels = OB_STRINGS[locale];
  const sections: PdfSection[] = [];
  if (career.topValues?.length) sections.push({ label: t.importantForYou, body: career.topValues.map((value) => labels.valueOpts[value] ?? value).join(" · ") });
  if (career.subjects?.length) sections.push({ label: labels.subjects, body: career.subjects.map((subject) => labels.subjectOpts[subject] ?? subject).join(" · ") });
  drawSections(page, fonts, sections, y - 4);
}

function profilePages(pdf: PDFDoc, fonts: Fonts, traits: ScoreProfile["traits"], taxonomy: TraitTaxonomy, assessmentVersion: string, totalCount: number, startPage: number, locale: PdfLocale) {
  const t = PDF_STRINGS[locale];
  let pageNumber = startPage;
  const chunk = 10;
  for (let offset = 0; offset < traits.length; offset += chunk) {
    const slice = traits.slice(offset, offset + chunk);
    const { page, cursor } = addHeader(
      pdf,
      fonts,
      t.profileKicker(offset + 1, offset + slice.length, totalCount),
      t.profileTitle,
      t.profileLead,
      pageNumber,
      locale,
    );
    pageNumber += 1;
    const { width } = page.getSize();
    let y = cursor;
    slice.forEach((trait) => {
      const color = domainColor(String(trait.code), taxonomy);
      const name = displayTraitName(String(trait.code), trait.name, assessmentVersion, locale);
      page.drawRectangle({ x: 46, y: y - 12, width: 5, height: 17, color });
      page.drawText(String(trait.rank).padStart(2, "0"), { x: 58, y, size: 11, font: fonts.sans, color: muted });
      const nameLines = wrapText(name, fonts.sansBold, 12, 250);
      page.drawText(nameLines[0] ?? "", { x: 92, y, size: 12, font: fonts.sansBold, color: ink });
      page.drawText(`${trait.standardScore}`, { x: 380, y, size: 12, font: fonts.sansBold, color: ink });
      page.drawLine({ start: { x: 46, y: y - 20 }, end: { x: width - 46, y: y - 20 }, thickness: 0.5, color: rule });
      y -= 44;
    });
  }
  return pageNumber;
}

export async function buildReportPdf(profile: ScoreProfile, report: ReportJSON, locale: PdfLocale = "ru") {
  const t = PDF_STRINGS[locale];
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(new Date(0));
  pdf.setModificationDate(new Date(0));
  pdf.setProducer("T-Skills deterministic report generator");
  pdf.registerFontkit(fontkit);
  const hasCareer = Boolean(report.career?.ranking.length);
  const fonts: Fonts = {
    totalPages: BASE_PAGES + (hasCareer ? 1 : 0),
    serif: await pdf.embedFont(await fontBytes(loraData), { subset: true }),
    sans: await pdf.embedFont(await fontBytes(robotoData), { subset: true }),
    sansBold: await pdf.embedFont(await fontBytes(robotoBoldData), { subset: true }),
  };
  coverPage(pdf, fonts, profile, report, locale);
  const taxonomy = taxonomyForAssessmentVersion(report.assessmentVersion);

  const howToReadSpec: PdfPageSpec = {
    ...t.howToRead,
    sections: t.howToRead.sections?.map((section, index) => (
      index === 2 && locale === "ru" ? { ...section, body: report.confidenceNote } : section
    )),
  };
  pageFromSpec(pdf, fonts, howToReadSpec, 2, locale);

  drawRankedList(pdf, fonts, profile.traits.slice(0, 10), taxonomy, report.assessmentVersion, locale, 3, t.strengthenKicker, t.strengthenTitle, t.strengthenLead);
  const rest = profile.traits.slice(10);
  if (rest.length) {
    drawRankedList(pdf, fonts, rest, taxonomy, report.assessmentVersion, locale, 4, t.studyKicker, t.studyTitle, t.studyLead);
  } else {
    pageFromSpec(pdf, fonts, { kicker: t.studyKicker, title: t.studyTitle, lead: t.studyEmptyLead }, 4, locale);
  }

  let pageNumber = strengthPages(pdf, fonts, profile, report, 5, locale);

  const top5Names = profile.traits.slice(0, 5).map((trait) => displayTraitName(String(trait.code), trait.name, report.assessmentVersion, locale)).join(", ");
  const combinationsSections = locale === "kk"
    ? [{ label: t.combinationsItemTitle, body: t.combinationsItemText(top5Names) }]
    : report.combinations.map((item) => ({ label: item.title, body: item.text }));
  pageFromSpec(pdf, fonts, { kicker: t.combinationsKicker, title: t.combinationsTitle, lead: t.combinationsLead, sections: combinationsSections }, pageNumber, locale);
  pageNumber += 1;
  pageFromSpec(pdf, fonts, {
    kicker: t.teamKicker,
    title: t.teamTitle,
    sections: [
      { label: t.teamGivesLabel, body: locale === "kk" ? t.teamGivesBody : report.teamwork.gives },
      { label: t.teamNeedsLabel, body: locale === "kk" ? t.teamNeedsBody : report.teamwork.needs },
      { label: t.teamCollabLabel, body: locale === "kk" ? t.teamCollabBody : report.collaborationStyle },
      { label: t.teamCommLabel, body: locale === "kk" ? t.teamCommBody : report.communicationStyle },
    ],
  }, pageNumber, locale);
  pageNumber += 1;
  pageFromSpec(pdf, fonts, {
    kicker: t.decisionsKicker,
    title: t.decisionsTitle,
    lead: locale === "kk" ? t.decisionsLead : report.decisionStyle,
    sections: [
      { label: t.decisionsThinkingLabel, body: locale === "kk" ? t.decisionsThinkingBody : report.thinkingStyle },
      { label: t.decisionsExecutionLabel, body: locale === "kk" ? t.decisionsExecutionBody : report.executionStyle },
      { label: t.decisionsInfluenceLabel, body: locale === "kk" ? t.decisionsInfluenceBody : report.influenceStyle },
      { label: t.decisionsCheckLabel, body: t.decisionsCheckBody },
    ],
  }, pageNumber, locale);
  pageNumber += 1;
  pageFromSpec(pdf, fonts, {
    kicker: t.conditionsKicker,
    title: t.conditionsTitle,
    sections: [
      { label: t.conditionsEnvLabel, body: (locale === "kk" ? t.conditionsEnvList : report.workEnvironments).join("\n") },
      { label: t.conditionsSelfLabel, body: locale === "kk" ? t.conditionsSelfBody : report.selfManagementStyle },
      { label: t.conditionsStressLabel, body: locale === "kk" ? t.conditionsStressBody : report.stressAndBlindSpots },
      { label: t.conditionsPrincipleLabel, body: t.conditionsPrincipleBody },
    ],
  }, pageNumber, locale);
  pageNumber += 1;
  pageFromSpec(pdf, fonts, {
    kicker: t.planKicker,
    title: t.planTitle,
    lead: t.planLead,
    sections: (locale === "kk" ? t.planSteps : report.development30Days).map((action, index) => ({ label: t.planStepLabel(index), body: action })),
  }, pageNumber, locale);
  pageNumber += 1;
  if (hasCareer && report.career) {
    careerPage(pdf, fonts, report.career, report.assessmentVersion, pageNumber, locale);
    pageNumber += 1;
  }

  pageNumber = profilePages(pdf, fonts, profile.traits, taxonomy, report.assessmentVersion, profile.traits.length, pageNumber, locale);

  const coreQuestionCount = report.coreQuestionCount ?? profile.coreAnswered ?? T_SKILLS_STATIC_ITEM_COUNT;
  const adaptiveQuestionCount = report.adaptiveQuestionCount ?? profile.adaptiveAnswered ?? T_SKILLS_ADAPTIVE_MAX_QUESTIONS;
  const legacyTeenScoringWarning = report.assessmentVersion === T_SKILLS_TEEN_V1_VERSION_IDS.assessment
    ? t.legacyTeenWarning
    : "";
  pageFromSpec(pdf, fonts, {
    kicker: t.methodologyKicker,
    title: t.methodologyTitle,
    sections: [
      { label: t.methodologyConstructLabel, body: t.methodologyConstructBody(profile.traits.length, coreQuestionCount, adaptiveQuestionCount, isTSkillsTeenVersion(report.assessmentVersion)) },
      { label: t.methodologyScoringLabel, body: t.methodologyScoringBody(legacyTeenScoringWarning) },
      { label: t.methodologyNormsLabel, body: t.methodologyNormsBody(profile.normStatus) },
      { label: t.methodologyQualityLabel, body: t.methodologyQualityBody(Math.round(profile.responseQuality.rqi * 100)) },
    ],
  }, pageNumber, locale);
  pageNumber += 1;
  pageFromSpec(pdf, fonts, {
    kicker: t.boundariesKicker,
    title: t.boundariesTitle,
    lead: t.boundariesLead,
    sections: [
      { label: t.boundariesDoNotUseLabel, body: t.boundariesDoNotUseBody },
      { label: t.boundariesCanUseLabel, body: t.boundariesCanUseBody },
      { label: t.boundariesNextStepLabel, body: t.boundariesNextStepBody },
    ],
  }, pageNumber, locale);
  pageNumber += 1;

  if (pageNumber - 1 !== fonts.totalPages) {
    throw new Error(`PDF_PAGE_COUNT_MISMATCH:${pageNumber - 1}`);
  }
  return pdf.save({ useObjectStreams: true });
}
