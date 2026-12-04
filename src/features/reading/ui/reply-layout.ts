// Structure only: never inspect text, wrap nodes, or touch host inline styles.
import css from './reply-layout.css';
import options from '../../../platform/settings/reply-layout.json';

const reply = '[data-markdown-text-style="assistant-message"]';
const exclusions = '[data-conversation-print],[data-user-message-bubble],[data-codex-composer-root],' +
  '[data-composer-body],[contenteditable="true"],[role="dialog"],[data-markdown-table],[data-wide-block]';
const heading = /^H([1-6])$/;
const mark = 'data-bc-reply-';
const privateAttrs = ['style','indent','divider','tree','line','narrow','part','depth','end'];
const prose = new Set(['P','UL','OL','BLOCKQUOTE']);
type Key = keyof typeof options;
type ReplySettings = Record<Key, string>;
const keys = Object.keys(options) as Key[];
const defaults = Object.fromEntries(keys.map(key => [key, options[key][0]])) as ReplySettings;
const sectionStyles = new Set(['guides','accent','cards','stepped','numbered']);

function set(node: Element, key: string, value: string | null): void {
  const attr = mark + key;
  if (value === null) node.removeAttribute(attr);
  else if (node.getAttribute(attr) !== value) node.setAttribute(attr, value);
}

function install(): void {
  if (window.__codexReplyLayout) return;
  let prefs = defaults;
  let running = false;
  let raf = 0;
  type Scope = { panel: Element; tagged: Set<Element> };
  const tracked = new Map<Element, Scope>();
  const panels = new Map<Element, Set<Element>>();
  const dirty = new Set<Element>();
  const owners = new WeakMap<Element, Element>();
  const rules = document.createElement('style');
  rules.id = 'better-codex-reply-layout';
  rules.textContent = css;
  const canStyle = (el: Element) => el.isConnected && el.matches(reply) && !el.closest(exclusions)
    ? el.closest('.thread-scroll-container') : null;
  const measure = (el: Element, narrow: boolean) => set(el, 'narrow', narrow ? 'true' : null);
  const sizes = new ResizeObserver(records => {
    for (const row of records) for (const el of panels.get(row.target) ?? []) measure(el, row.contentRect.width < 520);
  });

  function clearBlock(owner: Element, block: Element) {
    if (owners.get(block) !== owner) return;
    owners.delete(block);
    for (const key of ['part','depth','end']) set(block, key, null);
  }

  function detach(el: Element, scope: Scope): void {
    tracked.delete(el);
    const roots = panels.get(scope.panel);
    roots?.delete(el);
    if (!roots?.size) {
      sizes.unobserve(scope.panel);
      panels.delete(scope.panel);
    }
    for (const key of privateAttrs) set(el, key, null);
    for (const child of scope.tagged) clearBlock(el, child);
  }

  function sync(el: Element): void {
    let scope = tracked.get(el);
    const panel = canStyle(el);
    if (scope && scope.panel !== panel) { detach(el, scope); scope = undefined; }
    if (!panel) return;
    if (!scope) {
      scope = { panel, tagged: new Set() };
      tracked.set(el, scope);
      if (!panels.has(panel)) { panels.set(panel, new Set()); sizes.observe(panel); }
      panels.get(panel)!.add(el);
      measure(el, panel.clientWidth < 520);
    }
    set(el,'style',prefs.replyStyle);
    set(el,'indent',prefs.replyIndent);
    set(el,'divider',prefs.replyDivider);
    set(el,'tree',prefs.replyStyle === 'tree' ? prefs.replyTree : null);
    set(el,'line',prefs.replyLine);

    const next = new Set<Element>();
    const decorate = sectionStyles.has(prefs.replyStyle);
    const indent = prefs.replyIndent !== 'native';
    let base = 0, level = 0;
    let last: Element | null = null;
    const end = () => { if (last) set(last, 'end', 'true'); last = null; };
    const tag = (block: Element, kind: string, depth: number) => {
      next.add(block);
      owners.set(block, el);
      set(block, 'part', kind);
      set(block, 'depth', String(depth));
      set(block, 'end', null);
      last = block;
    };
    if (decorate || indent) for (const block of el.children) {
      const match = block.tagName.match(heading);
      if (match && !block.matches(exclusions)) {
        end();
        const depth = Number(match[1]);
        if (!base) base = depth; // A later heading arriving mid-stream must not shift earlier headings.
        level = Math.min(2, Math.max(0, depth - base)) + 1;
        tag(block, 'head', level - 1);
      } else if (level && prose.has(block.tagName) && !block.matches(exclusions) &&
        !block.querySelector(':is(pre,table,[data-markdown-table],[data-wide-block])')) {
        tag(block, 'body', level);
      } else {
        end();
        level = 0; // Unknown/interactive blocks and separators are hard boundaries.
      }
    }
    end();
    for (const block of scope.tagged) if (!next.has(block)) clearBlock(el, block);
    scope.tagged = next;
  }

  const collect = (el: Element) => {
    if (el.matches(reply) || tracked.has(el)) dirty.add(el);
    for (const child of el.querySelectorAll(reply)) dirty.add(child);
  };
  const flush = () => {
    raf = 0;
    for (const el of dirty) sync(el);
    dirty.clear();
  };
  const observer = new MutationObserver(records => {
    for (const row of records) {
      if (!(row.target instanceof Element)) continue;
      const root = row.target.closest(reply);
      if (row.type === 'attributes') { collect(row.target); if (root) dirty.add(root); continue; }
      // Streaming text chunks need no layout rescan; newly mounted structural elements do.
      for (const node of [...row.addedNodes, ...row.removedNodes]) if (node instanceof Element) {
        if (root && (row.target === root || node.matches('pre,table,[data-wide-block]') || node.querySelector('pre,table,[data-wide-block]'))) dirty.add(root);
        collect(node);
      }
    }
    if (dirty.size && !raf) raf = requestAnimationFrame(flush);
  });

  function stop() {
    running = false;
    observer.disconnect();
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    dirty.clear();
    for (const [el, scope] of tracked) detach(el, scope);
    sizes.disconnect();
    rules.remove();
  }
  window.__codexReplyLayout = {
    update(value) {
      const next = Object.fromEntries(keys.map(key => [
        key, options[key].includes(value[key] as string) ? value[key] : defaults[key],
      ])) as ReplySettings;
      if (keys.every(key => next[key] === prefs[key])) return;
      prefs = next;
      if (prefs.replyStyle === 'native' && prefs.replyIndent === 'native' && prefs.replyDivider === 'native') { stop(); return; }
      if (!running) {
        running = true;
        document.head.append(rules);
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-markdown-text-style','contenteditable'] });
        collect(document.body);
      } else for (const root of tracked.keys()) dirty.add(root);
      if (raf) cancelAnimationFrame(raf);
      flush();
    },
    remove() { stop(); delete window.__codexReplyLayout; },
  };
}

install();
