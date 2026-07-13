import { EditorView, basicSetup } from 'codemirror'
import { sql, StandardSQL } from '@codemirror/lang-sql'
import { oneDark }           from '@codemirror/theme-one-dark'
import { Compartment }       from '@codemirror/state'
import { keymap }            from '@codemirror/view'

// ── State ──────────────────────────────────────────────────────────
const SESSION_KEY = 'lake-query.session.v1'

let tabs           = [{ label: 'Query 1', doc: defaultSQL(), filePath: null, dirty: false }]
let activeTab      = 0
let tables         = []
let tableFilter    = ''
let lastResult     = null
let sortState      = { col: -1, dir: 1 }
let activeAbort    = null
let suppressDirty  = false
let colWidths      = null   // px per column (row-num + data cols), reset per new result set

function setEditorContent(text) {
  suppressDirty = true
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } })
  suppressDirty = false
}

// ── DOM refs ───────────────────────────────────────────────────────
const runBtn        = document.getElementById('run-btn')
const cancelBtn      = document.getElementById('cancel-btn')
const runKbd         = document.getElementById('run-kbd')
const exportBtn      = document.getElementById('export-btn')
const connDot        = document.getElementById('conn-dot')
const tableList      = document.getElementById('table-list')
const tableCount     = document.getElementById('table-count')
const tableSearch    = document.getElementById('table-search')
const refreshBtn     = document.getElementById('refresh-btn')
const queryTabs      = document.getElementById('query-tabs')
const queryTabsWrap  = document.getElementById('query-tabs-wrap')
const newTabBtn      = document.getElementById('new-tab-btn')
const resultsHead    = document.getElementById('results-head')
const statusEl       = document.getElementById('results-status')
const resultsBody    = document.getElementById('results-body')
const cursorPos      = document.getElementById('cursor-pos')
const selInfo        = document.getElementById('sel-info')
const openBtn        = document.getElementById('open-btn')
const openOverlay    = document.getElementById('open-overlay')
const openList       = document.getElementById('open-list')
const openCancel     = document.getElementById('open-cancel')
const saveBtn        = document.getElementById('save-btn')
const saveAsBtn       = document.getElementById('save-as-btn')
const saveAsOverlay  = document.getElementById('saveas-overlay')
const saveAsInput    = document.getElementById('saveas-input')
const saveAsSuggest  = document.getElementById('saveas-suggestions')
const saveAsCancel   = document.getElementById('saveas-cancel')
const saveAsConfirm  = document.getElementById('saveas-confirm')
const readonlyToggle = document.getElementById('readonly-toggle')

// ── Editor setup ───────────────────────────────────────────────────
const sqlComp = new Compartment()

const editorTheme = EditorView.theme({
  '&'                            : { height: '100%', background: '#0d1117' },
  '.cm-scroller'                 : { overflow: 'auto', fontFamily: "ui-monospace,'Cascadia Code','Source Code Pro',Menlo,Consolas,monospace", fontSize: '13px' },
  '.cm-content'                  : { padding: '10px 0', caretColor: '#388bfd' },
  '.cm-gutters'                  : { background: '#0d1117', border: 'none', borderRight: '1px solid #21262d' },
  '.cm-lineNumbers .cm-gutterElement' : { padding: '0 8px 0 14px', color: '#484f58', minWidth: '40px' },
  '.cm-activeLine'               : { background: 'rgba(56,139,253,.05)' },
  '.cm-activeLineGutter'         : { background: 'rgba(56,139,253,.07)' },
  '.cm-line'                     : { padding: '0 16px 0 0' },
  '.cm-cursor'                   : { borderLeftColor: '#388bfd', borderLeftWidth: '2px' },
  '.cm-selectionBackground'      : { background: 'rgba(56,139,253,.22) !important' },
  '&.cm-focused .cm-selectionBackground': { background: 'rgba(56,139,253,.27) !important' },
  '.cm-foldPlaceholder'          : { background: '#21262d', border: '1px solid #30363d', color: '#8b949e', borderRadius: '3px' },
  '.cm-tooltip'                  : { background: '#161b22', border: '1px solid #30363d', borderRadius: '6px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { background: '#161b22' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { background: '#21262d' },
}, { dark: true })

const runKeymap = keymap.of([
  { key: 'F5', run: () => { runQuery(); return true } },
])

const editor = new EditorView({
  doc: tabs[0].doc,
  extensions: [
    basicSetup,
    oneDark,
    editorTheme,
    runKeymap,
    sqlComp.of(sql({ dialect: StandardSQL })),
    EditorView.updateListener.of(update => {
      if (update.selectionSet || update.docChanged) updateFooter(update.view)
      if (update.docChanged && !suppressDirty) markDirty()
    }),
  ],
  parent: document.getElementById('editor-wrap'),
})

function updateFooter(view) {
  const sel   = view.state.selection.main
  const line  = view.state.doc.lineAt(sel.head)
  const col   = sel.head - line.from + 1
  cursorPos.textContent = `Ln ${line.number}, Col ${col}`
  if (!sel.empty) {
    const chars = sel.to - sel.from
    selInfo.textContent = `${chars} char${chars !== 1 ? 's' : ''} selected`
  } else {
    selInfo.textContent = ''
  }
}

// ── Multi-tab ──────────────────────────────────────────────────────
function renderTabs() {
  const frag = document.createDocumentFragment()
  tabs.forEach((t, i) => {
    const btn = document.createElement('button')
    btn.className = 'tab' + (i === activeTab ? ' active' : '')
    btn.dataset.idx = i

    const label = document.createElement('span')
    label.className = 'tab-label'
    if (t.dirty) {
      const dot = document.createElement('span')
      dot.className = 'tab-dirty-dot'
      label.appendChild(dot)
    }
    label.appendChild(document.createTextNode(t.label))
    btn.appendChild(label)

    const close = document.createElement('span')
    close.className = 'tab-close'
    close.title = 'Close tab'
    close.innerHTML = '<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
    close.addEventListener('click', e => { e.stopPropagation(); closeTab(i) })
    btn.appendChild(close)

    btn.addEventListener('click', () => switchTab(i))
    frag.appendChild(btn)
  })
  queryTabs.innerHTML = ''
  queryTabs.appendChild(frag)
  updateTabScrollFades()
  queryTabs.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest' })
}

function updateTabScrollFades() {
  const { scrollLeft, scrollWidth, clientWidth } = queryTabs
  queryTabsWrap.classList.toggle('scroll-left', scrollLeft > 0)
  queryTabsWrap.classList.toggle('scroll-right', scrollLeft + clientWidth < scrollWidth - 1)
}

function switchTab(i) {
  tabs[activeTab].doc = editor.state.doc.toString()
  activeTab = i
  setEditorContent(tabs[i].doc)
  editor.focus()
  renderTabs()
  saveSession()
}

function addTab() {
  tabs[activeTab].doc = editor.state.doc.toString()
  tabs.push({ label: `Query ${tabs.length + 1}`, doc: defaultSQL(), filePath: null, dirty: false })
  switchTab(tabs.length - 1)
}

function closeTab(i) {
  // Closing a tab only drops it from the open-tabs session — the .sql file
  // (if any) stays on disk until the user deletes it manually from the OS.
  tabs.splice(i, 1)
  if (!tabs.length) tabs.push({ label: 'Query 1', doc: defaultSQL(), filePath: null, dirty: false })
  if (activeTab >= i) activeTab = Math.max(0, activeTab - (activeTab > i ? 1 : 0))
  if (activeTab >= tabs.length) activeTab = tabs.length - 1
  setEditorContent(tabs[activeTab].doc)
  editor.focus()
  renderTabs()
  saveSession()
}

// ── Session persistence (survives page refresh) ─────────────────────
function saveSession() {
  tabs[activeTab].doc = editor.state.doc.toString()
  const snapshot = {
    activeTab,
    tabs: tabs.map(t => ({ label: t.label, filePath: t.filePath, doc: t.filePath ? undefined : t.doc })),
  }
  localStorage.setItem(SESSION_KEY, JSON.stringify(snapshot))
}

async function restoreSession() {
  let snapshot = null
  try { snapshot = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null') } catch { /* ignore */ }
  if (!snapshot || !Array.isArray(snapshot.tabs) || !snapshot.tabs.length) return

  const restored = []
  for (const t of snapshot.tabs) {
    if (t.filePath) {
      try {
        const res = await fetch(`/api/scripts/content?path=${encodeURIComponent(t.filePath)}`)
        if (res.ok) {
          const data = await res.json()
          restored.push({ label: t.label, doc: data.content, filePath: t.filePath, dirty: false })
          continue
        }
      } catch { /* fall through to in-memory doc */ }
    }
    restored.push({ label: t.label, doc: t.doc ?? defaultSQL(), filePath: t.filePath ?? null, dirty: false })
  }

  tabs = restored
  activeTab = Math.min(snapshot.activeTab ?? 0, tabs.length - 1)
  setEditorContent(tabs[activeTab].doc)
  renderTabs()
}

function markDirty() {
  const t = tabs[activeTab]
  if (!t.dirty) { t.dirty = true; renderTabs() }
}

// Attach listeners on initial render
renderTabs()
restoreSession()

// ── Query execution ────────────────────────────────────────────────
function setRunning(running) {
  cancelBtn.disabled   = !running
  runKbd.style.display = running ? 'none' : ''
}

async function stopQuery() {
  if (!activeAbort) return
  activeAbort.abort()
  try { await fetch('/api/cancel', { method: 'POST' }) } catch { /* best-effort */ }
}

async function runQuery() {
  if (activeAbort) return

  const sel     = editor.state.selection.main
  const sqlText = (sel.empty ? editor.state.doc.toString() : editor.state.sliceDoc(sel.from, sel.to)).trim()
  if (!sqlText) return

  await autosaveIfNeeded()

  activeAbort = new AbortController()
  setRunning(true)
  setStatus('run', 'Running…')
  exportBtn.classList.add('hidden')
  lastResult = null
  sortState = { col: -1, dir: 1 }
  resultsBody.innerHTML = `<div class="query-loading"><div class="spinner"></div>Executing…</div>`

  try {
    const res  = await fetch('/api/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: sqlText }),
      signal: activeAbort.signal,
    })
    const data = await res.json()

    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)

    lastResult = data
    colWidths  = null
    renderTable(data)

    const rows  = data.rowCount.toLocaleString()
    const trunc = data.truncated ? ` (limited)` : ''
    setStatus('ok', `${rows} row${data.rowCount !== 1 ? 's' : ''}${trunc} · ${data.elapsed} ms`)

    if (data.rowCount > 0) exportBtn.classList.remove('hidden')
  } catch (err) {
    if (err.name === 'AbortError') {
      resultsBody.innerHTML = ''
      setStatus('', 'Cancelled')
    } else {
      resultsBody.innerHTML = `<div class="query-error">${esc(err.message)}</div>`
      setStatus('err', err.message.split('\n')[0])
    }
  } finally {
    activeAbort = null
    setRunning(false)
  }
}

// ── Script persistence (autosave / save / save as) ──────────────────
async function autosaveIfNeeded() {
  const t = tabs[activeTab]
  if (t.filePath) return

  try {
    const res = await fetch('/api/scripts/autosave', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: editor.state.doc.toString() }),
    })
    if (!res.ok) return
    const data = await res.json()
    t.filePath = data.path
    t.label    = data.path.split('/').pop()
    t.dirty    = false
    renderTabs()
    saveSession()
  } catch { /* best-effort — refresh persistence is not query-critical */ }
}

async function saveCurrentTab() {
  const t = tabs[activeTab]
  t.doc = editor.state.doc.toString()

  if (!t.filePath) {
    openSaveAsModal()
    return
  }

  try {
    const res = await fetch('/api/scripts/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: t.filePath, content: t.doc }),
    })
    if (!res.ok) throw new Error('save failed')
    t.dirty = false
    renderTabs()
    saveSession()
  } catch {
    setStatus('err', 'Failed to save script')
  }
}

function openSaveAsModal() {
  const t = tabs[activeTab]
  saveAsInput.value = t.filePath || `local/lake-query/sql-scripts/${t.label.replace(/[^\w.\-]+/g, '_')}.sql`
  saveAsOverlay.classList.remove('hidden')
  saveAsInput.focus()
  saveAsInput.select()
  fetchSaveAsSuggestions(saveAsInput.value)
}

function closeSaveAsModal() {
  saveAsOverlay.classList.add('hidden')
  saveAsSuggest.innerHTML = ''
}

async function fetchSaveAsSuggestions(prefix) {
  try {
    const res = await fetch(`/api/scripts/suggest?prefix=${encodeURIComponent(prefix)}`)
    if (!res.ok) return
    const items = await res.json()
    saveAsSuggest.innerHTML = ''
    items.forEach(path => {
      const row = document.createElement('div')
      row.className = 'modal-suggestion'
      row.textContent = path
      row.addEventListener('click', () => {
        saveAsInput.value = path
        saveAsInput.focus()
        fetchSaveAsSuggestions(path)
      })
      saveAsSuggest.appendChild(row)
    })
  } catch { /* best-effort */ }
}

async function confirmSaveAs() {
  const t = tabs[activeTab]
  let path = saveAsInput.value.trim()
  if (!path) return
  if (!path.toLowerCase().endsWith('.sql')) path += '.sql'
  t.doc = editor.state.doc.toString()

  try {
    const res = await fetch('/api/scripts/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, content: t.doc }),
    })
    if (!res.ok) throw new Error('save failed')
    const data = await res.json()
    t.filePath = data.path
    t.label    = data.path.split('/').pop()
    t.dirty    = false
    renderTabs()
    saveSession()
    closeSaveAsModal()
  } catch {
    setStatus('err', 'Failed to save script')
  }
}

saveBtn.addEventListener('click', saveCurrentTab)
saveAsBtn.addEventListener('click', openSaveAsModal)
saveAsCancel.addEventListener('click', closeSaveAsModal)
saveAsConfirm.addEventListener('click', confirmSaveAs)
saveAsOverlay.addEventListener('click', e => { if (e.target === saveAsOverlay) closeSaveAsModal() })
saveAsInput.addEventListener('input', () => fetchSaveAsSuggestions(saveAsInput.value))
saveAsInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); confirmSaveAs() }
  if (e.key === 'Escape') { e.preventDefault(); closeSaveAsModal() }
})

// ── Open script ──────────────────────────────────────────────────
async function openOpenModal() {
  openOverlay.classList.remove('hidden')
  openList.innerHTML = '<div class="sidebar-placeholder">Loading…</div>'
  try {
    const res = await fetch('/api/scripts')
    if (!res.ok) throw new Error('failed to list scripts')
    const scripts = await res.json()
    renderOpenList(scripts)
  } catch {
    openList.innerHTML = '<div class="sidebar-placeholder" style="color:var(--red)">Failed to load scripts</div>'
  }
}

function renderOpenList(scripts) {
  openList.innerHTML = ''
  scripts
    .slice()
    .sort((a, b) => b.modified.localeCompare(a.modified))
    .forEach(s => {
      const row = document.createElement('div')
      row.className = 'open-item'
      const name = document.createElement('span')
      name.className = 'open-item-name'
      name.textContent = s.name
      const date = document.createElement('span')
      date.className = 'open-item-date'
      date.textContent = new Date(s.modified).toLocaleString()
      row.appendChild(name)
      row.appendChild(date)
      row.addEventListener('click', () => openScript(s.path, s.name))
      openList.appendChild(row)
    })
}

function closeOpenModal() {
  openOverlay.classList.add('hidden')
}

async function openScript(path, name) {
  const existingIdx = tabs.findIndex(t => t.filePath === path)
  if (existingIdx >= 0) {
    closeOpenModal()
    switchTab(existingIdx)
    return
  }

  try {
    const res = await fetch(`/api/scripts/content?path=${encodeURIComponent(path)}`)
    if (!res.ok) throw new Error('failed to read script')
    const data = await res.json()

    tabs[activeTab].doc = editor.state.doc.toString()
    tabs.push({ label: name, doc: data.content, filePath: path, dirty: false })
    activeTab = tabs.length - 1
    setEditorContent(data.content)
    editor.focus()
    renderTabs()
    saveSession()
    closeOpenModal()
  } catch {
    setStatus('err', 'Failed to open script')
  }
}

openBtn.addEventListener('click', openOpenModal)
openCancel.addEventListener('click', closeOpenModal)
openOverlay.addEventListener('click', e => { if (e.target === openOverlay) closeOpenModal() })

// ── Table rendering ────────────────────────────────────────────────
const ROW_NUM_WIDTH = 44
const MIN_COL_WIDTH = 80
const DEFAULT_COL_WIDTH = 160

function renderTable(data) {
  if (!data.rows.length) {
    resultsBody.innerHTML = '<div class="no-rows">Query returned no rows</div>'
    return
  }

  const sorted = sortState.col >= 0 ? applySort(data.rows) : data.rows

  if (!colWidths || colWidths.length !== data.columns.length + 1) {
    colWidths = [ROW_NUM_WIDTH, ...data.columns.map(() => DEFAULT_COL_WIDTH)]
  }

  const wrap  = document.createElement('div')

  if (data.truncated) {
    const banner = document.createElement('div')
    banner.className = 'trunc-banner'
    banner.textContent = `Results limited to ${data.rowCount.toLocaleString()} rows. Add LIMIT to your query for more control.`
    wrap.appendChild(banner)
  }

  const tableEl = document.createElement('table')
  tableEl.className = 'res-table'

  // colgroup — drives actual column widths (table-layout: fixed)
  const colgroup = document.createElement('colgroup')
  colWidths.forEach(w => {
    const col = document.createElement('col')
    col.style.width = `${w}px`
    colgroup.appendChild(col)
  })
  tableEl.appendChild(colgroup)

  // thead
  const thead = tableEl.createTHead()
  const hr    = thead.insertRow()
  const thNum = document.createElement('th')
  thNum.className = 'row-num'
  thNum.textContent = '#'
  hr.appendChild(thNum)

  data.columns.forEach((col, ci) => {
    const th = document.createElement('th')
    th.textContent = col
    if (ci === sortState.col) th.className = sortState.dir === 1 ? 'sorted-asc' : 'sorted-desc'
    th.addEventListener('click', () => {
      if (sortState.col === ci) sortState.dir *= -1
      else { sortState.col = ci; sortState.dir = 1 }
      renderTable(lastResult)
    })

    const handle = document.createElement('span')
    handle.className = 'col-resize-handle'
    handle.addEventListener('mousedown', e => startColResize(e, ci + 1, colgroup))
    handle.addEventListener('click', e => e.stopPropagation())
    handle.addEventListener('dblclick', e => e.stopPropagation())
    th.appendChild(handle)

    hr.appendChild(th)
  })

  // tbody
  const tbody = tableEl.createTBody()
  sorted.forEach((row, ri) => {
    const tr   = tbody.insertRow()
    const tdN  = tr.insertCell()
    tdN.className   = 'row-num'
    tdN.textContent = (ri + 1).toLocaleString()

    row.forEach(val => {
      const td = tr.insertCell()
      const [cls, txt] = fmtCell(val)
      td.className    = cls
      td.textContent  = txt
      td.title        = txt   // tooltip for truncated values
    })
  })

  tableEl.appendChild(tbody)
  wrap.appendChild(tableEl)
  resultsBody.innerHTML = ''
  resultsBody.appendChild(wrap)
}

// "Steal from neighbor" column resize: dragging handle i grows col i and
// shrinks col i+1 (or the nearest column with room) by the same amount, so
// the table's total width never changes.
function startColResize(e, colIndex, colgroup) {
  e.preventDefault()
  e.stopPropagation()
  const cols = colgroup.querySelectorAll('col')
  if (colIndex >= cols.length - 1) return // last column has no neighbor to steal from

  const handle  = e.target
  const startX  = e.clientX
  const startW  = colWidths[colIndex]
  const neighborIdx = colIndex + 1
  const startNeighborW = colWidths[neighborIdx]

  handle.classList.add('dragging')
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'

  function onMove(ev) {
    const delta = ev.clientX - startX
    const newW  = Math.max(MIN_COL_WIDTH, startW + delta)
    const appliedDelta = newW - startW
    const newNeighborW = Math.max(MIN_COL_WIDTH, startNeighborW - appliedDelta)

    colWidths[colIndex]    = newW
    colWidths[neighborIdx] = newNeighborW
    cols[colIndex].style.width    = `${newW}px`
    cols[neighborIdx].style.width = `${newNeighborW}px`
  }

  function onUp() {
    handle.classList.remove('dragging')
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    document.removeEventListener('mousemove', onMove)
    document.removeEventListener('mouseup', onUp)
  }

  document.addEventListener('mousemove', onMove)
  document.addEventListener('mouseup', onUp)
}

function fmtCell(val) {
  if (val === null)           return ['v-null', 'NULL']
  if (typeof val === 'boolean') return ['v-bool', val ? 'true' : 'false']
  if (typeof val === 'number') return ['v-num',  String(val)]
  if (typeof val === 'string') {
    // ISO date / datetime pattern
    if (/^\d{4}-\d{2}-\d{2}(T|$)/.test(val)) return ['v-date', val]
    return ['v-str', val]
  }
  return ['v-str', String(val)]
}

function applySort(rows) {
  const { col, dir } = sortState
  return [...rows].sort((a, b) => {
    const av = a[col], bv = b[col]
    if (av === null && bv === null) return 0
    if (av === null) return 1
    if (bv === null) return -1
    return av < bv ? -dir : av > bv ? dir : 0
  })
}

// ── Table browser ──────────────────────────────────────────────────
async function loadTables({ rescan = false } = {}) {
  try {
    if (rescan) {
      tableList.innerHTML = '<div class="sidebar-placeholder">Rescanning lake…</div>'
      const reloadRes = await fetch('/api/reload', { method: 'POST' })
      if (!reloadRes.ok) throw new Error('rescan failed')
    }

    const res = await fetch('/api/tables')
    if (!res.ok) throw new Error('fetch failed')
    tables  = await res.json()
    connDot.className = 'conn-dot ok'
    connDot.title     = 'Connected'
    renderTableList()

    // Rebuild sql autocomplete with real schema
    const schema = {}
    tables.forEach(t => { schema[t.name] = t.columns.map(c => c.name) })
    editor.dispatch({
      effects: sqlComp.reconfigure(sql({ dialect: StandardSQL, schema }))
    })
  } catch {
    connDot.className = 'conn-dot error'
    connDot.title     = 'Connection error'
    tableCount.textContent = ''
    tableList.innerHTML = '<div class="sidebar-placeholder" style="color:var(--red)">Failed to load</div>'
  }
}

function renderTableList() {
  tableList.innerHTML = ''

  const needle  = tableFilter.trim().toLowerCase()
  const visible = needle ? tables.filter(t => t.name.toLowerCase().includes(needle)) : tables

  tableCount.textContent = tables.length ? visible.length.toLocaleString() : ''

  if (!tables.length) {
    tableList.innerHTML = '<div class="sidebar-placeholder">No catalogued tables found</div>'
    return
  }
  if (!visible.length) {
    tableList.innerHTML = '<div class="sidebar-placeholder">No tables match your filter</div>'
    return
  }

  visible.forEach(tbl => {
    const item = document.createElement('div')
    item.className = 'tbl-item'

    const nameRow = document.createElement('div')
    nameRow.className = 'tbl-name'
    nameRow.title = tbl.description || tbl.name
    nameRow.innerHTML = `
      <svg class="tbl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <rect x="3" y="3" width="18" height="18" rx="1.5"/>
        <path d="M3 9h18M3 15h18M9 3v18"/>
      </svg>
      <span>${esc(tbl.name)}</span>
      <svg class="tbl-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <polyline points="9 18 15 12 9 6"/>
      </svg>`

    const colList = document.createElement('div')
    colList.className = 'tbl-cols'

    tbl.columns.forEach(col => {
      const row = document.createElement('div')
      row.className = 'col-row'
      row.innerHTML = `<span>${esc(col.name)}</span><span class="col-type">${esc(col.type)}</span>`
      row.addEventListener('click', () => insertAtCursor(col.name))
      colList.appendChild(row)
    })

    // single-click: toggle columns
    nameRow.addEventListener('click', () => {
      const open = nameRow.classList.toggle('open')
      colList.classList.toggle('show', open)
    })

    // double-click: insert table name at cursor
    nameRow.addEventListener('dblclick', e => {
      e.preventDefault()
      insertAtCursor(tbl.name)
    })

    item.appendChild(nameRow)
    item.appendChild(colList)
    tableList.appendChild(item)
  })
}

function insertAtCursor(text) {
  const pos = editor.state.selection.main.head
  editor.dispatch({ changes: { from: pos, to: pos, insert: text } })
  editor.focus()
}

// ── Resize: sidebar ────────────────────────────────────────────────
;(function sidebarResize() {
  const drag    = document.getElementById('sidebar-drag')
  const sidebar = document.getElementById('sidebar')
  let active = false, startX, startW

  drag.addEventListener('mousedown', e => {
    active = true; startX = e.clientX; startW = sidebar.offsetWidth
    drag.classList.add('dragging')
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  })
  document.addEventListener('mousemove', e => {
    if (!active) return
    sidebar.style.width = Math.max(120, Math.min(360, startW + e.clientX - startX)) + 'px'
  })
  document.addEventListener('mouseup', () => {
    if (!active) return
    active = false
    drag.classList.remove('dragging')
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  })
})()

// ── Resize: editor / results pane ─────────────────────────────────
;(function paneResize() {
  const drag        = document.getElementById('pane-drag')
  const editorPane  = document.getElementById('editor-pane')
  const workspace   = document.getElementById('workspace')
  let active = false, startY, startH

  drag.addEventListener('mousedown', e => {
    active = true; startY = e.clientY; startH = editorPane.offsetHeight
    drag.classList.add('dragging')
    document.body.style.cursor = 'ns-resize'
    document.body.style.userSelect = 'none'
  })
  document.addEventListener('mousemove', e => {
    if (!active) return
    const total  = workspace.offsetHeight - drag.offsetHeight
    const newH   = Math.max(80, Math.min(total - 60, startH + e.clientY - startY))
    editorPane.style.height = newH + 'px'
  })
  document.addEventListener('mouseup', () => {
    if (!active) return
    active = false
    drag.classList.remove('dragging')
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
  })
})()

// ── Export CSV ────────────────────────────────────────────────────
exportBtn.addEventListener('click', () => {
  if (!lastResult) return
  const { columns, rows } = lastResult
  const csvRows = [columns, ...rows].map(row =>
    row.map(v => {
      if (v === null) return ''
      const s = String(v)
      return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"` : s
    }).join(',')
  )
  const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' })
  const a    = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: 'query-results.csv',
  })
  a.click()
  URL.revokeObjectURL(a.href)
})

// ── Read-only guardrail ─────────────────────────────────────────────
function renderReadOnlyState(enabled) {
  readonlyToggle.classList.toggle('on', enabled)
  readonlyToggle.title = enabled
    ? 'Read-only is ON — only SELECT / DESCRIBE / SHOW / EXPLAIN are allowed. Click to turn off.'
    : 'Read-only is OFF — arbitrary SQL (including DROP/DELETE/writes) is allowed. Click to turn on.'
}

async function loadReadOnlyState() {
  try {
    const res = await fetch('/api/readonly')
    if (!res.ok) throw new Error('failed to load read-only state')
    const data = await res.json()
    renderReadOnlyState(data.enabled)
  } catch {
    // Fail-safe: assume read-only if the state can't be confirmed.
    renderReadOnlyState(true)
  }
}

async function toggleReadOnly() {
  const turningOff = readonlyToggle.classList.contains('on')
  if (turningOff) {
    const confirmed = confirm(
      'Turn OFF Read-only?\n\nThis allows arbitrary SQL against the lake, including ' +
      'statements that can modify or destroy tables (DROP, DELETE, COPY, etc.).'
    )
    if (!confirmed) return
  }

  try {
    const res = await fetch('/api/readonly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !turningOff }),
    })
    if (!res.ok) throw new Error('failed to update read-only state')
    const data = await res.json()
    renderReadOnlyState(data.enabled)
  } catch {
    setStatus('err', 'Failed to update read-only setting')
  }
}

// ── Helpers ───────────────────────────────────────────────────────
function setStatus(cls, msg) {
  statusEl.className  = cls
  statusEl.textContent = msg
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function defaultSQL() {
  return `-- Enter your SQL here. Ctrl+Enter or ⌘Enter to run.\n\nSELECT *\nFROM example\nLIMIT 100\n`
}

// ── Global keyboard ───────────────────────────────────────────────
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    runQuery()
  }
  if (e.key === 'Escape' && activeAbort) {
    e.preventDefault()
    stopQuery()
  }
  if (e.key === 'Escape' && !saveAsOverlay.classList.contains('hidden')) {
    e.preventDefault()
    closeSaveAsModal()
  }
  if (e.key === 'Escape' && !openOverlay.classList.contains('hidden')) {
    e.preventDefault()
    closeOpenModal()
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    if (e.shiftKey) openSaveAsModal()
    else saveCurrentTab()
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    openOpenModal()
  }
})

window.addEventListener('beforeunload', saveSession)

// ── Wire buttons ─────────────────────────────────────────────────
runBtn.addEventListener('click', runQuery)
cancelBtn.addEventListener('click', stopQuery)
newTabBtn.addEventListener('click', addTab)
queryTabs.addEventListener('scroll', updateTabScrollFades)
window.addEventListener('resize', updateTabScrollFades)
refreshBtn.addEventListener('click', () => loadTables({ rescan: true }))
tableSearch.addEventListener('input', () => {
  tableFilter = tableSearch.value
  renderTableList()
})
readonlyToggle.addEventListener('click', toggleReadOnly)

// ── Init ─────────────────────────────────────────────────────────
loadTables()
loadReadOnlyState()
editor.focus()
