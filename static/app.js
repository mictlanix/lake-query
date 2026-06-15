import { EditorView, basicSetup } from 'codemirror'
import { sql, StandardSQL } from '@codemirror/lang-sql'
import { oneDark }           from '@codemirror/theme-one-dark'
import { Compartment }       from '@codemirror/state'
import { keymap }            from '@codemirror/view'

// ── State ──────────────────────────────────────────────────────────
const tabs = [{ label: 'Query 1', doc: defaultSQL() }]
let activeTab   = 0
let tables      = []
let lastResult  = null
let sortState   = { col: -1, dir: 1 }

// ── DOM refs ───────────────────────────────────────────────────────
const runBtn      = document.getElementById('run-btn')
const exportBtn   = document.getElementById('export-btn')
const connDot     = document.getElementById('conn-dot')
const tableList   = document.getElementById('table-list')
const refreshBtn  = document.getElementById('refresh-btn')
const queryTabs   = document.getElementById('query-tabs')
const newTabBtn   = document.getElementById('new-tab-btn')
const resultsHead = document.getElementById('results-head')
const statusEl    = document.getElementById('results-status')
const resultsBody = document.getElementById('results-body')
const cursorPos   = document.getElementById('cursor-pos')
const selInfo     = document.getElementById('sel-info')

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
    btn.textContent = t.label
    btn.addEventListener('click', () => switchTab(i))
    frag.appendChild(btn)
  })
  frag.appendChild(newTabBtn)
  queryTabs.innerHTML = ''
  queryTabs.appendChild(frag)
  // re-attach new-tab listener (was detached by innerHTML clear)
  document.getElementById('new-tab-btn')?.addEventListener('click', addTab)
}

function switchTab(i) {
  tabs[activeTab].doc = editor.state.doc.toString()
  activeTab = i
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: tabs[i].doc } })
  editor.focus()
  renderTabs()
}

function addTab() {
  tabs[activeTab].doc = editor.state.doc.toString()
  tabs.push({ label: `Query ${tabs.length + 1}`, doc: defaultSQL() })
  switchTab(tabs.length - 1)
}

// Attach listeners on initial render
renderTabs()

// ── Query execution ────────────────────────────────────────────────
async function runQuery() {
  const sqlText = editor.state.doc.toString().trim()
  if (!sqlText) return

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
    })
    const data = await res.json()

    if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)

    lastResult = data
    renderTable(data)

    const rows  = data.rowCount.toLocaleString()
    const trunc = data.truncated ? ` (limited)` : ''
    setStatus('ok', `${rows} row${data.rowCount !== 1 ? 's' : ''}${trunc} · ${data.elapsed} ms`)

    if (data.rowCount > 0) exportBtn.classList.remove('hidden')
  } catch (err) {
    resultsBody.innerHTML = `<div class="query-error">${esc(err.message)}</div>`
    setStatus('err', err.message.split('\n')[0])
  }
}

// ── Table rendering ────────────────────────────────────────────────
function renderTable(data) {
  if (!data.rows.length) {
    resultsBody.innerHTML = '<div class="no-rows">Query returned no rows</div>'
    return
  }

  const sorted = sortState.col >= 0 ? applySort(data.rows) : data.rows

  const wrap  = document.createElement('div')

  if (data.truncated) {
    const banner = document.createElement('div')
    banner.className = 'trunc-banner'
    banner.textContent = `Results limited to ${data.rowCount.toLocaleString()} rows. Add LIMIT to your query for more control.`
    wrap.appendChild(banner)
  }

  const tableEl = document.createElement('table')
  tableEl.className = 'res-table'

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
async function loadTables() {
  try {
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
    tableList.innerHTML = '<div class="sidebar-placeholder" style="color:var(--red)">Failed to load</div>'
  }
}

function renderTableList() {
  tableList.innerHTML = ''
  if (!tables.length) {
    tableList.innerHTML = '<div class="sidebar-placeholder">No tables in config</div>'
    return
  }

  tables.forEach(tbl => {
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

    // double-click: paste SELECT * FROM <table>
    nameRow.addEventListener('dblclick', e => {
      e.preventDefault()
      replaceEditorContent(`SELECT *\nFROM ${tbl.name}\nLIMIT 100`)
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

function replaceEditorContent(text) {
  editor.dispatch({
    changes: { from: 0, to: editor.state.doc.length, insert: text },
    selection: { anchor: text.length },
  })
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
})

// ── Wire buttons ─────────────────────────────────────────────────
runBtn.addEventListener('click', runQuery)
refreshBtn.addEventListener('click', loadTables)

// ── Init ─────────────────────────────────────────────────────────
loadTables()
editor.focus()
