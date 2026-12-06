import { reactive, computed } from 'vue'
import * as api from './api.js'

// Tracks state of query, UI and chat history
export const state = reactive({
  features: [],
  waves: [],
  waveId: '',
  questions: [],
  attributes: [],
  cities: [],
  questionId: '',
  groupBy: 'answer',
  filters: [],
  initialOnly: true,
  lastResult: null,
  resultVersion: 0, // Cambia con cada resultado nuevo, para animar su entrada.
  activeTab: 'chart',
  loading: false,
  error: null,
  queryMode: 'manual',
  // En el teléfono el panel tapa el resultado: arranca cerrado si el link ya trae
  // una consulta (se ve directo el resultado).
  sidebarOpen: !isMobile() || !new URLSearchParams(location.search).get('q'),
  chatMessages: [],
  pendingChats: [], // Ids de las conversaciones con una petición activa.
  conversations: [],
  currentConversationId: null,
})

const CHAT_STORAGE_KEY = 'eav-chat-conversations'
const MAX_CONVERSATIONS = 10

export const selectedQuestion = computed(
  () => state.questions.find((q) => q.q_id === state.questionId) || null,
)

// "Año" (comparación entre olas) solo aplica a preguntas con concepto equivalente.
export const canCompareYears = computed(
  () => !!selectedQuestion.value?.concept_id,
)
export const NO_YEARS_HINT =
  'Esta pregunta no tiene equivalencia entre años; bajo el resultado verás por qué.'

// La conversación en pantalla está esperando respuesta.
export const chatLoading = computed(() =>
  state.pendingChats.includes(state.currentConversationId),
)

const SECTION_LABELS = {
  generales: 'Generales',
  variables_generales: 'Generales',
  economia_y_trabajo: 'Economía y trabajo',
  educacion: 'Educación',
  salud: 'Salud',
  seguridad: 'Seguridad',
  seguridad_y_justicia: 'Seguridad y justicia',
  movilidad: 'Movilidad',
  desarrollo_urbano: 'Desarrollo urbano',
  desarrollo_social_y_economico: 'Desarrollo social y económico',
  medio_ambiente: 'Medio ambiente',
  gobierno: 'Gobierno',
  migracion_y_discriminacion: 'Migración y discriminación',
  migracion: 'Migración',
  discriminacion: 'Discriminación',
  participacion_ciudadana: 'Participación ciudadana',
  como_vamos_nuevo_leon: 'Cómo Vamos, Nuevo León',
  orgullo_de_nuevo_leon: 'Orgullo de Nuevo León',
  principal_problema_de_nuevo_leon: 'Principal problema de Nuevo León',
  problema_de_desarrollo_social: 'Problema de desarrollo social',
  eje_1_desarrollo_sustentable: 'Eje 1: Desarrollo sustentable',
  datos_generales_de_la_poblacion_encuestada: 'Datos generales',
  derivadas: 'Variables derivadas',
}

export const questionsBySection = computed(() => {
  const groups = new Map()
  for (const section of Object.keys(SECTION_LABELS)) groups.set(section, [])
  for (const q of state.questions) {
    const section = q.q_section || 'otros'
    if (!groups.has(section)) groups.set(section, [])
    groups.get(section).push(q)
  }
  const out = []
  for (const [section, questions] of groups) {
    if (questions.length)
      out.push({
        key: section,
        label: SECTION_LABELS[section] || section,
        questions,
      })
  }
  return out
})

function questionSearch(q, block, info, sectionLabel) {
  return `${q.q_id} ${q.q_text || ''} ${block} ${info} ${sectionLabel}`.toLowerCase()
}

export const questionPicker = computed(() => {
  const sections = []
  const byId = new Map()
  const groupOf = new Map()
  let groupSeq = 0

  for (const grp of questionsBySection.value) {
    const sectionLabel = grp.label

    // How many questions share each block within this section.
    const blockCounts = new Map()
    for (const q of grp.questions) {
      const block = (q.q_block || '').trim()
      if (block) blockCounts.set(block, (blockCounts.get(block) || 0) + 1)
    }

    const entries = []
    const groupByBlock = new Map()
    for (const q of grp.questions) {
      const block = (q.q_block || '').trim()
      const info = (q.q_info || '').trim()
      const meta = {
        id: q.q_id,
        main: q.q_text || q.q_id,
        qType: q.q_type,
        sectionLabel,
        block,
        info,
        note: block || info,
        stem: '',
        groupId: null,
        search: questionSearch(q, block, info, sectionLabel),
      }
      if (block && blockCounts.get(block) > 1) {
        let entry = groupByBlock.get(block)
        if (!entry) {
          entry = {
            type: 'group',
            groupId: `g${groupSeq++}`,
            label: block,
            facets: [],
          }
          groupByBlock.set(block, entry)
          entries.push(entry)
        }
        meta.groupId = entry.groupId
        meta.stem = block
        entry.facets.push(meta)
        groupOf.set(meta.id, entry.groupId)
      } else {
        entries.push({ type: 'q', ...meta })
      }
      byId.set(meta.id, meta)
    }

    sections.push({
      key: grp.key,
      label: sectionLabel,
      count: grp.questions.length,
      entries,
    })
  }

  return { sections, byId, groupOf, total: state.questions.length }
})

// group_by can be a question id (cross-tab). Distinguish it from the reserved
// keys and from attribute names, which are the other legal group_by values.
const RESERVED_GROUP_BY = new Set(['answer', 'year', 'city_id'])

export const isQuestionGroupBy = computed(() => {
  const g = state.groupBy
  if (!g || RESERVED_GROUP_BY.has(g)) return false
  if (state.attributes.some((a) => a.attribute === g)) return false
  return questionPicker.value.byId.has(g) // a real question id
})

export const groupByQuestionMeta = computed(() =>
  isQuestionGroupBy.value
    ? questionPicker.value.byId.get(state.groupBy) || null
    : null,
)

export function setGroupBy(key) {
  state.groupBy = key
}

export function clearGroupBy() {
  setGroupBy('answer')
}

// Preguntas cuyo texto contiene `text`, salvo la principal (no se cruza ni se
// filtra una pregunta consigo misma). Las numéricas van por rango.
export function searchQuestions(text, max) {
  const out = []
  if (!text) return out
  for (const meta of questionPicker.value.byId.values()) {
    if (meta.id === state.questionId || !meta.search.includes(text)) continue
    out.push({
      kind: 'question',
      key: meta.id,
      label: meta.block ? `${meta.block} · ${meta.main}` : meta.main,
      type: meta.qType === 'numerica' ? 'range' : 'options',
    })
    if (out.length === max) break
  }
  return out
}

// Etiqueta del desglose actual, para la tarjeta del sidebar.
export const groupByLabel = computed(() => {
  const g = state.groupBy
  if (g === 'answer') return 'Respuesta'
  if (g === 'year') return 'Año'
  if (isQuestionGroupBy.value) return groupByQuestionMeta.value.main
  return attributeLabel(g)
})

const attributeValueMap = computed(() => {
  const out = new Map()
  for (const attr of state.attributes) {
    const valueToLabel = new Map()
    for (const v of attr.values) valueToLabel.set(v.value, v.label)
    out.set(attr.attribute, valueToLabel)
  }
  return out
})

const cityNameMap = computed(() => {
  const out = new Map()
  for (const city of state.cities) out.set(city.city_id, city.name)
  return out
})

// Un rango {min, max} de un filtro por pregunta numérica, para mostrarlo.
function rangeLabel({ min, max }) {
  if (min != null && max != null) return `${min}-${max}`
  return min != null ? `${min} o más` : `hasta ${max}`
}

export function filterValueLabel(filter) {
  const v = filter.value
  if (v && typeof v === 'object' && !Array.isArray(v)) return rangeLabel(v)
  if (filter.question) {
    const q = state.questions.find((x) => x.q_id === filter.question)
    const labels = new Map(
      (q?.options || []).map((o) => [o.option_id, o.label]),
    )
    return v.map((x) => labels.get(x) ?? String(x)).join(', ')
  }
  const inner =
    filter.attribute === 'city_id'
      ? cityNameMap.value
      : attributeValueMap.value.get(filter.attribute)
  if (Array.isArray(v)) {
    return v.map((x) => inner?.get(x) ?? String(x)).join(', ')
  }
  return inner?.get(v) ?? String(v)
}

// "2019–2024", "2021, 2023–2024" o "2019 y 2024": agrupa años consecutivos
// según las olas cargadas, así que un año sin encuesta (2020) no corta el rango.
export function yearRangeLabel(years) {
  const order = state.waves.map((w) => String(w.wave_id)).sort()
  const idx = (y) => order.indexOf(y)
  const sorted = [...new Set((years || []).map(String))].sort()
  const groups = []
  for (const y of sorted) {
    const last = groups[groups.length - 1]
    const prev = last?.[last.length - 1]
    if (prev && idx(prev) >= 0 && idx(y) === idx(prev) + 1) last.push(y)
    else groups.push([y])
  }
  const parts = groups.map((g) =>
    g.length > 1 ? `${g[0]}–${g[g.length - 1]}` : g[0],
  )
  if (parts.length <= 1) return parts[0] || ''
  return `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`
}

export function attributeLabel(attr) {
  if (attr === 'city_id') return 'Ciudad'
  const a = state.attributes.find((x) => x.attribute === attr)
  return a?.label || attr
}

// Desglose de una consulta del chat, en palabras ("por sexo", "por año").
export function breakdownLabel(groupBy) {
  if (!groupBy || groupBy === 'answer') return ''
  if (groupBy === 'year') return 'por año'
  if (groupBy === 'city_id') return 'por municipio'
  if (/^p\d/.test(groupBy)) return `cruzada con ${groupBy}`
  return `por ${attributeLabel(groupBy).toLowerCase()}`
}

// Un filtro en palabras: "Ciudad: Santa Catarina", "p12: Sí".
export function filterLabel(filter) {
  const name = filter.question ?? attributeLabel(filter.attribute)
  return `${name}: ${filterValueLabel(filter)}`
}

// Frase que resume la consulta armada en el sidebar, antes de ejecutarla.
export const querySummary = computed(() => {
  if (!state.questionId) return ''
  const g = state.groupBy
  let breakdown
  if (g === 'answer') breakdown = 'distribución de respuestas'
  else if (g === 'year') breakdown = 'comparada entre años'
  else if (g === 'city_id') breakdown = 'por municipio'
  else if (isQuestionGroupBy.value)
    breakdown =
      groupByQuestionMeta.value?.qType === 'numerica'
        ? `por rangos de ${g}`
        : `cruzada con ${g}`
  else {
    breakdown = `por ${attributeLabel(g).toLowerCase()}`
  }
  const parts = [state.questionId, breakdown]
  if (state.filters.length) {
    const filters = state.filters.map(filterLabel)
    parts.push(`sólo ${filters.join('; ')}`)
  }
  parts.push(state.initialOnly ? 'población estimada' : 'muestra sin ponderar')
  return parts.join(' · ')
})

function cleanSQL(sql) {
  return sql
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .join('\n')
}

export const sqlPreview = computed(() => {
  if (state.lastResult?.sql) return cleanSQL(state.lastResult.sql)
  if (!state.questionId) return '-- Selecciona una pregunta'
  return '-- Ejecuta la consulta para ver el SQL generado'
})

export const canRun = computed(() => !!state.questionId && !state.loading)

// Trae los catálogos de una ola.
// Sin `waveId` el servidor responde con la ola marcada por `is_default`.
async function fetchCatalog(waveId) {
  const [questions, attributes, cities] = await Promise.all([
    api.fetchQuestions(waveId),
    api.fetchAttributes(waveId),
    api.fetchCities(waveId),
  ])
  return { questions, attributes, cities }
}

function applyCatalog(catalog) {
  state.questions = catalog.questions
  state.attributes = catalog.attributes
  state.cities = catalog.cities
}

// Load the wave-scoped catalogs (questions/attributes/cities) for state.waveId.
async function loadCatalog() {
  applyCatalog(await fetchCatalog(state.waveId))
}

export async function init() {
  try {
    const [waves, catalog, features] = await Promise.all([
      api.fetchWaves(),
      fetchCatalog(),
      api.fetchFeatures(),
    ])
    state.features = features
    state.waves = waves
    state.waveId = defaultWaveId()
    applyCatalog(catalog)
    loadConversations()
    window.addEventListener('popstate', onPopState)
    if (await applyUrl(location.search))
      await runCurrentQuery({ fromUrl: true })
  } catch (e) {
    state.error = 'Error conectando al servidor'
    console.error(e)
  }
}

// Switch the active survey wave: reload catalogs and reset the query, since the
// question set, options and filter values differ between waves. Al seguir un
// link (`keepResult`) el resultado anterior se queda en pantalla, atenuado, y
// quien navega maneja `loading`: la consulta nueva viene enseguida.
export async function setWave(waveId, { keepResult = false } = {}) {
  if (!waveId || waveId === state.waveId) return
  state.waveId = waveId
  state.questionId = ''
  state.filters = []
  state.groupBy = 'answer'
  state.error = null
  if (!keepResult) {
    state.lastResult = null
    state.loading = true
  }
  try {
    await loadCatalog()
  } catch (e) {
    state.error = 'Error al cambiar de ola'
    console.error(e)
  } finally {
    if (!keepResult) state.loading = false
  }
}

// Feature flags prendidos.
export function hasFeature(name) {
  return state.features.includes(name)
}

export const currentWave = computed(
  () => state.waves.find((w) => w.wave_id === state.waveId) || null,
)

export function clearFilters() {
  state.filters = []
}

export function removeFilter(idx) {
  state.filters.splice(idx, 1)
}

// Agrega un filtro por atributo o por pregunta (`kind` = 'attribute' |
// 'question'). Una lista de valores se junta con la del filtro existente; un
// rango {min, max} reemplaza al anterior.
export function addFilter(kind, key, value) {
  const existing = state.filters.find((f) => f[kind] === key)
  if (!existing) {
    state.filters.push({ [kind]: key, value })
  } else if (Array.isArray(value) && typeof existing.value !== 'object') {
    // Links viejos (de los atajos que ya no existen) traen un valor suelto.
    existing.value = [...new Set([existing.value, ...value])]
  } else if (Array.isArray(value) && Array.isArray(existing.value)) {
    existing.value = [...new Set([...existing.value, ...value])]
  } else {
    existing.value = value
  }
}

function buildBody() {
  return {
    question_id: state.questionId,
    filters: state.filters,
    group_by: state.groupBy,
    initial_only: state.initialOnly,
    wave_id: state.waveId || null,
  }
}

// `fromUrl`: la consulta salió de la URL (al abrir un link o con Atrás). Si la
// URL traía algo de más (un filtro mal formado, `g=answer`), la versión limpia
// reemplaza esa entrada: agregar otra cortaría el historial hacia adelante y
// el siguiente Atrás volvería a caer en la misma URL.
export async function runCurrentQuery({ fromUrl = false } = {}) {
  if (!state.questionId) return
  state.loading = true
  state.error = null
  try {
    state.lastResult = await api.runQuery(buildBody())
    state.resultVersion++
    const url = queryToUrl()
    if (url !== location.search)
      history[fromUrl ? 'replaceState' : 'pushState'](null, '', url)
  } catch (e) {
    state.lastResult = null
    state.error = e.message
  } finally {
    state.loading = false
  }
}

// ── Consulta en la URL ──────────────────────────────────────────────────────
// La consulta manual vive en el query string (?w=…&q=…&g=…&f=…&fq=…&io=0): un
// resultado se comparte con un link y el botón Atrás regresa a la anterior.

const FILTER_PARAM = { attribute: 'f', question: 'fq' }

function filterParam(filter) {
  const kind = 'attribute' in filter ? 'attribute' : 'question'
  const v = filter.value
  const isRange = v && typeof v === 'object' && !Array.isArray(v)
  const value = isRange
    ? `${v.min ?? ''}..${v.max ?? ''}`
    : [v].flat().join(',')
  return `${FILTER_PARAM[kind]}=${encodeURIComponent(filter[kind])}:${value}`
}

// Lo inverso de filterParam; null si el parámetro no tiene forma de filtro.
function parseFilterParam(kind, raw) {
  const m = /^(\w+):(.+)$/.exec(raw)
  if (!m) return null
  const [, key, body] = m
  const num = (s) => (s === '' ? null : Number(s))
  if (body.includes('..')) {
    const [min, max] = body.split('..').map(num)
    if ([min, max].some((x) => Number.isNaN(x)) || (min == null && max == null))
      return null
    const range = {}
    if (min != null) range.min = min
    if (max != null) range.max = max
    return { [kind]: key, value: range }
  }
  const codes = body.split(',').map(num)
  if (codes.some((x) => x == null || Number.isNaN(x))) return null
  return { [kind]: key, value: codes }
}

function queryParams({ w, q, g, f, io }) {
  const parts = []
  if (w) parts.push(`w=${encodeURIComponent(w)}`)
  if (q) parts.push(`q=${encodeURIComponent(q)}`)
  if (g && g !== 'answer') parts.push(`g=${encodeURIComponent(g)}`)
  // Atributos primero, como los devuelve applyUrl: así la URL de una consulta
  // es una sola y releerla no agrega otra entrada al historial.
  const byKind = (x) => ('attribute' in x ? 0 : 1)
  const sorted = [...(f || [])].sort((a, b) => byKind(a) - byKind(b))
  for (const filter of sorted) parts.push(filterParam(filter))
  if (io === false) parts.push('io=0')
  return `?${parts.join('&')}`
}

function queryToUrl() {
  return queryParams({
    w: state.waveId,
    q: state.questionId,
    g: state.groupBy,
    f: state.filters,
    io: state.initialOnly,
  })
}

// Link a otra pregunta. `keepCut` conserva el desglose, los filtros y la
// ponderación (p. ej. recorrer las preguntas de un bloque con el mismo corte),
// quitando lo que no aplicaría a la pregunta destino. Sin `keepCut` la pregunta
// se abre sola: en otra ola los códigos de los filtros no son los mismos.
export function questionLink(q, { w = state.waveId, keepCut = true } = {}) {
  if (!keepCut) return queryParams({ w, q })
  const target = state.questions.find((x) => x.q_id === q)
  let g = state.groupBy
  if (g === q || (g === 'year' && !target?.concept_id)) g = 'answer'
  return queryParams({
    w,
    q,
    g,
    f: state.filters.filter((f) => f.question !== q),
    io: state.initialOnly,
  })
}

// Aplica la consulta de la URL. Devuelve false si no hay una consulta válida.
async function applyUrl(search) {
  const p = new URLSearchParams(search)
  const q = p.get('q')
  if (!q) return false
  const w = p.get('w')
  if (w && w !== state.waveId) {
    if (!state.waves.some((x) => x.wave_id === w)) {
      state.error = `La ola ${w} no existe.`
      return false
    }
    await setWave(w, { keepResult: true })
  }
  if (!state.questions.some((x) => x.q_id === q)) {
    state.questionId = ''
    state.error = `La pregunta ${q} no existe en ${state.waveId}.`
    return false
  }
  const filters = Object.entries(FILTER_PARAM).flatMap(([kind, name]) =>
    p.getAll(name).map((raw) => parseFilterParam(kind, raw)),
  )
  state.queryMode = 'manual'
  state.questionId = q
  state.groupBy = p.get('g') || 'answer'
  state.filters = filters.filter(Boolean)
  state.initialOnly = p.get('io') !== '0'
  return true
}

// Navega a la consulta de la URL actual. El resultado anterior se queda
// atenuado (`loading`) hasta que llega el nuevo.
async function navigateToUrl(search) {
  state.loading = true
  if (await applyUrl(search)) return runCurrentQuery({ fromUrl: true })
  state.loading = false
  if (!new URLSearchParams(search).get('q')) {
    state.questionId = ''
    state.lastResult = null
  }
}

function onPopState() {
  return navigateToUrl(location.search)
}

// Clic en un link interno: navega sin recargar la página (en Render recargar
// cuesta varios segundos de catálogo). Ctrl/Cmd/Shift-clic sigue abriendo una
// pestaña nueva, porque el link es un `<a href>` real.
export async function followQueryLink(event, href) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
    return
  event.preventDefault()
  history.pushState(null, '', href)
  await navigateToUrl(href)
}

// La ola con `is_default`: la que abre la app sin `?w=` en la URL.
function defaultWaveId() {
  return (
    (state.waves.find((w) => w.is_default) || state.waves[0] || {}).wave_id ||
    ''
  )
}

// El logo regresa al inicio: pantalla de bienvenida en modo manual, con la
// consulta en blanco y la ola por defecto, igual que al abrir la app. Las
// conversaciones del modo IA no se tocan. Ctrl/Cmd/Shift-clic abre otra pestaña.
export async function goHome(event) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
    return
  event.preventDefault()
  state.queryMode = 'manual'
  state.questionId = ''
  state.filters = []
  state.groupBy = 'answer'
  state.initialOnly = true
  state.lastResult = null
  state.error = null
  if (location.pathname + location.search !== '/')
    history.pushState(null, '', '/')
  await setWave(defaultWaveId())
}

export function setQueryMode(mode) {
  state.queryMode = mode
}

// Pantalla angosta (teléfono): el sidebar va encima del resultado.
export function isMobile() {
  return !window.matchMedia('(min-width: 768px)').matches
}

export function toggleSidebar() {
  state.sidebarOpen = !state.sidebarOpen
}

// ── Chat history (localStorage) ────────────────────────────────────────────

let _msgSeq = 0
function msgId() {
  return (
    (crypto.randomUUID && crypto.randomUUID()) || `m${Date.now()}_${_msgSeq++}`
  )
}

function conversationTitle(messages) {
  const firstUser = messages.find((m) => m.role === 'user')
  const t = (firstUser?.text || 'Conversación').trim()
  return t.length > 48 ? t.slice(0, 48) + '…' : t
}

function persistConversations() {
  // Keep only the most recently updated conversations.
  state.conversations.sort((a, b) => b.updatedAt - a.updatedAt)
  if (state.conversations.length > MAX_CONVERSATIONS) {
    state.conversations.splice(MAX_CONVERSATIONS)
  }
  try {
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(state.conversations))
  } catch (e) {
    console.error('No se pudo guardar el historial de chats:', e)
  }
}

export function loadConversations() {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      state.conversations = parsed
        .filter((c) => c && c.id && Array.isArray(c.messages))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_CONVERSATIONS)
    }
  } catch (e) {
    console.error('No se pudo leer el historial de chats:', e)
  }
}

// Snapshot the active chat into the conversation list and persist it.
function syncCurrentConversation() {
  if (!state.chatMessages.length) return
  const now = Date.now()
  let conv = state.conversations.find(
    (c) => c.id === state.currentConversationId,
  )
  if (!conv) {
    conv = {
      id: (crypto.randomUUID && crypto.randomUUID()) || String(now),
      createdAt: now,
      updatedAt: now,
      title: '',
      messages: [],
    }
    state.currentConversationId = conv.id
    state.conversations.unshift(conv)
  }
  conv.messages = JSON.parse(JSON.stringify(state.chatMessages))
  if (!conv.titleFromModel) conv.title = conversationTitle(state.chatMessages)
  conv.updatedAt = now
  persistConversations()
}

export function newConversation() {
  state.chatMessages = []
  state.currentConversationId = null
}

export function loadConversation(id) {
  const conv = state.conversations.find((c) => c.id === id)
  if (!conv) return
  state.currentConversationId = id
  state.chatMessages = conv.messages.map((m) => ({ ...m, id: m.id || msgId() }))
}

export function deleteConversation(id) {
  const idx = state.conversations.findIndex((c) => c.id === id)
  if (idx === -1) return
  state.conversations.splice(idx, 1)
  if (state.currentConversationId === id) newConversation()
  persistConversations()
}

// El título que generó el modelo en la primera respuesta reemplaza al
// provisional una sola vez. Se guarda al agregar la respuesta.
function applyGeneratedTitle(convId, title) {
  const conv = state.conversations.find((c) => c.id === convId)
  if (!conv || conv.titleFromModel || !title) return
  conv.title = title
  conv.titleFromModel = true
}

// Agrega un mensaje al historial de `convId`.
function appendToConversation(convId, message) {
  const conv = state.conversations.find((c) => c.id === convId)

  // Si borraron la conversación, descartar mensaje.
  if (!conv) return

  if (state.currentConversationId === convId) {
    // Si es la conversación activa, agregar el mensaje al chat.
    state.chatMessages.push(message)
    syncCurrentConversation()
    return
  }

  // Si no es la conversación activa, guardar el mensaje en el historial.
  conv.messages.push(JSON.parse(JSON.stringify(message)))
  conv.updatedAt = Date.now()
  persistConversations()
}

export async function sendChatMessage(text) {
  const msg = (text || '').trim()
  if (!msg || chatLoading.value) return

  // Tomar el historial de previos turnos (solo texto). Sirve como
  // contexto para futuras peticiones
  const history = state.chatMessages.map((m) => ({
    role: m.role,
    text: m.text,
  }))
  state.chatMessages.push({ id: msgId(), role: 'user', text: msg })
  syncCurrentConversation() // surface the conversation in the list right away

  // Se fija el convId desde el cual se hizo la petición.
  const convId = state.currentConversationId
  state.pendingChats.push(convId)
  try {
    const res = await api.chat({ message: msg, history })
    applyGeneratedTitle(convId, res.title)
    appendToConversation(convId, {
      id: msgId(),
      role: 'assistant',
      text: res.reply,
      data: res.data || [],
      toolCalls: res.tool_calls || [],
    })
  } catch (e) {
    // Un límite (429) trae un mensaje pensado para el usuario: se muestra tal
    // cual. Cualquier otro error, el genérico.
    const limited = e.status === 429 && e.message
    appendToConversation(convId, {
      id: msgId(),
      role: 'assistant',
      text: limited ? e.message : `Lo siento, ocurrió un error.`,
      error: true,
      rateLimit: limited ? e.scope || 'ip' : null,
    })
  } finally {
    const i = state.pendingChats.indexOf(convId)
    if (i !== -1) state.pendingChats.splice(i, 1)
  }
}

export async function retryLastMessage() {
  if (chatLoading.value) return
  const msgs = state.chatMessages
  if (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop()
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return
  const last = msgs.pop()
  syncCurrentConversation()
  await sendChatMessage(last.text)
}

export async function exportCurrentCSV() {
  if (!state.lastResult) return
  const blob = await api.exportCSV(buildBody())
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `encuesta_p${state.questionId}.csv`
  a.click()
  URL.revokeObjectURL(url)
}
