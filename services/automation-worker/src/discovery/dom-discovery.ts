// import type { Page } from 'playwright';
// import { evaluateInPage } from '../execution/browser-evaluate.js';
// import { sanitizeUrlForLog } from '../security/url-security.utils.js';
// import {
//   DISCOVERED_ELEMENT_TYPES,
//   type DiscoveredDomElement,
//   type DiscoveredElementCountsByType,
//   type DiscoveredElementType,
//   type DomInventorySummary,
//   type LinkCheckSummary,
// } from '../types/contracts.js';

// export const DEFAULT_MAX_SCAN_PER_TYPE = 50;
// export const MAX_TEXT_FIELD_LENGTH = 120;
// export const MAX_ALT_FIELD_LENGTH = 200;
// export const MAX_SELECTOR_LENGTH = 240;

// export interface DiscoveredSnapshotElement extends DiscoveredDomElement {
//   elementKey: string;
//   hasAltAttribute?: boolean;
//   isPresentation?: boolean;
//   isHiddenInDom?: boolean;
//   hasSrc?: boolean;
//   imageComplete?: boolean;
//   imageNaturalWidth?: number;
//   headingLevel?: number | null;
// }

// export interface DiscoveredLinkCandidate {
//   rawHref: string;
//   selector: string | null;
//   elementDescription: string | null;
//   visible: boolean;
// }

// export interface RawDomSnapshot {
//   pageUrl: string;
//   pageTitle: string;
//   visibleTextLength: number;
//   countsByType: DiscoveredElementCountsByType;
//   totalElementsDiscovered: number;
//   truncated: boolean;
//   elements: DiscoveredSnapshotElement[];
//   allLinkTargets: DiscoveredLinkCandidate[];
// }

// export function createEmptyCountsByType(): DiscoveredElementCountsByType {
//   return {
//     button: 0,
//     link: 0,
//     'text-input': 0,
//     'password-input': 0,
//     'email-input': 0,
//     textarea: 0,
//     select: 0,
//     form: 0,
//     image: 0,
//     heading: 0,
//     'nav-landmark': 0,
//     'main-landmark': 0,
//   };
// }

// export function createEmptyLinkCheckSummary(): LinkCheckSummary {
//   return {
//     totalCandidates: 0,
//     checkedCount: 0,
//     workingCount: 0,
//     brokenCount: 0,
//     skippedCount: 0,
//   };
// }

// export function createSkippedDomInventory(
//   skipReason: string,
//   pageUrl: string | null = null,
// ): DomInventorySummary {
//   return {
//     status: 'skipped',
//     skipReason,
//     pageUrl: pageUrl ? sanitizeUrlForLog(pageUrl) : null,
//     totalElementsDiscovered: 0,
//     storedElementCount: 0,
//     truncated: false,
//     countsByType: createEmptyCountsByType(),
//     linkCheckSummary: createEmptyLinkCheckSummary(),
//     elements: [],
//   };
// }

// function truncateText(
//   value: string | null | undefined,
//   maxLength: number,
// ): string | null {
//   if (typeof value !== 'string') {
//     return null;
//   }
//   const collapsed = value.replace(/\s+/g, ' ').trim();
//   if (!collapsed) {
//     return null;
//   }
//   if (collapsed.length <= maxLength) {
//     return collapsed;
//   }
//   return `${collapsed.slice(0, maxLength - 3)}...`;
// }

// function sanitizeHrefOrSrc(
//   rawValue: string | null | undefined,
//   basePageUrl: string,
// ): string | null {
//   if (typeof rawValue !== 'string') {
//     return null;
//   }
//   const trimmed = rawValue.trim();
//   if (!trimmed) {
//     return null;
//   }

//   if (trimmed.startsWith('#')) {
//     return trimmed.length > 200 ? `${trimmed.slice(0, 200)}...` : trimmed;
//   }

//   const explicitScheme = /^([a-zA-Z][a-zA-Z\d+\-.]*):/.exec(trimmed);
//   if (
//     explicitScheme &&
//     explicitScheme[1]!.toLowerCase() !== 'http' &&
//     explicitScheme[1]!.toLowerCase() !== 'https'
//   ) {
//     return `${explicitScheme[1]!.toLowerCase()}:[REDACTED]`;
//   }

//   try {
//     const resolved = new URL(trimmed, basePageUrl);
//     return sanitizeUrlForLog(resolved.toString());
//   } catch {
//     return sanitizeUrlForLog(trimmed);
//   }
// }

// interface BrowserExtractedElement {
//   elementType: DiscoveredElementType;
//   tagName: string;
//   accessibleName: string | null;
//   visibleText: string | null;
//   inputType: string | null;
//   placeholder: string | null;
//   accessibleLabel: string | null;
//   rawHref: string | null;
//   rawSrc: string | null;
//   alt: string | null;
//   visible: boolean;
//   enabled: boolean;
//   selector: string | null;
//   elementKey: string;
//   hasAltAttribute?: boolean;
//   isPresentation?: boolean;
//   isHiddenInDom?: boolean;
//   hasSrc?: boolean;
//   imageComplete?: boolean;
//   imageNaturalWidth?: number;
//   headingLevel?: number | null;
// }

// interface BrowserSnapshotPayload {
//   pageTitle: string;
//   visibleTextLength: number;
//   countsByType: DiscoveredElementCountsByType;
//   totalElementsDiscovered: number;
//   truncated: boolean;
//   elements: BrowserExtractedElement[];
//   allLinkTargets: Array<{
//     rawHref: string;
//     selector: string | null;
//     elementDescription: string | null;
//     visible: boolean;
//   }>;
// }

// export async function collectDomSnapshot(
//   page: Page,
//   options: {
//     pageUrl: string;
//     maxStoredElements: number;
//     maxScanPerType?: number;
//   },
// ): Promise<RawDomSnapshot> {
//   const maxScanPerType = options.maxScanPerType ?? DEFAULT_MAX_SCAN_PER_TYPE;

//   const raw = await evaluateInPage(
//     page,
//     ({ maxPerType, elementTypes }) => {
//       const counts: Record<string, number> = {};
//       for (const t of elementTypes) {
//         counts[t] = 0;
//       }

//       const collapse = (text: string | null | undefined, maxLen: number): string | null => {
//         if (typeof text !== 'string') {
//           return null;
//         }
//         const normalized = text.replace(/\s+/g, ' ').trim();
//         if (!normalized) {
//           return null;
//         }
//         return normalized.length > maxLen
//           ? `${normalized.slice(0, maxLen - 3)}...`
//           : normalized;
//       };

//       const isStableIdentifier = (value: string | null | undefined): boolean => {
//         if (!value || value.length === 0 || value.length > 60) {
//           return false;
//         }
//         if (/[\s"'`<>]/.test(value)) {
//           return false;
//         }
//         if (/^:r\d+:$/i.test(value)) {
//           return false;
//         }
//         if (/^(?:ember|mui-|css-|sc-|jss)\d*[a-z0-9_-]*$/i.test(value)) {
//           return false;
//         }
//         if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value)) {
//           return false;
//         }
//         if (/\d{5,}/.test(value)) {
//           return false;
//         }
//         return true;
//       };

//       const escapeCssIdent = (val: string): string => {
//         if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
//           return CSS.escape(val);
//         }
//         return val.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
//       };

//       const escapeAttrValue = (val: string): string => {
//         return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
//       };

//       const isUniqueSelector = (selector: string): boolean => {
//         try {
//           return document.querySelectorAll(selector).length === 1;
//         } catch {
//           return false;
//         }
//       };

//       const buildSafeSelector = (el: Element): string | null => {
//         const tag = el.tagName.toLowerCase();

//         for (const attr of ['data-testid', 'data-test', 'data-qa']) {
//           const val = el.getAttribute(attr)?.trim();
//           if (val && isStableIdentifier(val)) {
//             const candidate = `[${attr}="${escapeAttrValue(val)}"]`;
//             if (isUniqueSelector(candidate)) {
//               return candidate;
//             }
//           }
//         }

//         if (el.id && isStableIdentifier(el.id)) {
//           const candidate = `#${escapeCssIdent(el.id)}`;
//           if (isUniqueSelector(candidate)) {
//             return candidate;
//           }
//         }

//         const nameAttr = el.getAttribute('name')?.trim();
//         if (nameAttr && isStableIdentifier(nameAttr)) {
//           const candidate = `${tag}[name="${escapeAttrValue(nameAttr)}"]`;
//           if (isUniqueSelector(candidate)) {
//             return candidate;
//           }
//         }

//         if (tag === 'a') {
//           const hrefAttr = el.getAttribute('href')?.trim();
//           if (
//             hrefAttr &&
//             hrefAttr.length <= 64 &&
//             !hrefAttr.includes('?') &&
//             !hrefAttr.includes('#') &&
//             !/^(?:javascript|data|vbscript|file):/i.test(hrefAttr) &&
//             !/@/.test(hrefAttr)
//           ) {
//             const candidate = `a[href="${escapeAttrValue(hrefAttr)}"]`;
//             if (isUniqueSelector(candidate)) {
//               return candidate;
//             }
//           }
//         }

//         const ariaLabel = el.getAttribute('aria-label')?.trim();
//         if (ariaLabel && ariaLabel.length <= 60 && !/[\r\n]/.test(ariaLabel)) {
//           const candidate = `${tag}[aria-label="${escapeAttrValue(ariaLabel)}"]`;
//           if (isUniqueSelector(candidate)) {
//             return candidate;
//           }
//         }

//         if ((tag === 'h1' || tag === 'main') && isUniqueSelector(tag)) {
//           return tag;
//         }

//         const segments: string[] = [];
//         let current: Element | null = el;
//         for (let depth = 0; depth < 4 && current && current !== document.documentElement; depth += 1) {
//           const curTag = current.tagName.toLowerCase();
//           if (curTag === 'body') {
//             segments.unshift('body');
//             break;
//           }
//           if (current.id && isStableIdentifier(current.id)) {
//             segments.unshift(`#${escapeCssIdent(current.id)}`);
//             break;
//           }

//           const parent: Element | null = current.parentElement;
//           if (!parent) {
//             segments.unshift(curTag);
//             break;
//           }

//           const sameTagSiblings = Array.from(parent.children).filter(
//             (child) => child.tagName === current!.tagName,
//           );
//           if (sameTagSiblings.length > 1) {
//             const index = sameTagSiblings.indexOf(current) + 1;
//             segments.unshift(`${curTag}:nth-of-type(${index})`);
//           } else {
//             segments.unshift(curTag);
//           }
//           current = parent;
//         }

//         const built = segments.join(' > ');
//         if (built && built.length <= 240 && isUniqueSelector(built)) {
//           return built;
//         }
//         return built ? built.slice(0, 240) : null;
//       };

//       const isHiddenInDom = (el: Element): boolean => {
//         if (el instanceof HTMLElement && el.hidden) {
//           return true;
//         }
//         let cursor: Element | null = el;
//         while (cursor) {
//           if (cursor instanceof HTMLElement && cursor.hidden) {
//             return true;
//           }
//           const style = window.getComputedStyle(cursor);
//           if (
//             style.display === 'none' ||
//             style.visibility === 'hidden' ||
//             style.visibility === 'collapse'
//           ) {
//             return true;
//           }
//           cursor = cursor.parentElement;
//         }
//         return false;
//       };

//       const isElementVisible = (el: Element): boolean => {
//         if (isHiddenInDom(el)) {
//           return false;
//         }
//         const style = window.getComputedStyle(el);
//         if (Number.parseFloat(style.opacity) === 0) {
//           return false;
//         }
//         if (typeof (el as Element & { checkVisibility?: (opts?: unknown) => boolean }).checkVisibility === 'function') {
//           try {
//             if (
//               !(el as Element & { checkVisibility: (opts?: unknown) => boolean }).checkVisibility({
//                 checkOpacity: true,
//                 checkVisibilityCSS: true,
//               })
//             ) {
//               return false;
//             }
//           } catch {
//             // Fall back to rect check below.
//           }
//         }
//         const rect = el.getBoundingClientRect();
//         return rect.width > 0 || rect.height > 0 || el.getClientRects().length > 0;
//       };

//       const isElementEnabled = (el: Element): boolean => {
//         if (el.getAttribute('aria-disabled') === 'true') {
//           return false;
//         }
//         if ('disabled' in el && Boolean((el as HTMLInputElement).disabled)) {
//           return false;
//         }
//         if (el.closest('fieldset[disabled]')) {
//           return false;
//         }
//         return true;
//       };

//       const getAccessibleLabel = (el: Element): string | null => {
//         const labelledBy = el.getAttribute('aria-labelledby');
//         if (labelledBy) {
//           const parts = labelledBy
//             .trim()
//             .split(/\s+/)
//             .map((id) => document.getElementById(id)?.textContent ?? '')
//             .filter(Boolean);
//           const joined = collapse(parts.join(' '), 120);
//           if (joined) {
//             return joined;
//           }
//         }

//         const ariaLabel = collapse(el.getAttribute('aria-label'), 120);
//         if (ariaLabel) {
//           return ariaLabel;
//         }

//         if (
//           el instanceof HTMLInputElement ||
//           el instanceof HTMLTextAreaElement ||
//           el instanceof HTMLSelectElement
//         ) {
//           if (el.labels && el.labels.length > 0) {
//             const labelText = Array.from(el.labels)
//               .map((lbl) => lbl.textContent ?? '')
//               .join(' ');
//             const normalized = collapse(labelText, 120);
//             if (normalized) {
//               return normalized;
//             }
//           }
//           if (el.id) {
//             const forLabel = document.querySelector(
//               `label[for="${escapeAttrValue(el.id)}"]`,
//             );
//             const normalized = collapse(forLabel?.textContent, 120);
//             if (normalized) {
//               return normalized;
//             }
//           }
//           const parentLabel = el.closest('label');
//           if (parentLabel) {
//             const clone = parentLabel.cloneNode(true) as HTMLElement;
//             clone.querySelectorAll('input, textarea, select').forEach((n) => n.remove());
//             const normalized = collapse(clone.textContent, 120);
//             if (normalized) {
//               return normalized;
//             }
//           }
//         }

//         return null;
//       };

//       const getNonInputVisibleText = (el: Element): string | null => {
//         if (
//           el instanceof HTMLInputElement ||
//           el instanceof HTMLTextAreaElement ||
//           el instanceof HTMLSelectElement ||
//           el instanceof HTMLFormElement ||
//           el instanceof HTMLImageElement
//         ) {
//           return null;
//         }
//         const rawText =
//           el instanceof HTMLElement ? el.innerText || el.textContent : el.textContent;
//         return collapse(rawText, 120);
//       };

//       const getDescendantImgAltOrSvgTitle = (el: Element): string | null => {
//         const imgWithAlt = el.querySelector('img[alt]');
//         if (imgWithAlt) {
//           const alt = collapse(imgWithAlt.getAttribute('alt'), 120);
//           if (alt) {
//             return alt;
//           }
//         }
//         const svgLabel = el.querySelector('svg[aria-label]');
//         if (svgLabel) {
//           const label = collapse(svgLabel.getAttribute('aria-label'), 120);
//           if (label) {
//             return label;
//           }
//         }
//         const svgTitle = el.querySelector('svg title');
//         if (svgTitle) {
//           const titleText = collapse(svgTitle.textContent, 120);
//           if (titleText) {
//             return titleText;
//           }
//         }
//         return null;
//       };

//       const getAccessibleName = (
//         el: Element,
//         elementType: string,
//         accessibleLabel: string | null,
//         visibleText: string | null,
//       ): string | null => {
//         if (accessibleLabel) {
//           return accessibleLabel;
//         }

//         if (elementType === 'image' && el instanceof HTMLImageElement) {
//           const alt = collapse(el.getAttribute('alt'), 120);
//           if (alt) {
//             return alt;
//           }
//           return collapse(el.getAttribute('title'), 120);
//         }

//         if (
//           elementType === 'text-input' ||
//           elementType === 'password-input' ||
//           elementType === 'email-input' ||
//           elementType === 'textarea' ||
//           elementType === 'select'
//         ) {
//           return collapse(el.getAttribute('title'), 120);
//         }

//         if (elementType === 'button') {
//           if (el instanceof HTMLInputElement) {
//             const inputType = (el.getAttribute('type') ?? '').toLowerCase();
//             if (inputType === 'image') {
//               return (
//                 collapse(el.getAttribute('alt'), 120) ??
//                 collapse(el.getAttribute('title'), 120)
//               );
//             }
//             const explicitValue = collapse(el.getAttribute('value'), 120);
//             if (explicitValue) {
//               return explicitValue;
//             }
//             if (inputType === 'submit') {
//               return 'Submit';
//             }
//             if (inputType === 'reset') {
//               return 'Reset';
//             }
//             return collapse(el.getAttribute('title'), 120);
//           }

//           return (
//             visibleText ??
//             getDescendantImgAltOrSvgTitle(el) ??
//             collapse(el.getAttribute('title'), 120)
//           );
//         }

//         if (elementType === 'link') {
//           return (
//             visibleText ??
//             getDescendantImgAltOrSvgTitle(el) ??
//             collapse(el.getAttribute('title'), 120)
//           );
//         }

//         if (elementType === 'heading') {
//           return visibleText ?? collapse(el.getAttribute('title'), 120);
//         }

//         return (
//           collapse(el.getAttribute('title'), 120) ??
//           (elementType === 'nav-landmark' || elementType === 'main-landmark'
//             ? null
//             : visibleText)
//         );
//       };

//       const classifyElement = (el: Element): string | null => {
//         const tag = el.tagName.toLowerCase();
//         const role = (el.getAttribute('role') ?? '').trim().toLowerCase();

//         if (tag === 'button' || role === 'button') {
//           return 'button';
//         }
//         if (tag === 'input') {
//           const rawType = (el.getAttribute('type') ?? 'text').trim().toLowerCase();
//           if (rawType === 'hidden') {
//             return null;
//           }
//           if (rawType === 'button' || rawType === 'submit' || rawType === 'reset' || rawType === 'image') {
//             return 'button';
//           }
//           if (rawType === 'password') {
//             return 'password-input';
//           }
//           if (rawType === 'email') {
//             return 'email-input';
//           }
//           if (
//             rawType === 'text' ||
//             rawType === 'search' ||
//             rawType === 'tel' ||
//             rawType === 'url' ||
//             rawType === 'number' ||
//             rawType === 'date' ||
//             rawType === 'datetime-local' ||
//             rawType === 'month' ||
//             rawType === 'time' ||
//             rawType === 'week' ||
//             !el.hasAttribute('type')
//           ) {
//             return 'text-input';
//           }
//           return null;
//         }
//         if (tag === 'textarea') {
//           return 'textarea';
//         }
//         if (tag === 'select') {
//           return 'select';
//         }
//         if (tag === 'form') {
//           return 'form';
//         }
//         if (tag === 'img') {
//           return 'image';
//         }
//         if (tag === 'a' || role === 'link') {
//           return tag === 'a' && !el.hasAttribute('href') && role !== 'link'
//             ? null
//             : 'link';
//         }
//         if (/^h[1-6]$/.test(tag) || role === 'heading') {
//           return 'heading';
//         }
//         if (tag === 'nav' || role === 'navigation') {
//           return 'nav-landmark';
//         }
//         if (tag === 'main' || role === 'main') {
//           return 'main-landmark';
//         }
//         return null;
//       };

//       const query = [
//         'button',
//         '[role="button"]',
//         'a[href]',
//         '[role="link"]',
//         'input',
//         'textarea',
//         'select',
//         'form',
//         'img',
//         'h1',
//         'h2',
//         'h3',
//         'h4',
//         'h5',
//         'h6',
//         '[role="heading"]',
//         'nav',
//         '[role="navigation"]',
//         'main',
//         '[role="main"]',
//       ].join(', ');

//       const candidateNodes = Array.from(document.querySelectorAll(query));
//       const seenElements = new Set<Element>();
//       const collected: BrowserExtractedElement[] = [];
//       const linkTargets: Array<{
//         rawHref: string;
//         selector: string | null;
//         elementDescription: string | null;
//         visible: boolean;
//       }> = [];
//       let totalDiscovered = 0;
//       let truncated = false;

//       for (const el of candidateNodes) {
//         if (seenElements.has(el)) {
//           continue;
//         }
//         seenElements.add(el);

//         const elementType = classifyElement(el);
//         if (!elementType) {
//           continue;
//         }

//         const currentCount = counts[elementType] ?? 0;
//         if (currentCount >= maxPerType) {
//           truncated = true;
//           continue;
//         }

//         counts[elementType] = currentCount + 1;
//         totalDiscovered += 1;

//         const tagName = el.tagName.toLowerCase();
//         const visible = isElementVisible(el);
//         const hiddenInDom = isHiddenInDom(el);
//         const enabled = isElementEnabled(el);
//         const selector = buildSafeSelector(el);
//         const accessibleLabel = getAccessibleLabel(el);
//         const visibleText = getNonInputVisibleText(el);
//         const accessibleName = getAccessibleName(
//           el,
//           elementType,
//           accessibleLabel,
//           visibleText,
//         );

//         const inputType =
//           el instanceof HTMLInputElement
//             ? (el.getAttribute('type') ?? 'text').trim().toLowerCase()
//             : null;
//         const placeholder =
//           el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
//             ? collapse(el.getAttribute('placeholder'), 120)
//             : null;

//         const rawHref =
//           elementType === 'link' ? (el.getAttribute('href') ?? '').trim() || null : null;

//         let rawSrc: string | null = null;
//         let alt: string | null = null;
//         let hasAltAttribute: boolean | undefined;
//         let hasSrc: boolean | undefined;
//         let imageComplete: boolean | undefined;
//         let imageNaturalWidth: number | undefined;
//         let isPresentation: boolean | undefined;

//         if (elementType === 'image' && el instanceof HTMLImageElement) {
//           const srcAttr = (el.getAttribute('src') ?? '').trim();
//           const srcsetAttr = (el.getAttribute('srcset') ?? '').trim();
//           rawSrc = srcAttr || null;
//           hasSrc = Boolean(srcAttr || srcsetAttr);
//           hasAltAttribute = el.hasAttribute('alt');
//           alt = hasAltAttribute ? collapse(el.getAttribute('alt'), 200) ?? '' : null;
//           imageComplete = el.complete;
//           imageNaturalWidth = el.naturalWidth;
//           const role = (el.getAttribute('role') ?? '').trim().toLowerCase();
//           isPresentation =
//             role === 'presentation' ||
//             role === 'none' ||
//             el.getAttribute('aria-hidden') === 'true';
//         }

//         let headingLevel: number | null | undefined;
//         if (elementType === 'heading') {
//           const match = /^h([1-6])$/.exec(tagName);
//           if (match) {
//             headingLevel = Number.parseInt(match[1]!, 10);
//           } else {
//             const ariaLevel = Number.parseInt(
//               el.getAttribute('aria-level') ?? '',
//               10,
//             );
//             headingLevel =
//               Number.isInteger(ariaLevel) && ariaLevel >= 1 && ariaLevel <= 6
//                 ? ariaLevel
//                 : 2;
//           }
//         }

//         const elementKey = `${elementType}#${currentCount}`;

//         if (elementType === 'link' && rawHref) {
//           const desc = accessibleName
//             ? `<${tagName}> "${accessibleName}"`
//             : selector ?? `<${tagName}>`;
//           linkTargets.push({
//             rawHref,
//             selector,
//             elementDescription: desc,
//             visible,
//           });
//         }

//         collected.push({
//           elementType: elementType as DiscoveredElementType,
//           tagName,
//           accessibleName,
//           visibleText,
//           inputType,
//           placeholder,
//           accessibleLabel,
//           rawHref,
//           rawSrc,
//           alt,
//           visible,
//           enabled,
//           selector,
//           elementKey,
//           hasAltAttribute,
//           isPresentation,
//           isHiddenInDom: hiddenInDom,
//           hasSrc,
//           imageComplete,
//           imageNaturalWidth,
//           headingLevel,
//         });
//       }

//       const body = document.body;
//       const visibleTextLength = body ? (body.innerText ?? '').trim().length : 0;

//       return {
//         pageTitle: document.title ?? '',
//         visibleTextLength,
//         countsByType: counts as DiscoveredElementCountsByType,
//         totalElementsDiscovered: totalDiscovered,
//         truncated,
//         elements: collected,
//         allLinkTargets: linkTargets,
//       } satisfies BrowserSnapshotPayload;
//     },
//     {
//       maxPerType: maxScanPerType,
//       elementTypes: [...DISCOVERED_ELEMENT_TYPES],
//     },
//   );

//   const sanitizedPageUrl = sanitizeUrlForLog(options.pageUrl);
//   const elements: DiscoveredSnapshotElement[] = raw.elements.map((item) => ({
//     elementType: item.elementType,
//     tagName: item.tagName,
//     accessibleName: truncateText(item.accessibleName, MAX_TEXT_FIELD_LENGTH),
//     visibleText: truncateText(item.visibleText, MAX_TEXT_FIELD_LENGTH),
//     inputType: item.inputType,
//     placeholder: truncateText(item.placeholder, MAX_TEXT_FIELD_LENGTH),
//     accessibleLabel: truncateText(item.accessibleLabel, MAX_TEXT_FIELD_LENGTH),
//     href: sanitizeHrefOrSrc(item.rawHref, options.pageUrl),
//     src: sanitizeHrefOrSrc(item.rawSrc, options.pageUrl),
//     alt:
//       item.alt === null
//         ? null
//         : item.alt === ''
//           ? ''
//           : truncateText(item.alt, MAX_ALT_FIELD_LENGTH),
//     visible: item.visible,
//     enabled: item.enabled,
//     selector: truncateText(item.selector, MAX_SELECTOR_LENGTH),
//     elementKey: item.elementKey,
//     hasAltAttribute: item.hasAltAttribute,
//     isPresentation: item.isPresentation,
//     isHiddenInDom: item.isHiddenInDom,
//     hasSrc: item.hasSrc,
//     imageComplete: item.imageComplete,
//     imageNaturalWidth: item.imageNaturalWidth,
//     headingLevel: item.headingLevel,
//   }));

//   return {
//     pageUrl: sanitizedPageUrl,
//     pageTitle: raw.pageTitle,
//     visibleTextLength: raw.visibleTextLength,
//     countsByType: raw.countsByType,
//     totalElementsDiscovered: raw.totalElementsDiscovered,
//     truncated:
//       raw.truncated || elements.length > options.maxStoredElements,
//     elements,
//     allLinkTargets: raw.allLinkTargets,
//   };
// }

// export function buildDomInventorySummary(
//   snapshot: RawDomSnapshot,
//   linkCheckSummary: LinkCheckSummary,
//   maxStoredElements: number,
// ): DomInventorySummary {
//   const storedElements: DiscoveredDomElement[] = snapshot.elements
//     .slice(0, maxStoredElements)
//     .map((item) => ({
//       elementType: item.elementType,
//       tagName: item.tagName,
//       accessibleName: item.accessibleName,
//       visibleText: item.visibleText,
//       inputType: item.inputType,
//       placeholder: item.placeholder,
//       accessibleLabel: item.accessibleLabel,
//       href: item.href,
//       src: item.src,
//       alt: item.alt,
//       visible: item.visible,
//       enabled: item.enabled,
//       selector: item.selector,
//     }));

//   const truncated =
//     snapshot.truncated || snapshot.elements.length > maxStoredElements;

//   return {
//     status: truncated ? 'partial' : 'completed',
//     skipReason: null,
//     pageUrl: snapshot.pageUrl,
//     totalElementsDiscovered: snapshot.totalElementsDiscovered,
//     storedElementCount: storedElements.length,
//     truncated,
//     countsByType: { ...snapshot.countsByType },
//     linkCheckSummary,
//     elements: storedElements,
//   };
// }



import type { Page } from 'playwright';
import { evaluateInPage } from '../execution/browser-evaluate.js';
import { sanitizeUrlForLog } from '../security/url-security.utils.js';
import {
  DISCOVERED_ELEMENT_TYPES,
  type DiscoveredDomElement,
  type DiscoveredElementCountsByType,
  type DiscoveredElementType,
  type DomInventorySummary,
  type LinkCheckSummary,
} from '../types/contracts.js';

export const DEFAULT_MAX_SCAN_PER_TYPE = 50;
export const MAX_TEXT_FIELD_LENGTH = 120;
export const MAX_ALT_FIELD_LENGTH = 200;
export const MAX_SELECTOR_LENGTH = 240;

export interface DiscoveredSnapshotElement extends DiscoveredDomElement {
  elementKey: string;
  hasAltAttribute?: boolean;
  isPresentation?: boolean;
  isHiddenInDom?: boolean;
  hasSrc?: boolean;
  imageComplete?: boolean;
  imageNaturalWidth?: number;
  headingLevel?: number | null;
}

export interface DiscoveredLinkCandidate {
  rawHref: string;
  selector: string | null;
  elementDescription: string | null;
  visible: boolean;
}

export interface RawDomSnapshot {
  pageUrl: string;
  pageTitle: string;
  documentLanguage?: string | null;
  duplicateIdGroupCount?: number;
  duplicateIdElementCount?: number;
  ariaLabelledByBrokenElementCount?: number;
  ariaDescribedByBrokenElementCount?: number;
  ariaBrokenReferenceCount?: number;
  visibleTextLength: number;
  countsByType: DiscoveredElementCountsByType;
  totalElementsDiscovered: number;
  truncated: boolean;
  elements: DiscoveredSnapshotElement[];
  allLinkTargets: DiscoveredLinkCandidate[];
}

export function createEmptyCountsByType(): DiscoveredElementCountsByType {
  return {
    button: 0,
    link: 0,
    'text-input': 0,
    'password-input': 0,
    'email-input': 0,
    textarea: 0,
    select: 0,
    form: 0,
    image: 0,
    heading: 0,
    'nav-landmark': 0,
    'main-landmark': 0,
  };
}

export function createEmptyLinkCheckSummary(): LinkCheckSummary {
  return {
    totalCandidates: 0,
    checkedCount: 0,
    workingCount: 0,
    brokenCount: 0,
    skippedCount: 0,
  };
}

export function createSkippedDomInventory(
  skipReason: string,
  pageUrl: string | null = null,
): DomInventorySummary {
  return {
    status: 'skipped',
    skipReason,
    pageUrl: pageUrl ? sanitizeUrlForLog(pageUrl) : null,
    totalElementsDiscovered: 0,
    storedElementCount: 0,
    truncated: false,
    countsByType: createEmptyCountsByType(),
    linkCheckSummary: createEmptyLinkCheckSummary(),
    elements: [],
  };
}

function truncateText(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return null;
  }
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLength - 3)}...`;
}

function sanitizeHrefOrSrc(
  rawValue: string | null | undefined,
  basePageUrl: string,
): string | null {
  if (typeof rawValue !== 'string') {
    return null;
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith('#')) {
    return trimmed.length > 200 ? `${trimmed.slice(0, 200)}...` : trimmed;
  }

  const explicitScheme = /^([a-zA-Z][a-zA-Z\d+\-.]*):/.exec(trimmed);
  if (
    explicitScheme &&
    explicitScheme[1]!.toLowerCase() !== 'http' &&
    explicitScheme[1]!.toLowerCase() !== 'https'
  ) {
    return `${explicitScheme[1]!.toLowerCase()}:[REDACTED]`;
  }

  try {
    const resolved = new URL(trimmed, basePageUrl);
    return sanitizeUrlForLog(resolved.toString());
  } catch {
    return sanitizeUrlForLog(trimmed);
  }
}

interface BrowserExtractedElement {
  elementType: DiscoveredElementType;
  tagName: string;
  accessibleName: string | null;
  visibleText: string | null;
  inputType: string | null;
  placeholder: string | null;
  accessibleLabel: string | null;
  rawHref: string | null;
  rawSrc: string | null;
  alt: string | null;
  visible: boolean;
  enabled: boolean;
  selector: string | null;
  elementKey: string;
  hasAltAttribute?: boolean;
  isPresentation?: boolean;
  isHiddenInDom?: boolean;
  hasSrc?: boolean;
  imageComplete?: boolean;
  imageNaturalWidth?: number;
  headingLevel?: number | null;
}

interface BrowserSnapshotPayload {
  pageTitle: string;
  documentLanguage: string | null;
  duplicateIdGroupCount: number;
  duplicateIdElementCount: number;
  ariaLabelledByBrokenElementCount: number;
  ariaDescribedByBrokenElementCount: number;
  ariaBrokenReferenceCount: number;
  visibleTextLength: number;
  countsByType: DiscoveredElementCountsByType;
  totalElementsDiscovered: number;
  truncated: boolean;
  elements: BrowserExtractedElement[];
  allLinkTargets: Array<{
    rawHref: string;
    selector: string | null;
    elementDescription: string | null;
    visible: boolean;
  }>;
}

export async function collectDomSnapshot(
  page: Page,
  options: {
    pageUrl: string;
    maxStoredElements: number;
    maxScanPerType?: number;
  },
): Promise<RawDomSnapshot> {
  const maxScanPerType = options.maxScanPerType ?? DEFAULT_MAX_SCAN_PER_TYPE;

  const raw = await evaluateInPage(
    page,
    ({ maxPerType, elementTypes }) => {
      const counts: Record<string, number> = {};
      for (const t of elementTypes) {
        counts[t] = 0;
      }

      const collapse = (text: string | null | undefined, maxLen: number): string | null => {
        if (typeof text !== 'string') {
          return null;
        }
        const normalized = text.replace(/\s+/g, ' ').trim();
        if (!normalized) {
          return null;
        }
        return normalized.length > maxLen
          ? `${normalized.slice(0, maxLen - 3)}...`
          : normalized;
      };

      const isStableIdentifier = (value: string | null | undefined): boolean => {
        if (!value || value.length === 0 || value.length > 60) {
          return false;
        }
        if (/[\s"'`<>]/.test(value)) {
          return false;
        }
        if (/^:r\d+:$/i.test(value)) {
          return false;
        }
        if (/^(?:ember|mui-|css-|sc-|jss)\d*[a-z0-9_-]*$/i.test(value)) {
          return false;
        }
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value)) {
          return false;
        }
        if (/\d{5,}/.test(value)) {
          return false;
        }
        return true;
      };

      const escapeCssIdent = (val: string): string => {
        if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
          return CSS.escape(val);
        }
        return val.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
      };

      const escapeAttrValue = (val: string): string => {
        return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      };

      const isUniqueSelector = (selector: string): boolean => {
        try {
          return document.querySelectorAll(selector).length === 1;
        } catch {
          return false;
        }
      };

      const buildSafeSelector = (el: Element): string | null => {
        const tag = el.tagName.toLowerCase();

        for (const attr of ['data-testid', 'data-test', 'data-qa']) {
          const val = el.getAttribute(attr)?.trim();
          if (val && isStableIdentifier(val)) {
            const candidate = `[${attr}="${escapeAttrValue(val)}"]`;
            if (isUniqueSelector(candidate)) {
              return candidate;
            }
          }
        }

        if (el.id && isStableIdentifier(el.id)) {
          const candidate = `#${escapeCssIdent(el.id)}`;
          if (isUniqueSelector(candidate)) {
            return candidate;
          }
        }

        const nameAttr = el.getAttribute('name')?.trim();
        if (nameAttr && isStableIdentifier(nameAttr)) {
          const candidate = `${tag}[name="${escapeAttrValue(nameAttr)}"]`;
          if (isUniqueSelector(candidate)) {
            return candidate;
          }
        }

        if (tag === 'a') {
          const hrefAttr = el.getAttribute('href')?.trim();
          if (
            hrefAttr &&
            hrefAttr.length <= 64 &&
            !hrefAttr.includes('?') &&
            !hrefAttr.includes('#') &&
            !/^(?:javascript|data|vbscript|file):/i.test(hrefAttr) &&
            !/@/.test(hrefAttr)
          ) {
            const candidate = `a[href="${escapeAttrValue(hrefAttr)}"]`;
            if (isUniqueSelector(candidate)) {
              return candidate;
            }
          }
        }

        const ariaLabel = el.getAttribute('aria-label')?.trim();
        if (ariaLabel && ariaLabel.length <= 60 && !/[\r\n]/.test(ariaLabel)) {
          const candidate = `${tag}[aria-label="${escapeAttrValue(ariaLabel)}"]`;
          if (isUniqueSelector(candidate)) {
            return candidate;
          }
        }

        if ((tag === 'h1' || tag === 'main') && isUniqueSelector(tag)) {
          return tag;
        }

        const segments: string[] = [];
        let current: Element | null = el;
        for (let depth = 0; depth < 4 && current && current !== document.documentElement; depth += 1) {
          const curTag = current.tagName.toLowerCase();
          if (curTag === 'body') {
            segments.unshift('body');
            break;
          }
          if (current.id && isStableIdentifier(current.id)) {
            segments.unshift(`#${escapeCssIdent(current.id)}`);
            break;
          }

          const parent: Element | null = current.parentElement;
          if (!parent) {
            segments.unshift(curTag);
            break;
          }

          const sameTagSiblings = Array.from(parent.children).filter(
            (child) => child.tagName === current!.tagName,
          );
          if (sameTagSiblings.length > 1) {
            const index = sameTagSiblings.indexOf(current) + 1;
            segments.unshift(`${curTag}:nth-of-type(${index})`);
          } else {
            segments.unshift(curTag);
          }
          current = parent;
        }

        const built = segments.join(' > ');
        if (built && built.length <= 240 && isUniqueSelector(built)) {
          return built;
        }
        return built ? built.slice(0, 240) : null;
      };

      const isHiddenInDom = (el: Element): boolean => {
        if (el instanceof HTMLElement && el.hidden) {
          return true;
        }
        let cursor: Element | null = el;
        while (cursor) {
          if (cursor instanceof HTMLElement && cursor.hidden) {
            return true;
          }
          const style = window.getComputedStyle(cursor);
          if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            style.visibility === 'collapse'
          ) {
            return true;
          }
          cursor = cursor.parentElement;
        }
        return false;
      };

      const isElementVisible = (el: Element): boolean => {
        if (isHiddenInDom(el)) {
          return false;
        }
        const style = window.getComputedStyle(el);
        if (Number.parseFloat(style.opacity) === 0) {
          return false;
        }
        if (typeof (el as Element & { checkVisibility?: (opts?: unknown) => boolean }).checkVisibility === 'function') {
          try {
            if (
              !(el as Element & { checkVisibility: (opts?: unknown) => boolean }).checkVisibility({
                checkOpacity: true,
                checkVisibilityCSS: true,
              })
            ) {
              return false;
            }
          } catch {
            // Fall back to rect check below.
          }
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0 || el.getClientRects().length > 0;
      };

      const isElementEnabled = (el: Element): boolean => {
        if (el.getAttribute('aria-disabled') === 'true') {
          return false;
        }
        if ('disabled' in el && Boolean((el as HTMLInputElement).disabled)) {
          return false;
        }
        if (el.closest('fieldset[disabled]')) {
          return false;
        }
        return true;
      };

      const getAccessibleLabel = (el: Element): string | null => {
        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) {
          const parts = labelledBy
            .trim()
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .filter(Boolean);
          const joined = collapse(parts.join(' '), 120);
          if (joined) {
            return joined;
          }
        }

        const ariaLabel = collapse(el.getAttribute('aria-label'), 120);
        if (ariaLabel) {
          return ariaLabel;
        }

        if (
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement
        ) {
          if (el.labels && el.labels.length > 0) {
            const labelText = Array.from(el.labels)
              .map((lbl) => lbl.textContent ?? '')
              .join(' ');
            const normalized = collapse(labelText, 120);
            if (normalized) {
              return normalized;
            }
          }
          if (el.id) {
            const forLabel = document.querySelector(
              `label[for="${escapeAttrValue(el.id)}"]`,
            );
            const normalized = collapse(forLabel?.textContent, 120);
            if (normalized) {
              return normalized;
            }
          }
          const parentLabel = el.closest('label');
          if (parentLabel) {
            const clone = parentLabel.cloneNode(true) as HTMLElement;
            clone.querySelectorAll('input, textarea, select').forEach((n) => n.remove());
            const normalized = collapse(clone.textContent, 120);
            if (normalized) {
              return normalized;
            }
          }
        }

        return null;
      };

      const getNonInputVisibleText = (el: Element): string | null => {
        if (
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement ||
          el instanceof HTMLFormElement ||
          el instanceof HTMLImageElement
        ) {
          return null;
        }
        const rawText =
          el instanceof HTMLElement ? el.innerText || el.textContent : el.textContent;
        return collapse(rawText, 120);
      };

      const getDescendantImgAltOrSvgTitle = (el: Element): string | null => {
        const imgWithAlt = el.querySelector('img[alt]');
        if (imgWithAlt) {
          const alt = collapse(imgWithAlt.getAttribute('alt'), 120);
          if (alt) {
            return alt;
          }
        }
        const svgLabel = el.querySelector('svg[aria-label]');
        if (svgLabel) {
          const label = collapse(svgLabel.getAttribute('aria-label'), 120);
          if (label) {
            return label;
          }
        }
        const svgTitle = el.querySelector('svg title');
        if (svgTitle) {
          const titleText = collapse(svgTitle.textContent, 120);
          if (titleText) {
            return titleText;
          }
        }
        return null;
      };

      const getAccessibleName = (
        el: Element,
        elementType: string,
        accessibleLabel: string | null,
        visibleText: string | null,
      ): string | null => {
        if (accessibleLabel) {
          return accessibleLabel;
        }

        if (elementType === 'image' && el instanceof HTMLImageElement) {
          const alt = collapse(el.getAttribute('alt'), 120);
          if (alt) {
            return alt;
          }
          return collapse(el.getAttribute('title'), 120);
        }

        if (
          elementType === 'text-input' ||
          elementType === 'password-input' ||
          elementType === 'email-input' ||
          elementType === 'textarea' ||
          elementType === 'select'
        ) {
          return collapse(el.getAttribute('title'), 120);
        }

        if (elementType === 'button') {
          if (el instanceof HTMLInputElement) {
            const inputType = (el.getAttribute('type') ?? '').toLowerCase();
            if (inputType === 'image') {
              return (
                collapse(el.getAttribute('alt'), 120) ??
                collapse(el.getAttribute('title'), 120)
              );
            }
            const explicitValue = collapse(el.getAttribute('value'), 120);
            if (explicitValue) {
              return explicitValue;
            }
            if (inputType === 'submit') {
              return 'Submit';
            }
            if (inputType === 'reset') {
              return 'Reset';
            }
            return collapse(el.getAttribute('title'), 120);
          }

          return (
            visibleText ??
            getDescendantImgAltOrSvgTitle(el) ??
            collapse(el.getAttribute('title'), 120)
          );
        }

        if (elementType === 'link') {
          return (
            visibleText ??
            getDescendantImgAltOrSvgTitle(el) ??
            collapse(el.getAttribute('title'), 120)
          );
        }

        if (elementType === 'heading') {
          return visibleText ?? collapse(el.getAttribute('title'), 120);
        }

        return (
          collapse(el.getAttribute('title'), 120) ??
          (elementType === 'nav-landmark' || elementType === 'main-landmark'
            ? null
            : visibleText)
        );
      };

      const classifyElement = (el: Element): string | null => {
        const tag = el.tagName.toLowerCase();
        const role = (el.getAttribute('role') ?? '').trim().toLowerCase();

        if (tag === 'button' || role === 'button') {
          return 'button';
        }
        if (tag === 'input') {
          const rawType = (el.getAttribute('type') ?? 'text').trim().toLowerCase();
          if (rawType === 'hidden') {
            return null;
          }
          if (rawType === 'button' || rawType === 'submit' || rawType === 'reset' || rawType === 'image') {
            return 'button';
          }
          if (rawType === 'password') {
            return 'password-input';
          }
          if (rawType === 'email') {
            return 'email-input';
          }
          if (
            rawType === 'text' ||
            rawType === 'search' ||
            rawType === 'tel' ||
            rawType === 'url' ||
            rawType === 'number' ||
            rawType === 'date' ||
            rawType === 'datetime-local' ||
            rawType === 'month' ||
            rawType === 'time' ||
            rawType === 'week' ||
            !el.hasAttribute('type')
          ) {
            return 'text-input';
          }
          return null;
        }
        if (tag === 'textarea') {
          return 'textarea';
        }
        if (tag === 'select') {
          return 'select';
        }
        if (tag === 'form') {
          return 'form';
        }
        if (tag === 'img') {
          return 'image';
        }
        if (tag === 'a' || role === 'link') {
          return tag === 'a' && !el.hasAttribute('href') && role !== 'link'
            ? null
            : 'link';
        }
        if (/^h[1-6]$/.test(tag) || role === 'heading') {
          return 'heading';
        }
        if (tag === 'nav' || role === 'navigation') {
          return 'nav-landmark';
        }
        if (tag === 'main' || role === 'main') {
          return 'main-landmark';
        }
        return null;
      };

      const query = [
        'button',
        '[role="button"]',
        'a[href]',
        '[role="link"]',
        'input',
        'textarea',
        'select',
        'form',
        'img',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        '[role="heading"]',
        'nav',
        '[role="navigation"]',
        'main',
        '[role="main"]',
      ].join(', ');

      const candidateNodes = Array.from(document.querySelectorAll(query));
      const seenElements = new Set<Element>();
      const collected: BrowserExtractedElement[] = [];
      const linkTargets: Array<{
        rawHref: string;
        selector: string | null;
        elementDescription: string | null;
        visible: boolean;
      }> = [];
      let totalDiscovered = 0;
      let truncated = false;

      for (const el of candidateNodes) {
        if (seenElements.has(el)) {
          continue;
        }
        seenElements.add(el);

        const elementType = classifyElement(el);
        if (!elementType) {
          continue;
        }

        const currentCount = counts[elementType] ?? 0;
        if (currentCount >= maxPerType) {
          truncated = true;
          continue;
        }

        counts[elementType] = currentCount + 1;
        totalDiscovered += 1;

        const tagName = el.tagName.toLowerCase();
        const visible = isElementVisible(el);
        const hiddenInDom = isHiddenInDom(el);
        const enabled = isElementEnabled(el);
        const selector = buildSafeSelector(el);
        const accessibleLabel = getAccessibleLabel(el);
        const visibleText = getNonInputVisibleText(el);
        const accessibleName = getAccessibleName(
          el,
          elementType,
          accessibleLabel,
          visibleText,
        );

        const inputType =
          el instanceof HTMLInputElement
            ? (el.getAttribute('type') ?? 'text').trim().toLowerCase()
            : null;
        const placeholder =
          el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
            ? collapse(el.getAttribute('placeholder'), 120)
            : null;

        const rawHref =
          elementType === 'link' ? (el.getAttribute('href') ?? '').trim() || null : null;

        let rawSrc: string | null = null;
        let alt: string | null = null;
        let hasAltAttribute: boolean | undefined;
        let hasSrc: boolean | undefined;
        let imageComplete: boolean | undefined;
        let imageNaturalWidth: number | undefined;
        let isPresentation: boolean | undefined;

        if (elementType === 'image' && el instanceof HTMLImageElement) {
          const srcAttr = (el.getAttribute('src') ?? '').trim();
          const srcsetAttr = (el.getAttribute('srcset') ?? '').trim();
          rawSrc = srcAttr || null;
          hasSrc = Boolean(srcAttr || srcsetAttr);
          hasAltAttribute = el.hasAttribute('alt');
          alt = hasAltAttribute ? collapse(el.getAttribute('alt'), 200) ?? '' : null;
          imageComplete = el.complete;
          imageNaturalWidth = el.naturalWidth;
          const role = (el.getAttribute('role') ?? '').trim().toLowerCase();
          isPresentation =
            role === 'presentation' ||
            role === 'none' ||
            el.getAttribute('aria-hidden') === 'true';
        }

        let headingLevel: number | null | undefined;
        if (elementType === 'heading') {
          const match = /^h([1-6])$/.exec(tagName);
          if (match) {
            headingLevel = Number.parseInt(match[1]!, 10);
          } else {
            const ariaLevel = Number.parseInt(
              el.getAttribute('aria-level') ?? '',
              10,
            );
            headingLevel =
              Number.isInteger(ariaLevel) && ariaLevel >= 1 && ariaLevel <= 6
                ? ariaLevel
                : 2;
          }
        }

        const elementKey = `${elementType}#${currentCount}`;

        if (elementType === 'link' && rawHref) {
          const desc = accessibleName
            ? `<${tagName}> "${accessibleName}"`
            : selector ?? `<${tagName}>`;
          linkTargets.push({
            rawHref,
            selector,
            elementDescription: desc,
            visible,
          });
        }

        collected.push({
          elementType: elementType as DiscoveredElementType,
          tagName,
          accessibleName,
          visibleText,
          inputType,
          placeholder,
          accessibleLabel,
          rawHref,
          rawSrc,
          alt,
          visible,
          enabled,
          selector,
          elementKey,
          hasAltAttribute,
          isPresentation,
          isHiddenInDom: hiddenInDom,
          hasSrc,
          imageComplete,
          imageNaturalWidth,
          headingLevel,
        });
      }

      const body = document.body;
      const visibleTextLength = body ? (body.innerText ?? '').trim().length : 0;

      // Count duplicate non-empty HTML IDs across the entire document.
      const idCounts = new Map<string, number>();

      for (const element of Array.from(document.querySelectorAll('[id]'))) {
        const id = element.getAttribute('id');

        if (id) {
          idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
        }
      }

      const duplicateIdCounts = Array.from(idCounts.values()).filter(
        (count) => count > 1,
      );

      const duplicateIdGroupCount = duplicateIdCounts.length;
      const duplicateIdElementCount = duplicateIdCounts.reduce(
        (total, count) => total + count,
        0,
      );

      // Validate ARIA ID references across the entire document.
      // Existing duplicate IDs are handled by the separate duplicate-ID rule.
      const documentIds = new Set(
        Array.from(document.querySelectorAll('[id]'))
          .map((element) => element.getAttribute('id'))
          .filter((id): id is string => Boolean(id)),
      );

      let ariaLabelledByBrokenElementCount = 0;
      let ariaDescribedByBrokenElementCount = 0;
      let ariaBrokenReferenceCount = 0;

      for (const element of Array.from(
        document.querySelectorAll('[aria-labelledby], [aria-describedby]'),
      )) {
        const labelledBy = element.getAttribute('aria-labelledby');
        const describedBy = element.getAttribute('aria-describedby');

        if (labelledBy) {
          const missingIds = labelledBy
            .trim()
            .split(/\s+/)
            .filter((id) => id.length > 0 && !documentIds.has(id));

          if (missingIds.length > 0) {
            ariaLabelledByBrokenElementCount += 1;
            ariaBrokenReferenceCount += missingIds.length;
          }
        }

        if (describedBy) {
          const missingIds = describedBy
            .trim()
            .split(/\s+/)
            .filter((id) => id.length > 0 && !documentIds.has(id));

          if (missingIds.length > 0) {
            ariaDescribedByBrokenElementCount += 1;
            ariaBrokenReferenceCount += missingIds.length;
          }
        }
      }

      return {
        pageTitle: document.title ?? '',
        documentLanguage:
          document.documentElement?.getAttribute('lang')?.trim() || null,
        duplicateIdGroupCount,
        duplicateIdElementCount,
        ariaLabelledByBrokenElementCount,
        ariaDescribedByBrokenElementCount,
        ariaBrokenReferenceCount,
        visibleTextLength,
        countsByType: counts as DiscoveredElementCountsByType,
        totalElementsDiscovered: totalDiscovered,
        truncated,
        elements: collected,
        allLinkTargets: linkTargets,
      } satisfies BrowserSnapshotPayload;
    },
    {
      maxPerType: maxScanPerType,
      elementTypes: [...DISCOVERED_ELEMENT_TYPES],
    },
  );

  const sanitizedPageUrl = sanitizeUrlForLog(options.pageUrl);
  const elements: DiscoveredSnapshotElement[] = raw.elements.map((item) => ({
    elementType: item.elementType,
    tagName: item.tagName,
    accessibleName: truncateText(item.accessibleName, MAX_TEXT_FIELD_LENGTH),
    visibleText: truncateText(item.visibleText, MAX_TEXT_FIELD_LENGTH),
    inputType: item.inputType,
    placeholder: truncateText(item.placeholder, MAX_TEXT_FIELD_LENGTH),
    accessibleLabel: truncateText(item.accessibleLabel, MAX_TEXT_FIELD_LENGTH),
    href: sanitizeHrefOrSrc(item.rawHref, options.pageUrl),
    src: sanitizeHrefOrSrc(item.rawSrc, options.pageUrl),
    alt:
      item.alt === null
        ? null
        : item.alt === ''
          ? ''
          : truncateText(item.alt, MAX_ALT_FIELD_LENGTH),
    visible: item.visible,
    enabled: item.enabled,
    selector: truncateText(item.selector, MAX_SELECTOR_LENGTH),
    elementKey: item.elementKey,
    hasAltAttribute: item.hasAltAttribute,
    isPresentation: item.isPresentation,
    isHiddenInDom: item.isHiddenInDom,
    hasSrc: item.hasSrc,
    imageComplete: item.imageComplete,
    imageNaturalWidth: item.imageNaturalWidth,
    headingLevel: item.headingLevel,
  }));

  return {
    pageUrl: sanitizedPageUrl,
    pageTitle: raw.pageTitle,
    documentLanguage: raw.documentLanguage,
    duplicateIdGroupCount: raw.duplicateIdGroupCount,
    duplicateIdElementCount: raw.duplicateIdElementCount,
    ariaLabelledByBrokenElementCount: raw.ariaLabelledByBrokenElementCount,
    ariaDescribedByBrokenElementCount: raw.ariaDescribedByBrokenElementCount,
    ariaBrokenReferenceCount: raw.ariaBrokenReferenceCount,
    visibleTextLength: raw.visibleTextLength,
    countsByType: raw.countsByType,
    totalElementsDiscovered: raw.totalElementsDiscovered,
    truncated:
      raw.truncated || elements.length > options.maxStoredElements,
    elements,
    allLinkTargets: raw.allLinkTargets,
  };
}

export function buildDomInventorySummary(
  snapshot: RawDomSnapshot,
  linkCheckSummary: LinkCheckSummary,
  maxStoredElements: number,
): DomInventorySummary {
  const storedElements: DiscoveredDomElement[] = snapshot.elements
    .slice(0, maxStoredElements)
    .map((item) => ({
      elementType: item.elementType,
      tagName: item.tagName,
      accessibleName: item.accessibleName,
      visibleText: item.visibleText,
      inputType: item.inputType,
      placeholder: item.placeholder,
      accessibleLabel: item.accessibleLabel,
      href: item.href,
      src: item.src,
      alt: item.alt,
      visible: item.visible,
      enabled: item.enabled,
      selector: item.selector,
    }));

  const truncated =
    snapshot.truncated || snapshot.elements.length > maxStoredElements;

  return {
    status: truncated ? 'partial' : 'completed',
    skipReason: null,
    pageUrl: snapshot.pageUrl,
    totalElementsDiscovered: snapshot.totalElementsDiscovered,
    storedElementCount: storedElements.length,
    truncated,
    countsByType: { ...snapshot.countsByType },
    linkCheckSummary,
    elements: storedElements,
  };
}



