/*
 * Click-to-sort headers for every data table outside the Panel (which has its own sort engine).
 * Click a Created/Date, Spend, CPT, Sales, Budget, Bid... header: first click High→Low (Newest first),
 * second click Low→High. The chosen sort is re-applied automatically whenever the table re-renders.
 */
(function () {
  const SORTABLE_HEADER = /(created|date|time|spend|cpt|cpa|sales|orders?|purchase|budget|bid|roas|ctr|cpm|cpc|impr|clicks|age)/i;
  const SKIP_CONTAINERS = ['#panelTableWrap', '#view-logs'];
  const sortState = new WeakMap(); // table -> { col, dir }

  function cellValue(td, part) {
    if (!td) return { type: 'empty', v: '' };
    if (part != null && part >= 0) {
      const parts = (td.textContent || '').split(/[·|\/]/);
      const seg = (parts[part] || '').trim();
      const m = seg.replace(/[₹,\s]/g, '').match(/-?\d+(\.\d+)?/);
      return m ? { type: 'num', v: parseFloat(m[0]) } : { type: 'empty', v: '' };
    }
    const raw = (td.getAttribute('data-sort') ?? td.textContent ?? '').trim();
    if (!raw || raw === '—' || raw === '-' || raw === '–') return { type: 'empty', v: '' };
    const numText = raw.replace(/[₹,%\s]/g, '').replace(/^Rs\.?/i, '');
    const numMatch = numText.match(/^-?\d+(\.\d+)?/);
    if (numMatch && numMatch[0].length >= Math.min(numText.length, 1) && /^-?\d/.test(numText) && !/^\d{1,2}[\/-]\d{1,2}/.test(raw) && !/^\d{4}-\d{2}-\d{2}/.test(raw)) {
      return { type: 'num', v: parseFloat(numMatch[0]) };
    }
    const t = Date.parse(raw.replace(/,/g, ''));
    if (!Number.isNaN(t) && /\d/.test(raw) && /[a-z]{3}|\d{4}|:/i.test(raw)) return { type: 'num', v: t };
    return { type: 'text', v: raw.toLowerCase() };
  }

  function compare(a, b, dir) {
    if (a.type === 'empty' && b.type === 'empty') return 0;
    if (a.type === 'empty') return 1;   // blanks always last
    if (b.type === 'empty') return -1;
    if (a.type === 'num' && b.type === 'num') return dir === 'desc' ? b.v - a.v : a.v - b.v;
    const r = String(a.v).localeCompare(String(b.v), undefined, { numeric: true });
    return dir === 'desc' ? -r : r;
  }

  function headerCells(table) {
    const head = table.tHead;
    if (!head || !head.rows.length) return [];
    return Array.from(head.rows[head.rows.length - 1].cells);
  }

  function colIndexOf(th) {
    let idx = 0;
    for (const c of th.parentElement.cells) {
      if (c === th) return idx;
      idx += c.colSpan || 1;
    }
    return idx;
  }

  function applySort(table) {
    const st = sortState.get(table);
    if (!st) return;
    const body = table.tBodies[0];
    if (!body) return;
    const headCount = headerCells(table).reduce((n, c) => n + (c.colSpan || 1), 0);
    const rows = Array.from(body.rows);
    // Keep detail rows (e.g. expanded children) glued to the row above them
    const groups = [];
    for (const r of rows) {
      const span = Array.from(r.cells).reduce((n, c) => n + (c.colSpan || 1), 0);
      const isMain = r.cells.length > 1 && span >= headCount - 1 && !r.hasAttribute('data-sort-child');
      if (isMain || !groups.length) groups.push({ main: isMain ? r : null, rows: [r] });
      else groups[groups.length - 1].rows.push(r);
    }
    const sortable = groups.filter(g => g.main);
    const rest = groups.filter(g => !g.main);
    if (sortable.length < 2) return;
    sortable.sort((ga, gb) => compare(cellValue(ga.main.cells[st.col], st.part), cellValue(gb.main.cells[st.col], st.part), st.dir));
    const frag = document.createDocumentFragment();
    st.applying = true;
    [...sortable, ...rest].forEach(g => g.rows.forEach(r => frag.appendChild(r)));
    body.appendChild(frag);
    Promise.resolve().then(() => { st.applying = false; });
  }

  function paintHeaders(table) {
    const st = sortState.get(table);
    for (const th of headerCells(table)) {
      for (const badge of th.querySelectorAll('.st-badge')) {
        const part = badge.dataset.part === '' || badge.dataset.part == null ? null : Number(badge.dataset.part);
        const active = st && colIndexOf(th) === st.col && (st.part ?? null) === part;
        const name = badge.dataset.label || '';
        badge.textContent = `${name}${name ? ' ' : ''}${active ? (st.dir === 'desc' ? '↓' : '↑') : '⇅'}`;
        badge.className = `st-badge ml-1 px-1 rounded text-[10px] normal-case ${active ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-200/70 text-slate-500'}`;
        badge.title = active
          ? (st.dir === 'desc' ? 'Sorted High → Low (Newest first). Click for Low → High.' : 'Sorted Low → High (Oldest first). Click for High → Low.')
          : 'Click to sort High → Low, click again for Low → High';
      }
    }
  }

  function enhance(table) {
    if (!table || table.dataset.stReady) return;
    if (SKIP_CONTAINERS.some(sel => table.closest(sel))) return;
    const ths = headerCells(table);
    if (!ths.length) return;
    let any = false;
    for (const th of ths) {
      const label = (th.textContent || '').trim();
      if (!label || th.querySelector('input,select,button') || !SORTABLE_HEADER.test(label)) continue;
      any = true;
      th.style.userSelect = 'none';
      const segs = label.split('/').map(x => x.trim()).filter(Boolean);
      // Combined header ("Spend / Sales / CPT") → one toggle per metric; otherwise the whole header toggles
      const targets = segs.length > 1
        ? segs.map((seg, i) => ({ part: i, label: seg })).filter(t => SORTABLE_HEADER.test(t.label))
        : [{ part: null, label: '' }];
      for (const t of targets) {
        const badge = document.createElement('span');
        badge.className = 'st-badge';
        badge.dataset.part = t.part == null ? '' : String(t.part);
        badge.dataset.label = t.label;
        badge.style.cursor = 'pointer';
        (segs.length > 1 ? badge : th).addEventListener('click', ev => {
          ev.stopPropagation();
          const col = colIndexOf(th);
          const cur = sortState.get(table);
          const same = cur && cur.col === col && (cur.part ?? null) === t.part;
          const dir = same && cur.dir === 'desc' ? 'asc' : 'desc';
          sortState.set(table, { col, part: t.part, dir });
          paintHeaders(table);
          applySort(table);
        });
        if (segs.length <= 1) th.style.cursor = 'pointer';
        th.appendChild(badge);
      }
    }
    if (!any) return;
    table.dataset.stReady = '1';
    paintHeaders(table);
    // Re-apply after the app re-renders the body
    const body = table.tBodies[0];
    if (body) {
      new MutationObserver(() => {
        const st = sortState.get(table);
        if (!st || st.applying) return;
        clearTimeout(st.timer);
        st.timer = setTimeout(() => applySort(table), 30);
      }).observe(body, { childList: true });
    }
  }

  function scan(root) {
    (root.querySelectorAll ? root.querySelectorAll('table') : []).forEach(t => {
      if (t.dataset.stReady) return;
      enhance(t);
    });
  }

  function start() {
    scan(document);
    // Tables whose header is rendered later (or re-rendered) get enhanced too
    let pending = false;
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      setTimeout(() => {
        pending = false;
        document.querySelectorAll('table').forEach(t => {
          // header re-rendered → badges gone → enhance again
          if (t.dataset.stReady && !t.querySelector('thead .st-badge')) delete t.dataset.stReady;
          if (!t.dataset.stReady) enhance(t);
        });
      }, 250);
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
