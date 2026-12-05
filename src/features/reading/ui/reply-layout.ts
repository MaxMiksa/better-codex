// Structure only: never inspect text, wrap nodes, or touch host inline styles.
import css from './reply-layout.css';
import options from '../../../platform/settings/reply-layout.json';

const reply = '[data-markdown-text-style="assistant-message"]';
const exclusions = '[data-conversation-print],[data-user-message-bubble],[data-codex-composer-root],' +
  '[data-composer-body],[contenteditable="true"],[role="dialog"],[data-markdown-table],[data-wide-block],' +
  '[data-tool-call],[data-tool-result]';
const heading = /^H([1-6])$/;
const mark = 'data-bc-reply-';
const rootAttrs = ['style','indent','divider','tree','line','narrow'];
const nodeAttrs = ['part','depth','position','list','list-depth','row','next','rule'];
const prose = new Set(['P','UL','OL','BLOCKQUOTE','DL']);
const structures = 'h1,h2,h3,h4,h5,h6,ul,ol,li,input,hr,pre,table,[data-markdown-table],[data-wide-block]';
type Key = keyof typeof options;
type ReplySettings = Record<Key, string>;
const keys = Object.keys(options) as Key[];
const defaults = Object.fromEntries(keys.map(key => [key, options[key][0]])) as ReplySettings;
const sectionStyles = new Set(['guides','accent','cards','stepped','numbered']);
const listStyles = new Set(['guides','stepped','tree']);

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
    for (const key of nodeAttrs) set(block, key, null);
  }

  function detach(el: Element, scope: Scope): void {
    tracked.delete(el);
    const roots = panels.get(scope.panel);
    roots?.delete(el);
    if (!roots?.size) {
      sizes.unobserve(scope.panel);
      panels.delete(scope.panel);
    }
    for (const key of rootAttrs) set(el, key, null);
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

    const next = new Map<Element, Record<string, string>>();
    const label = (node: Element, attrs: Record<string, string>) => {
      const previous = next.get(node);
      if (previous) Object.assign(previous, attrs);
      else next.set(node, attrs);
    };
    const scopeSections = sectionStyles.has(prefs.replyStyle) || prefs.replyIndent !== 'native';
    let base = 0, depth: number | null = null;
    let run: Array<{node: Element; part: 'head' | 'body'; depth: number}> = [];
    const closeRun = () => {
      for (const [index, block] of run.entries()) {
        const position = run.length === 1 ? 'single' : index === 0 ? 'first' : index === run.length - 1 ? 'last' : 'middle';
        label(block.node, { part: block.part, depth: String(block.depth), position });
      }
      run = [];
    };
    for (const block of el.children) {
      const rule = block.matches('hr') ? block : block.querySelector(':scope > hr:only-child');
      if (rule && !rule.closest(exclusions)) {
        if (prefs.replyDivider !== 'native') label(rule, { rule: 'true' });
        closeRun();
        depth = null;
        continue;
      }
      if (!scopeSections) continue;
      const match = block.tagName.match(heading);
      if (match && !block.matches(exclusions)) {
        closeRun();
        const level = Number(match[1]);
        if (!base) base = level; // Keep earlier headings stable during streaming.
        depth = Math.min(2, Math.max(0, level - base));
        run.push({ node: block, part: 'head', depth });
      } else if (depth !== null && prose.has(block.tagName) && !block.matches(exclusions) &&
        !block.querySelector(':is(pre,table,[data-markdown-table],[data-wide-block])')) {
        run.push({ node: block, part: 'body', depth });
      } else {
        // Don't put any paint or spacing on protected blocks. Resume the same
        // section's level on the far side, without inventing an extra heading.
        closeRun();
      }
    }
    if (run.length >= 2) {
      const tail = run[run.length - 1];
      const prev = run[run.length - 2];
      if (
        tail.part === 'body' &&
        prev.part === 'body' &&
        tail.node === el.lastElementChild &&
        tail.node.tagName === 'P' &&
        (prev.node.tagName === 'UL' || prev.node.tagName === 'OL')
      ) {
        run.pop();
      }
    }
    closeRun();

    if (listStyles.has(prefs.replyStyle) || prefs.replyIndent !== 'native') {
      const depths = new Map<Element, number>();
      const taskRows = new Set<Element>();
      for (const control of el.querySelectorAll('input[type="checkbox"],[role="checkbox"]')) {
        const item = control.closest('li');
        if (item) taskRows.add(item);
      }
      const clean = (item: Element | undefined): boolean =>
        Boolean(item && !taskRows.has(item) && !item.matches('.task-list-item,[data-task-list-item]'));
      for (const list of el.querySelectorAll('ul,ol')) {
        if (list.closest(reply) !== el || list.closest(exclusions) || list.closest('pre,code,table')) continue;
        const parentList = list.parentElement?.closest('ul,ol');
        const level = (parentList && depths.has(parentList)) ? depths.get(parentList)! + 1 : 0;
        depths.set(list, level);
        const rows = [...list.children].filter(node => node.tagName === 'LI');
        const kind = list.tagName === 'OL' ? 'ol' : 'ul';
        if (!rows.some(clean)) continue;
        label(list, { list: kind, 'list-depth': String(Math.min(level, 2)) });
        for (const [index, item] of rows.entries()) if (clean(item)) {
          label(item, { row: kind, ...(clean(rows[index + 1]) ? { next: 'true' } : {}) });
        }
      }
    }

    for (const [block, attrs] of next) {
      owners.set(block, el);
      for (const key of nodeAttrs) set(block, key, attrs[key] ?? null);
    }
    for (const block of scope.tagged) if (!next.has(block)) clearBlock(el, block);
    scope.tagged = new Set(next.keys());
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
        if (root && (row.target === root || node.matches(structures) || node.querySelector(structures))) dirty.add(root);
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
        observer.observe(document.body, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['data-markdown-text-style','contenteditable','data-markdown-table','data-wide-block','type'] });
        collect(document.body);
      } else for (const root of tracked.keys()) dirty.add(root);
      if (raf) cancelAnimationFrame(raf);
      flush();
    },
    remove() { stop(); delete window.__codexReplyLayout; },
  };
}

install();
