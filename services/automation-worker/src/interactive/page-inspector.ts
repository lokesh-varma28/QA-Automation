import type { Page } from 'playwright';
import { evaluateInPage } from '../execution/browser-evaluate.js';

export interface InspectedFormField {
  selector: string | null;
  tagName: 'input' | 'textarea' | 'select';
  inputType: string | null;
  nameAttr: string | null;
  idAttr: string | null;
  autocomplete: string | null;
  accessibleLabel: string | null;
  placeholder: string | null;
  required: boolean;
  nativeRequired?: boolean;
  willValidate?: boolean;
  visible: boolean;
  enabled: boolean;
  readOnly: boolean;
}

export interface InspectedSubmitControl {
  selector: string | null;
  tagName: 'button' | 'input';
  accessibleName: string | null;
  visible: boolean;
  enabled: boolean;
  formActionRaw: string | null;
  formMethod: string | null;
  formTarget?: string | null;
  formNoValidate: boolean;
}

export interface InspectedForm {
  formIndex: number;
  selector: string | null;
  visible: boolean;
  actionRaw: string | null;
  method: string;
  targetAttr?: string | null;
  enctype: string | null;
  hasNovalidate: boolean;
  hasOnsubmitAttribute: boolean;
  idAttr: string | null;
  nameAttr: string | null;
  classAttr: string | null;
  ariaLabel: string | null;
  dataTestId: string | null;
  headingContext: string | null;
  fields: InspectedFormField[];
  submitControls: InspectedSubmitControl[];
}

export interface InspectedNavigationLink {
  linkIndex: number;
  selector: string | null;
  rawHref: string;
  accessibleName: string | null;
  visible: boolean;
  targetAttr: string | null;
  hasDownloadAttr: boolean;
  relAttr: string | null;
  dataMethodAttr: string | null;
  hasOnclickAttr: boolean;
}

export interface InspectedStandaloneControl {
  controlIndex: number;
  selector: string | null;
  tagName: string;
  accessibleName: string | null;
  idAttr: string | null;
  classAttr: string | null;
  dataTestId: string | null;
  visible: boolean;
  enabled: boolean;
}

export interface InteractivePageInspection {
  forms: InspectedForm[];
  navigationLinks: InspectedNavigationLink[];
  standaloneControls: InspectedStandaloneControl[];
}

const DEFAULT_MAX_INSPECTED_FORMS = 20;
const DEFAULT_MAX_INSPECTED_LINKS = 60;
const DEFAULT_MAX_INSPECTED_CONTROLS = 40;

/**
 * Collects structural metadata about forms, navigation links, and standalone
 * button controls without reading any input `.value` or secret attributes.
 */
export async function inspectInteractivePageElements(
  page: Page,
  options: {
    maxForms?: number;
    maxLinks?: number;
    maxControls?: number;
  } = {},
): Promise<InteractivePageInspection> {
  const maxForms = options.maxForms ?? DEFAULT_MAX_INSPECTED_FORMS;
  const maxLinks = options.maxLinks ?? DEFAULT_MAX_INSPECTED_LINKS;
  const maxControls = options.maxControls ?? DEFAULT_MAX_INSPECTED_CONTROLS;

  return evaluateInPage(
    page,
    ({ maxFormsCount, maxLinksCount, maxControlsCount }) => {
      const collapse = (
        text: string | null | undefined,
        maxLen = 120,
      ): string | null => {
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

      const isStableIdentifier = (
        value: string | null | undefined,
      ): boolean => {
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

      const escapeAttrValue = (val: string): string =>
        val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

      const isUniqueSelector = (selector: string): boolean => {
        try {
          return document.querySelectorAll(selector).length === 1;
        } catch {
          return false;
        }
      };

      const buildUniqueSelector = (el: Element): string | null => {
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
            hrefAttr.length <= 80 &&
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

        const segments: string[] = [];
        let current: Element | null = el;
        while (current && current !== document.documentElement) {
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
        return null;
      };

      const isHiddenInDom = (el: Element): boolean => {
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
        const rect = el.getBoundingClientRect();
        return (
          rect.width > 0 || rect.height > 0 || el.getClientRects().length > 0
        );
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
            clone
              .querySelectorAll('input, textarea, select')
              .forEach((n) => n.remove());
            const normalized = collapse(clone.textContent, 120);
            if (normalized) {
              return normalized;
            }
          }
        }

        return null;
      };

      const formSubmitElements = new Set<Element>();
      const formElements = Array.from(document.querySelectorAll('form')).slice(
        0,
        maxFormsCount,
      );

      const forms: InspectedForm[] = formElements.map((formEl, formIndex) => {
        const seenControls = new Set<Element>();
        const controlCandidates: Element[] = [];
        for (const el of Array.from(formEl.elements)) {
          if (!seenControls.has(el)) {
            seenControls.add(el);
            controlCandidates.push(el);
          }
        }
        // HTMLFormElement.elements historically excludes <input type="image"> submit controls.
        for (const imgSubmit of Array.from(
          formEl.querySelectorAll('input[type="image" i]'),
        )) {
          if (
            imgSubmit instanceof HTMLInputElement &&
            imgSubmit.form === formEl &&
            !seenControls.has(imgSubmit)
          ) {
            seenControls.add(imgSubmit);
            controlCandidates.push(imgSubmit);
          }
        }

        const fields: InspectedFormField[] = [];
        const submitControls: InspectedSubmitControl[] = [];

        for (const control of controlCandidates) {
          if (control instanceof HTMLButtonElement) {
            const btnType = control.type.toLowerCase();
            if (btnType === 'submit') {
              formSubmitElements.add(control);
              submitControls.push({
                selector: buildUniqueSelector(control),
                tagName: 'button',
                accessibleName:
                  collapse(control.getAttribute('aria-label'), 120) ??
                  collapse(control.innerText || control.textContent, 120) ??
                  collapse(control.getAttribute('title'), 120),
                visible: isElementVisible(control),
                enabled: isElementEnabled(control),
                formActionRaw: control.getAttribute('formaction')?.trim() ?? null,
                formMethod:
                  control.getAttribute('formmethod')?.trim().toLowerCase() ??
                  null,
                formTarget:
                  control.getAttribute('formtarget')?.trim().toLowerCase() ??
                  null,
                formNoValidate: control.hasAttribute('formnovalidate'),
              });
            }
            continue;
          }

          if (control instanceof HTMLInputElement) {
            const rawType = (
              control.getAttribute('type') ?? 'text'
            )
              .trim()
              .toLowerCase();
            if (rawType === 'submit' || rawType === 'image') {
              formSubmitElements.add(control);
              submitControls.push({
                selector: buildUniqueSelector(control),
                tagName: 'input',
                accessibleName:
                  collapse(control.getAttribute('aria-label'), 120) ??
                  collapse(control.getAttribute('value'), 120) ??
                  collapse(control.getAttribute('alt'), 120) ??
                  (rawType === 'submit' ? 'Submit' : null),
                visible: isElementVisible(control),
                enabled: isElementEnabled(control),
                formActionRaw: control.getAttribute('formaction')?.trim() ?? null,
                formMethod:
                  control.getAttribute('formmethod')?.trim().toLowerCase() ??
                  null,
                formTarget:
                  control.getAttribute('formtarget')?.trim().toLowerCase() ??
                  null,
                formNoValidate: control.hasAttribute('formnovalidate'),
              });
              continue;
            }
            if (rawType === 'button' || rawType === 'reset') {
              continue;
            }

            // NEVER read control.value to avoid collecting passwords or prefilled values.
            fields.push({
              selector: buildUniqueSelector(control),
              tagName: 'input',
              inputType: rawType,
              nameAttr: collapse(control.getAttribute('name'), 80),
              idAttr: collapse(control.id, 80),
              autocomplete: collapse(control.getAttribute('autocomplete'), 80),
              accessibleLabel: getAccessibleLabel(control),
              placeholder: collapse(control.getAttribute('placeholder'), 120),
              required:
                control.required ||
                control.getAttribute('aria-required') === 'true',
              nativeRequired: control.required,
              willValidate: control.willValidate,
              visible: isElementVisible(control),
              enabled: isElementEnabled(control),
              readOnly: control.readOnly,
            });
            continue;
          }

          if (control instanceof HTMLTextAreaElement) {
            fields.push({
              selector: buildUniqueSelector(control),
              tagName: 'textarea',
              inputType: 'textarea',
              nameAttr: collapse(control.getAttribute('name'), 80),
              idAttr: collapse(control.id, 80),
              autocomplete: collapse(control.getAttribute('autocomplete'), 80),
              accessibleLabel: getAccessibleLabel(control),
              placeholder: collapse(control.getAttribute('placeholder'), 120),
              required:
                control.required ||
                control.getAttribute('aria-required') === 'true',
              nativeRequired: control.required,
              willValidate: control.willValidate,
              visible: isElementVisible(control),
              enabled: isElementEnabled(control),
              readOnly: control.readOnly,
            });
            continue;
          }

          if (control instanceof HTMLSelectElement) {
            fields.push({
              selector: buildUniqueSelector(control),
              tagName: 'select',
              inputType: 'select',
              nameAttr: collapse(control.getAttribute('name'), 80),
              idAttr: collapse(control.id, 80),
              autocomplete: collapse(control.getAttribute('autocomplete'), 80),
              accessibleLabel: getAccessibleLabel(control),
              placeholder: null,
              required:
                control.required ||
                control.getAttribute('aria-required') === 'true',
              nativeRequired: control.required,
              willValidate: control.willValidate,
              visible: isElementVisible(control),
              enabled: isElementEnabled(control),
              readOnly: false,
            });
          }
        }

        const headingEl = formEl.querySelector('h1, h2, h3, h4, legend');

        return {
          formIndex,
          selector: buildUniqueSelector(formEl),
          visible: isElementVisible(formEl),
          actionRaw: formEl.getAttribute('action')?.trim() ?? null,
          method: (formEl.getAttribute('method') ?? 'get').trim().toLowerCase(),
          targetAttr:
            formEl.getAttribute('target')?.trim().toLowerCase() ?? null,
          enctype: formEl.getAttribute('enctype')?.trim().toLowerCase() ?? null,
          hasNovalidate: formEl.hasAttribute('novalidate'),
          hasOnsubmitAttribute: formEl.hasAttribute('onsubmit'),
          idAttr: collapse(formEl.id, 80),
          nameAttr: collapse(formEl.getAttribute('name'), 80),
          classAttr: collapse(formEl.getAttribute('class'), 120),
          ariaLabel: collapse(formEl.getAttribute('aria-label'), 120),
          dataTestId: collapse(formEl.getAttribute('data-testid'), 80),
          headingContext: collapse(headingEl?.textContent, 120),
          fields,
          submitControls,
        };
      });

      const linkNodes = Array.from(document.querySelectorAll('a[href]')).slice(
        0,
        maxLinksCount,
      );
      const navigationLinks: InspectedNavigationLink[] = linkNodes.map(
        (anchor, linkIndex) => {
          const imgAlt = collapse(
            anchor.querySelector('img[alt]')?.getAttribute('alt'),
            120,
          );
          const accessibleName =
            collapse(anchor.getAttribute('aria-label'), 120) ??
            collapse(
              anchor instanceof HTMLElement
                ? anchor.innerText || anchor.textContent
                : anchor.textContent,
              120,
            ) ??
            imgAlt ??
            collapse(anchor.getAttribute('title'), 120);

          return {
            linkIndex,
            selector: buildUniqueSelector(anchor),
            rawHref: (anchor.getAttribute('href') ?? '').trim(),
            accessibleName,
            visible: isElementVisible(anchor),
            targetAttr: anchor.getAttribute('target')?.trim().toLowerCase() ?? null,
            hasDownloadAttr: anchor.hasAttribute('download'),
            relAttr: anchor.getAttribute('rel')?.trim().toLowerCase() ?? null,
            dataMethodAttr:
              anchor.getAttribute('data-method')?.trim().toLowerCase() ?? null,
            hasOnclickAttr: anchor.hasAttribute('onclick'),
          };
        },
      );

      const controlNodes = Array.from(
        document.querySelectorAll('button, [role="button"], input[type="button"]'),
      );
      const standaloneControls: InspectedStandaloneControl[] = [];
      let controlIndex = 0;

      for (const node of controlNodes) {
        if (standaloneControls.length >= maxControlsCount) {
          break;
        }
        if (formSubmitElements.has(node)) {
          continue;
        }
        if (node.closest('a[href]')) {
          continue;
        }
        const visible = isElementVisible(node);
        const enabled = isElementEnabled(node);
        if (!visible || !enabled) {
          continue;
        }

        const accessibleName =
          node instanceof HTMLInputElement
            ? collapse(node.getAttribute('aria-label'), 120) ??
              collapse(node.getAttribute('value'), 120) ??
              collapse(node.getAttribute('title'), 120)
            : collapse(node.getAttribute('aria-label'), 120) ??
              collapse(
                node instanceof HTMLElement
                  ? node.innerText || node.textContent
                  : node.textContent,
                120,
              ) ??
              collapse(node.getAttribute('title'), 120);

        standaloneControls.push({
          controlIndex,
          selector: buildUniqueSelector(node),
          tagName: node.tagName.toLowerCase(),
          accessibleName,
          idAttr: collapse(node.id, 80),
          classAttr: collapse(node.getAttribute('class'), 120),
          dataTestId: collapse(node.getAttribute('data-testid'), 80),
          visible,
          enabled,
        });
        controlIndex += 1;
      }

      return {
        forms,
        navigationLinks,
        standaloneControls,
      };
    },
    {
      maxFormsCount: maxForms,
      maxLinksCount: maxLinks,
      maxControlsCount: maxControls,
    },
  );
}
