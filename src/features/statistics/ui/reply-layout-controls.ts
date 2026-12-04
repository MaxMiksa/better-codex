import options from '../../../platform/settings/reply-layout.json';

export const replyKeys = Object.keys(options) as (keyof typeof options)[];
export type ReplyPreferences = Record<(typeof replyKeys)[number], string>;
export const replyDefaults = Object.fromEntries(replyKeys.map(key => [key, options[key][0]])) as ReplyPreferences;
const lineStyles = new Set(['guides', 'accent', 'tree', 'numbered']);
const iconPaths = [
  'M3 5h1m4 0h12M3 12h1m4 0h12M3 19h1m4 0h12',
  'M4 3v18M9 5h11M9 12h8M9 19h11',
  'M4 4v16m6-14h10m-10 6h7m-7 6h10',
  'M4 4h16v6H4zM4 14h16v6H4z',
  'M4 4h15M6 4v13a2 2 0 0 0 2 2h4m-6-7h7m3 7h4',
  'M4 5h1m3 0h12M8 12h1m3 0h8m-8 7h1m3 0h4',
  'M3 5l2-1v5M3 13h3v2l-3 4h3M10 6h10m-10 7h10m-10 6h10',
];

export function normalizeReplyPreferences(value: Partial<Record<keyof ReplyPreferences, unknown>> | undefined, fallback = replyDefaults): ReplyPreferences {
  return Object.fromEntries(replyKeys.map(key => [
    key, options[key].includes(value?.[key] as string) ? value![key] : fallback[key],
  ])) as ReplyPreferences;
}

const copy = (key: string, tag = 'span') => `<${tag} data-reply-copy="${key}"></${tag}>`;
const segments = (key: 'replyIndent' | 'replyDivider' | 'replyLine') =>
  `<div class="reply-setting"><span id="${key}-label" data-reply-copy="${key}"></span>
    <div class="ui-toggle-group reply-segments" role="radiogroup" aria-labelledby="${key}-label">
      ${(key === 'replyLine' ? ['thin', 'normal', 'bold'] : options[key]).map(value =>
        `<label class="ui-toggle-group-item"><input type="radio" name="${key}" value="${value}">${copy(`${key}.${value}`)}</label>`).join('')}
    </div></div>`;

export const replyLayoutMarkup = (chevron: string) => `
  <div class="table-group reply-layout">
    <button class="table-toggle reply-disclosure" id="reply-layout-toggle" type="button" aria-expanded="false" aria-controls="reply-layout-options">
      ${copy('replyLayout')}<span id="reply-layout-current"></span>${chevron}
    </button>
    <div id="reply-layout-options" class="table-panel" data-open="false" aria-hidden="true" inert>
      <div class="table-panel-body reply-layout-body">
        <h3 data-reply-copy="replyDensity"></h3>
        ${segments('replyIndent')}
        ${segments('replyDivider')}
        <div class="separator" role="separator"></div>
        <h3 id="reply-style-label" data-reply-copy="replyStyles"></h3>
        <div class="reply-style-grid" role="radiogroup" aria-labelledby="reply-style-label">
          ${options.replyStyle.map((style, index) => `<label class="reply-style-option">
            <input type="radio" name="replyStyle" value="${style}">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${iconPaths[index]}"/></svg>${copy(`replyStyle.${style}`)}
          </label>`).join('')}
        </div>
        <div id="reply-tree-row" class="reply-setting" hidden>
          <label for="reply-tree" data-reply-copy="replyTree"></label>
          <select id="reply-tree" name="replyTree">${options.replyTree.map(value =>
            `<option value="${value}" data-reply-copy="replyTree.${value}"></option>`).join('')}</select>
        </div>
        <div id="reply-line-row" hidden>${segments('replyLine')}</div>
        <button id="reply-reset" class="reply-reset" type="button" data-reply-copy="replyReset"></button>
      </div>
    </div>
  </div>`;

export function bindReplyLayout(
  root: ShadowRoot, t: (key: string) => string, change: (value: Partial<ReplyPreferences>) => void,
  disclose: (button: HTMLElement, child: HTMLElement, expanded: boolean) => void, relayout: () => void,
) {
  const container = root.querySelector<HTMLElement>('.reply-layout')!;
  const button = container.querySelector<HTMLButtonElement>('#reply-layout-toggle')!;
  const body = container.querySelector<HTMLElement>('#reply-layout-options')!;
  const current = container.querySelector<HTMLElement>('#reply-layout-current')!;
  const tree = container.querySelector<HTMLElement>('#reply-tree-row')!;
  const line = container.querySelector<HTMLElement>('#reply-line-row')!;
  const reset = container.querySelector<HTMLButtonElement>('#reply-reset')!;
  const copyNodes = [...container.querySelectorAll<HTMLElement>('[data-reply-copy]')];
  const inputs = [...body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select')];
  let state = replyDefaults;
  let summary = '';
  button.addEventListener('click', () => {
    disclose(button, body, button.getAttribute('aria-expanded') !== 'true');
    relayout();
  });
  body.addEventListener('change', event => {
    const input = event.target as (typeof inputs)[number];
    const name = input.name as keyof ReplyPreferences;
    if (replyKeys.includes(name) && options[name].includes(input.value) && state[name] !== input.value) {
      change({ [name]: input.value });
      relayout();
    }
  });
  reset.addEventListener('click', () => {
    change(Object.fromEntries(replyKeys.filter(key => state[key] !== replyDefaults[key]).map(key => [key, replyDefaults[key]])));
    relayout();
  });
  function render(value: ReplyPreferences) {
    state = value;
    const next = t(`replyStyle.${value.replyStyle}`);
    if (summary !== next) current.textContent = summary = next;
    for (const input of inputs) {
      if (input instanceof HTMLInputElement) input.checked = value[input.name as keyof ReplyPreferences] === input.value;
      else input.value = value[input.name as keyof ReplyPreferences];
    }
    tree.hidden = value.replyStyle !== 'tree';
    line.hidden = !lineStyles.has(value.replyStyle);
    reset.disabled = replyKeys.every(key => value[key] === replyDefaults[key]);
  }
  return {
    render,
    localize() {
      for (const node of copyNodes) node.textContent = t(node.dataset.replyCopy!);
      render(state);
    },
  };
}
