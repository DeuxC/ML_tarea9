"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const STORAGE_KEY = "documind_ai_v3";
const SETTINGS_KEY = "documind_ai_settings_v3";

const state = {
  documents: [],
  activeId: null,
  questions: 0,
  quizzes: 0,
  bestQuiz: 0,
  chat: [],
  settings: { theme: "dark" },
  selectedFile: null,
  currentReport: null,
  quiz: null
};

const STOPWORDS = new Set(
  (
    "a al algo algunas algunos ante antes como con contra cual cuando de del desde donde " +
    "durante e el ella ellas ellos en entre era es esa esas ese eso esos esta estaba " +
    "estan este esto estos fue ha habia han hasta hay la las le les lo los mas me mi " +
    "mis mientras muy ni no nos o otra otras otro otros para pero por porque que quien " +
    "se sea sin sobre son su sus te tiene tienen todo todos tras tu un una unas uno " +
    "unos y ya yo the a an and are as at be been by for from had has have he her " +
    "his i in is it its me my of on or our she that the their them they this to was " +
    "we were will with you your"
  ).trim().split(/\s+/)
);

const normalize = text => String(text || "")
  .toLowerCase()
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .replace(/[^\w\s]/g, " ")
  .replace(/\s+/g, " ")
  .trim();

const escapeHTML = text => String(text ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));

const words = text => normalize(text).split(/\s+/).filter(Boolean);

const contentWords = text => words(text).filter(word =>
  word.length > 2 && !STOPWORDS.has(word) && !/^\d+$/.test(word)
);

const makeId = () => "doc_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const formatSize = bytes => bytes < 1024
  ? `${bytes} B`
  : bytes < 1048576
    ? `${(bytes / 1024).toFixed(1)} KB`
    : `${(bytes / 1048576).toFixed(2)} MB`;

const formatDate = date => new Date(date).toLocaleDateString("es-PE", {
  day: "2-digit", month: "short", year: "numeric"
});

function toast(message, type = "success") {
  const region = $("#toastRegion");
  if (!region) return;

  const item = document.createElement("div");
  item.className = `toast ${type === "error" ? "error" : ""}`;
  item.textContent = message;
  region.appendChild(item);

  setTimeout(() => {
    item.style.opacity = "0";
    item.style.transform = "translateY(8px)";
    setTimeout(() => item.remove(), 250);
  }, 3000);
}

function refreshIcons() {
  if (window.lucide) window.lucide.createIcons();
}

/* ==========================================================
   ALMACENAMIENTO
   ========================================================== */

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");

    state.documents = Array.isArray(saved.documents) ? saved.documents : [];
    state.activeId = saved.activeId || null;
    state.questions = Number(saved.questions) || 0;
    state.quizzes = Number(saved.quizzes) || 0;
    state.bestQuiz = Number(saved.bestQuiz) || 0;
    state.chat = Array.isArray(saved.chat) ? saved.chat : [];

    if (!state.documents.some(doc => doc.id === state.activeId)) {
      state.activeId = state.documents[0]?.id || null;
    }
  } catch (error) {
    console.warn("No se pudo recuperar el almacenamiento:", error);
    state.documents = [];
  }

  try {
    const settings = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    state.settings = { ...state.settings, ...settings };
  } catch {
    // Se mantienen los valores predeterminados.
  }

  applyTheme(state.settings.theme);
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      documents: state.documents,
      activeId: state.activeId,
      questions: state.questions,
      quizzes: state.quizzes,
      bestQuiz: state.bestQuiz,
      chat: state.chat.slice(-60)
    }));
    updateStorage();
    return true;
  } catch (error) {
    toast("El almacenamiento está lleno. Exporta o elimina documentos.", "error");
    return false;
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  } catch {
    toast("No se pudieron guardar las preferencias.", "error");
  }
}

function getActiveDocument() {
  return state.documents.find(doc => doc.id === state.activeId) || null;
}

function updateStorage() {
  const total = state.documents.length;
  const used = new Blob([localStorage.getItem(STORAGE_KEY) || ""]).size;
  const percentage = Math.min(100, used / (5 * 1024 * 1024) * 100);

  $("#storageBar").style.width = `${percentage}%`;
  $("#storageText").textContent = `${total} documento${total === 1 ? "" : "s"} guardado${total === 1 ? "" : "s"}`;
  $("#storageInfo").textContent = `${total} documentos · ${formatSize(used)} utilizados aproximadamente`;
}

/* ==========================================================
   NAVEGACIÓN
   ========================================================== */

const pageNames = {
  home: "Panel principal",
  analyzer: "Analizar documento",
  chat: "Chat documental",
  quiz: "Reto de aprendizaje",
  compare: "Comparar documentos",
  library: "Biblioteca",
  history: "Historial",
  settings: "Configuración"
};

function navigate(page) {
  if (!pageNames[page]) page = "home";

  $$(".view").forEach(view => view.classList.remove("active"));
  $$(".nav-link").forEach(link => link.classList.toggle("active", link.dataset.view === page));

  const target = $(`#view-${page}`);
  if (target) target.classList.add("active");

  $("#currentPage").textContent = pageNames[page];

  $("#sidebar").classList.remove("open");
  $("#sidebarOverlay").classList.remove("show");

  if (page === "home") renderHome();
  if (page === "library") renderLibrary();
  if (page === "history") renderHistory();
  if (page === "compare") renderCompareOptions();
  if (page === "chat") renderChatDocument();
  if (page === "quiz") updateQuizHint();

  window.location.hash = page;
  refreshIcons();
}

/* ==========================================================
   LECTURA DE ARCHIVOS
   ========================================================== */

function selectFile(file) {
  if (!file) return;

  const extension = file.name.split(".").pop().toLowerCase();

  if (!["pdf", "txt"].includes(extension)) {
    toast("Formato no compatible. Selecciona PDF o TXT.", "error");
    return;
  }

  if (file.size > 20 * 1024 * 1024) {
    toast("El archivo supera el límite recomendado de 20 MB.", "error");
    return;
  }

  if (file.size === 0) {
    toast("El archivo está vacío.", "error");
    return;
  }

  state.selectedFile = file;

  $("#fileName").textContent = file.name;
  $("#fileSize").textContent = formatSize(file.size);
  $("#selectedFile").classList.remove("hidden");
  $("#dropzone").classList.add("hidden");
  $("#analyzeBtn").disabled = false;

  refreshIcons();
}

function removeSelectedFile() {
  state.selectedFile = null;
  $("#fileInput").value = "";
  $("#selectedFile").classList.add("hidden");
  $("#dropzone").classList.remove("hidden");
  $("#analyzeBtn").disabled = true;
}

function readTextFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      const text = String(reader.result || "").replace(/\u0000/g, "").trim();

      if (!text) reject(new Error("El archivo TXT no contiene texto."));
      else resolve([text]);
    };

    reader.onerror = () => reject(new Error("No se pudo leer el archivo."));
    reader.readAsText(file, "UTF-8");
  });
}

async function readPDFFile(file, progressCallback) {
  if (!window.pdfjsLib) {
    throw new Error("No se pudo cargar PDF.js. Comprueba tu conexión a Internet.");
  }

  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;

  const pages = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();

    const text = content.items
      .map(item => item.str)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    pages.push(text);
    progressCallback(pageNumber / pdf.numPages);
  }

  const combined = pages.join("\n").trim();

  if (!combined) {
    throw new Error("Este PDF no contiene texto extraíble. Si es un escaneo, necesitará OCR.");
  }

  return pages;
}

function cleanText(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/-\n(?=[a-záéíóúñ])/gi, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ==========================================================
   MOTOR DE ANÁLISIS
   ========================================================== */

function splitSentences(text) {
  return cleanText(text)
    .replace(/\n+/g, " ")
    .match(/[^.!?]+[.!?]+|[^.!?]+$/g)
    ?.map(sentence => sentence.trim())
    .filter(sentence => contentWords(sentence).length >= 4) || [];
}

function calculateKeywordScores(text) {
  const tokens = contentWords(text);
  const frequencies = new Map();

  tokens.forEach(word => {
    frequencies.set(word, (frequencies.get(word) || 0) + 1);
  });

  return [...frequencies.entries()]
    .map(([word, count]) => ({
      word,
      count,
      score: count * Math.log(1 + tokens.length / (count + 1))
    }))
    .sort((a, b) => b.score - a.score);
}

function sentenceScores(sentences, keywordScores) {
  const weights = new Map(keywordScores.map(item => [item.word, item.score]));
  const maxWeight = Math.max(1, ...keywordScores.map(item => item.score));

  return sentences.map((sentence, index) => {
    const tokens = contentWords(sentence);
    const score = tokens.reduce((sum, word) => sum + (weights.get(word) || 0), 0);
    const normalized = score / Math.max(1, Math.sqrt(tokens.length));
    const positionBonus = index < 3 ? 0.12 : 0;

    return {
      sentence,
      index,
      score: normalized / maxWeight + positionBonus
    };
  });
}

function selectSummary(sentences, scores, level) {
  const amount = level === "short" ? 3 : level === "detailed" ? 9 : 5;

  const ranked = [...scores].sort((a, b) => b.score - a.score);
  const selected = [];

  for (const item of ranked) {
    if (selected.length >= amount) break;

    const candidate = new Set(contentWords(item.sentence));
    const redundant = selected.some(existing => {
      const existingWords = new Set(contentWords(existing.sentence));
      let common = 0;

      candidate.forEach(word => {
        if (existingWords.has(word)) common++;
      });

      return common / Math.max(1, Math.min(candidate.size, existingWords.size)) > 0.65;
    });

    if (!redundant && item.sentence.length > 35) selected.push(item);
  }

  return selected.sort((a, b) => a.index - b.index).map(item => item.sentence);
}

function extractEntities(text) {
  const patterns = {
    Fechas: /\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)(?:\s+de\s+\d{4})?)\b/gi,
    Porcentajes: /\b\d+(?:[.,]\d+)?\s?%/g,
    Importes: /(?:S\/\.?|US\$|\$|€)\s?\d[\d.,]*/g,
    Correos: /[\w.+-]+@[\w-]+\.[\w.-]+/g,
    Enlaces: /https?:\/\/[^\s)]+/g,
    Cantidades: /\b\d+(?:[.,]\d+)?\s?(?:años|meses|días|dias|horas|personas|usuarios|unidades|km|kg|MB|GB|páginas|estudiantes)\b/gi
  };

  const result = {};

  for (const [name, regex] of Object.entries(patterns)) {
    result[name] = [...new Set(text.match(regex) || [])].slice(0, 15);
  }

  return result;
}

function analyzeDocument(pages, level) {
  const text = cleanText(pages.join("\n"));
  const sentences = splitSentences(text);
  const keywordScores = calculateKeywordScores(text);

  const scores = sentenceScores(sentences, keywordScores);
  const summary = selectSummary(sentences, scores, level);

  const ideas = [...scores]
    .sort((a, b) => b.score - a.score)
    .slice(0, 7)
    .sort((a, b) => a.index - b.index)
    .map(item => item.sentence);

  const tokens = words(text);
  const paragraphs = text.split(/\n{2,}/).filter(Boolean).length;

  return {
    text,
    pages,
    summary,
    ideas,
    keywords: keywordScores.slice(0, 18),
    entities: extractEntities(text),
    metrics: {
      words: tokens.length,
      characters: text.length,
      sentences: sentences.length,
      paragraphs,
      pages: pages.length
    }
  };
}

/* ==========================================================
   PROCESAR DOCUMENTO
   ========================================================== */

function setProgress(value, message) {
  const percent = Math.round(Math.max(0, Math.min(100, value)));

  $("#progressFill").style.width = `${percent}%`;
  $("#progressPercent").textContent = `${percent}%`;
  $("#progressText").textContent = message;
}

async function startAnalysis() {
  const file = state.selectedFile;
  if (!file) return;

  const button = $("#analyzeBtn");
  button.disabled = true;
  $("#progressContainer").classList.remove("hidden");
  $("#resultsContainer").classList.add("hidden");

  try {
    setProgress(5, "Preparando archivo...");
    await new Promise(resolve => setTimeout(resolve, 150));

    const extension = file.name.split(".").pop().toLowerCase();

    let pages;

    if (extension === "pdf") {
      pages = await readPDFFile(file, progress => {
        setProgress(10 + progress * 55, "Extrayendo texto del PDF...");
      });
    } else {
      setProgress(45, "Leyendo documento de texto...");
      pages = await readTextFile(file);
    }

    setProgress(75, "Analizando contenido...");
    await new Promise(resolve => setTimeout(resolve, 100));

    const report = analyzeDocument(pages, $("#summaryLevel").value);

    if (report.metrics.words < 10) {
      throw new Error("El documento contiene muy poco texto para realizar un análisis fiable.");
    }

    const documentData = {
      id: makeId(),
      name: file.name,
      type: extension,
      size: file.size,
      date: new Date().toISOString(),
      ...report
    };

    state.documents.unshift(documentData);
    state.activeId = documentData.id;
    state.currentReport = documentData;

    saveState();

    setProgress(100, "Análisis completado.");
    renderResults(documentData);
    renderHome();
    renderLibrary();
    renderChatDocument();
    renderCompareOptions();

    toast("Documento analizado correctamente.");
    $("#resultsContainer").classList.remove("hidden");

    setTimeout(() => {
      $("#resultsContainer").scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);

  } catch (error) {
    console.error(error);
    toast(error.message || "Ocurrió un error al analizar el documento.", "error");
  } finally {
    button.disabled = false;
  }
}

/* ==========================================================
   MOSTRAR RESULTADOS
   ========================================================== */

function renderResults(doc) {
  const metrics = [
    ["Palabras", doc.metrics.words],
    ["Oraciones", doc.metrics.sentences],
    ["Páginas", doc.metrics.pages]
  ];

  $("#resultMetrics").innerHTML = metrics.map(([label, value]) => `
    <div class="metric"><span>${label}</span><strong>${Number(value).toLocaleString("es-PE")}</strong></div>
  `).join("");

  $("#summaryContent").textContent = doc.summary.length
    ? doc.summary.join("\n\n")
    : "No se pudo generar un resumen con el texto disponible.";

  $("#keywordList").innerHTML = doc.keywords.map(item => `
    <span class="keyword">${escapeHTML(item.word)} <b>· ${item.count}</b></span>
  `).join("");

  $("#ideasList").innerHTML = doc.ideas.map((idea, index) => `
    <div class="idea-item"><span>${String(index + 1).padStart(2, "0")}</span><div>${escapeHTML(idea)}</div></div>
  `).join("");

  $("#entityList").innerHTML = Object.entries(doc.entities).map(([name, values]) => `
    <div class="entity-card">
      <strong>${escapeHTML(name)}</strong>
      <p>${values.length ? values.map(escapeHTML).join(" · ") : "No se detectaron elementos."}</p>
    </div>
  `).join("");

  state.currentReport = doc;
  refreshIcons();
}

function exportReport() {
  const doc = getActiveDocument();
  if (!doc) return toast("No hay un documento activo.", "error");

  const report = [
    "DOCUMIND AI — INFORME DE ANÁLISIS",
    "=================================",
    `Documento: ${doc.name}`,
    `Fecha: ${formatDate(doc.date)}`,
    "",
    "MÉTRICAS",
    `Palabras: ${doc.metrics.words}`,
    `Oraciones: ${doc.metrics.sentences}`,
    `Páginas: ${doc.metrics.pages}`,
    "",
    "RESUMEN",
    doc.summary.join("\n\n"),
    "",
    "PALABRAS CLAVE",
    doc.keywords.map(item => `${item.word} (${item.count})`).join(", "),
    "",
    "IDEAS PRINCIPALES",
    ...doc.ideas.map((idea, index) => `${index + 1}. ${idea}`),
    "",
    "INFORMACIÓN DETECTADA",
    ...Object.entries(doc.entities).map(([key, values]) => `${key}: ${values.join(", ") || "Ninguno"}`)
  ].join("\n");

  downloadFile(`Informe_${safeFileName(doc.name)}.txt`, report, "text/plain;charset=utf-8");
}

/* ==========================================================
   DESCARGAS
   ========================================================== */

function safeFileName(name) {
  return String(name).replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_").slice(0, 60);
}

function downloadFile(name, content, mime = "text/plain;charset=utf-8") {
  const blob = new Blob(["\uFEFF", content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ==========================================================
   PANEL PRINCIPAL
   ========================================================== */

function renderHome() {
  $("#statDocs").textContent = state.documents.length;
  $("#statQuestions").textContent = state.questions;
  $("#statQuizzes").textContent = state.quizzes;

  const recent = state.documents.slice(0, 5);

  $("#recentDocs").innerHTML = recent.length
    ? recent.map(doc => `
      <div class="recent-item" style="display:flex;align-items:center;gap:12px;padding:13px 0;border-bottom:1px solid var(--line)">
        <div class="file-icon"><i data-lucide="file-text"></i></div>
        <div style="flex:1;min-width:0">
          <strong style="display:block;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHTML(doc.name)}</strong>
          <small style="color:var(--muted)">${doc.metrics.words} palabras · ${formatDate(doc.date)}</small>
        </div>
        <button class="secondary-button" data-open-doc="${doc.id}">Abrir</button>
      </div>
    `).join("")
    : `<div class="empty-message">Todavía no has analizado documentos.</div>`;

  updateStorage();
  refreshIcons();
}

/* ==========================================================
   BIBLIOTECA
   ========================================================== */

function renderLibrary() {
  const query = normalize($("#librarySearch").value);
  const filter = $("#libraryFilter").value;

  const docs = state.documents.filter(doc => {
    const matchesName = normalize(doc.name).includes(query);
    const matchesType = filter === "all" || doc.type === filter;
    return matchesName && matchesType;
  });

  $("#libraryGrid").innerHTML = docs.length
    ? docs.map(doc => `
      <article class="document-card">
        <div class="document-card-head">
          <div class="file-icon"><i data-lucide="${doc.type === "pdf" ? "file-pdf" : "file-text"}"></i></div>
          <div>
            <strong title="${escapeHTML(doc.name)}">${escapeHTML(doc.name)}</strong>
            <small>${doc.type.toUpperCase()} · ${formatSize(doc.size)}</small>
          </div>
        </div>
        <p>${escapeHTML(doc.summary?.[0] || "Documento procesado y guardado en tu biblioteca.")}</p>
        <small>${doc.metrics.words} palabras · ${formatDate(doc.date)}</small>
        <div class="document-actions">
          <button class="secondary-button" data-open-doc="${doc.id}">Ver análisis</button>
          <button class="danger-button" data-delete-doc="${doc.id}">Eliminar</button>
        </div>
      </article>
    `).join("")
    : `<div class="empty-state panel" style="grid-column:1/-1"><i data-lucide="folder-open"></i><strong>No hay documentos</strong><p>Prueba con otro filtro o analiza un archivo nuevo.</p></div>`;

  refreshIcons();
}

function openDocument(id) {
  const doc = state.documents.find(item => item.id === id);
  if (!doc) return toast("No se encontró el documento.", "error");

  state.activeId = id;
  state.currentReport = doc;
  saveState();

  renderResults(doc);
  navigate("analyzer");
  $("#resultsContainer").classList.remove("hidden");
  $("#resultsContainer").scrollIntoView({ behavior: "smooth" });
}

function deleteDocument(id) {
  const doc = state.documents.find(item => item.id === id);
  if (!doc) return;

  if (!confirm(`¿Eliminar "${doc.name}" de tu biblioteca?`)) return;

  state.documents = state.documents.filter(item => item.id !== id);

  if (state.activeId === id) {
    state.activeId = state.documents[0]?.id || null;
  }

  saveState();
  renderHome();
  renderLibrary();
  renderHistory();
  renderCompareOptions();
  renderChatDocument();

  toast("Documento eliminado.");
}

/* ==========================================================
   HISTORIAL
   ========================================================== */

function renderHistory() {
  const query = normalize($("#historySearch").value);

  const docs = state.documents.filter(doc => normalize(doc.name).includes(query));

  $("#historyCount").textContent = `${docs.length} documento${docs.length === 1 ? "" : "s"}`;

  $("#historyTable").innerHTML = docs.length
    ? docs.map(doc => `
      <tr>
        <td><strong>${escapeHTML(doc.name)}</strong></td>
        <td>${doc.metrics.words}</td>
        <td>${formatDate(doc.date)}</td>
        <td>
          <button class="secondary-button" data-open-doc="${doc.id}">Abrir</button>
          <button class="danger-button" data-delete-doc="${doc.id}">Eliminar</button>
        </td>
      </tr>
    `).join("")
    : `<tr><td colspan="4" style="text-align:center;color:var(--muted)">No se encontraron documentos.</td></tr>`;

  refreshIcons();
}

function exportHistory() {
  if (!state.documents.length) return toast("No hay historial para exportar.", "error");

  const data = state.documents.map(doc => ({
    nombre: doc.name,
    tipo: doc.type,
    fecha: doc.date,
    palabras: doc.metrics.words,
    paginas: doc.metrics.pages,
    resumen: doc.summary
  }));

  downloadFile("Historial_DOCUMIND.json", JSON.stringify(data, null, 2), "application/json");
}

/* ==========================================================
   CHAT DOCUMENTAL
   ========================================================== */

function renderChatDocument() {
  const doc = getActiveDocument();

  $("#chatDocument").innerHTML = doc
    ? `<i data-lucide="file-check"></i><span>${escapeHTML(doc.name)}</span>`
    : `<i data-lucide="file-x"></i><span>No hay documento seleccionado</span>`;

  refreshIcons();
}

function retrieveRelevantSentences(doc, question, limit = 5) {
  const queryTokens = [...new Set(contentWords(question))];
  if (!queryTokens.length) return [];

  const sentences = splitSentences(doc.text);

  const ranked = sentences.map(sentence => {
    const tokens = contentWords(sentence);
    const unique = new Set(tokens);

    let matches = 0;
    queryTokens.forEach(word => {
      if (unique.has(word)) matches++;
    });

    const coverage = matches / queryTokens.length;
    const density = matches / Math.max(1, unique.size);

    return { sentence, score: coverage * 0.75 + density * 0.25 };
  });

  return ranked
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function answerQuestion(question, doc) {
  const q = normalize(question);

  if (/resumen|resume|sintesis|sintetiza/.test(q)) {
    return `Resumen del documento:\n\n${doc.summary.join("\n\n")}`;
  }

  if (/tema principal|trata|asunto principal/.test(q)) {
    return `El documento aborda principalmente los siguientes temas:\n\n${doc.keywords.slice(0, 7).map(item => `• ${item.word}`).join("\n")}\n\n${doc.summary[0] || ""}`;
  }

  if (/palabras clave|conceptos clave/.test(q)) {
    return `Las palabras clave más relevantes son:\n\n${doc.keywords.slice(0, 12).map(item => `• ${item.word} (${item.count} menciones)`).join("\n")}`;
  }

  if (/conclusion|conclusiones/.test(q)) {
    const relevant = retrieveRelevantSentences(doc, question, 5);
    const ending = splitSentences(doc.text).slice(-5);

    return `Fragmentos relacionados con las conclusiones:\n\n${(relevant.length ? relevant.map(x => x.sentence) : ending).join("\n\n")}`;
  }

  const results = retrieveRelevantSentences(doc, question, 5);

  if (!results.length) {
    return "No encontré fragmentos suficientemente relacionados con tu pregunta. Prueba utilizando palabras que aparezcan en el documento.";
  }

  return `Encontré información relacionada en el documento:\n\n${results.map((item, index) => `${index + 1}. ${item.sentence}`).join("\n\n")}\n\nEsta respuesta se ha generado recuperando fragmentos del documento.`;
}

function addMessage(text, role) {
  const messages = $("#chatMessages");

  const welcome = messages.querySelector(".chat-welcome");
  if (welcome) welcome.remove();

  const message = document.createElement("div");
  message.className = `message ${role}`;
  message.textContent = text;

  messages.appendChild(message);
  messages.scrollTop = messages.scrollHeight;

  state.chat.push({ text, role, date: new Date().toISOString() });
  state.chat = state.chat.slice(-60);
  saveState();
}

function sendQuestion(question) {
  const doc = getActiveDocument();

  if (!doc) {
    toast("Primero analiza o selecciona un documento.", "error");
    return;
  }

  const text = String(question || "").trim();
  if (!text) return;

  addMessage(text, "user");

  state.questions++;
  const answer = answerQuestion(text, doc);
  addMessage(answer, "assistant");

  saveState();
  renderHome();
}

function clearChat() {
  if (!confirm("¿Deseas limpiar la conversación?")) return;

  state.chat = [];
  saveState();

  $("#chatMessages").innerHTML = `
    <div class="chat-welcome">
      <div class="chat-welcome-icon"><i data-lucide="bot"></i></div>
      <h2>¿Qué deseas saber?</h2>
      <p>Selecciona un documento analizado y realiza una pregunta.</p>
    </div>`;

  refreshIcons();
}

/* ==========================================================
   CUESTIONARIO
   ========================================================== */

function buildQuizQuestions(doc, amount) {
  const sentences = splitSentences(doc.text)
    .filter(sentence => contentWords(sentence).length >= 7 && sentence.length < 260);

  if (sentences.length < 3) return [];

  const uniqueSentences = [...new Set(sentences)];
  const shuffled = [...uniqueSentences].sort(() => Math.random() - 0.5);
  const questions = [];

  for (let i = 0; i < Math.min(amount, shuffled.length); i++) {
    const correct = shuffled[i];
    const distractors = shuffled
      .filter(sentence => sentence !== correct)
      .sort(() => Math.random() - 0.5)
      .slice(0, 3);

    const options = [correct, ...distractors].sort(() => Math.random() - 0.5);

    questions.push({
      prompt: "¿Cuál de las siguientes afirmaciones aparece en el documento?",
      correct,
      options
    });
  }

  return questions;
}

function updateQuizHint() {
  const doc = getActiveDocument();

  $("#quizHint").textContent = doc
    ? `Documento activo: ${doc.name}`
    : "Primero debes analizar un documento.";
}

function startQuiz() {
  const doc = getActiveDocument();

  if (!doc) return toast("Primero analiza un documento.", "error");

  const questions = buildQuizQuestions(doc, Number($("#quizCount").value));

  if (!questions.length) {
    return toast("El documento no tiene suficiente contenido para crear preguntas.", "error");
  }

  state.quiz = { questions, index: 0, score: 0, answered: false };

  $("#quizIntro").classList.add("hidden");
  $("#quizResults").classList.add("hidden");
  $("#quizGame").classList.remove("hidden");

  renderQuizQuestion();
}

function renderQuizQuestion() {
  const quiz = state.quiz;
  if (!quiz) return;

  const current = quiz.questions[quiz.index];

  $("#quizProgressLabel").textContent = `Pregunta ${quiz.index + 1} de ${quiz.questions.length}`;
  $("#quizScoreLabel").textContent = `${quiz.score} puntos`;
  $("#quizProgressFill").style.width = `${quiz.index / quiz.questions.length * 100}%`;
  $("#quizQuestion").textContent = current.prompt;

  $("#quizOptions").innerHTML = current.options.map((option, index) => `
    <button class="quiz-option" data-answer="${index}">${String.fromCharCode(65 + index)}. ${escapeHTML(option)}</button>
  `).join("");

  $("#quizFeedback").classList.add("hidden");
  $("#nextQuestionBtn").classList.add("hidden");
  quiz.answered = false;

  refreshIcons();
}

function answerQuiz(index) {
  const quiz = state.quiz;
  if (!quiz || quiz.answered) return;

  const current = quiz.questions[quiz.index];
  const selected = current.options[index];
  const correct = selected === current.correct;

  quiz.answered = true;
  if (correct) quiz.score++;

  $$(".quiz-option").forEach((button, i) => {
    button.disabled = true;

    if (current.options[i] === current.correct) {
      button.classList.add("correct");
    } else if (i === index) {
      button.classList.add("incorrect");
    }
  });

  const feedback = $("#quizFeedback");
  feedback.classList.remove("hidden");
  feedback.textContent = correct
    ? "¡Correcto! La afirmación aparece en el documento."
    : `Respuesta incorrecta. La afirmación correcta es: ${current.correct}`;

  $("#quizScoreLabel").textContent = `${quiz.score} puntos`;
  $("#nextQuestionBtn").classList.remove("hidden");
  $("#nextQuestionBtn").textContent = quiz.index === quiz.questions.length - 1
    ? "Ver resultados"
    : "Siguiente pregunta";
}

function nextQuizQuestion() {
  const quiz = state.quiz;
  if (!quiz || !quiz.answered) return;

  quiz.index++;

  if (quiz.index >= quiz.questions.length) {
    finishQuiz();
  } else {
    renderQuizQuestion();
  }
}

function finishQuiz() {
  const quiz = state.quiz;
  const percentage = Math.round(quiz.score / quiz.questions.length * 100);

  state.quizzes++;
  state.bestQuiz = Math.max(state.bestQuiz, percentage);
  saveState();

  $("#quizGame").classList.add("hidden");
  $("#quizResults").classList.remove("hidden");

  $("#quizFinalScore").textContent = `${percentage}%`;
  $("#quizResultMessage").textContent =
    percentage >= 80 ? "¡Excelente trabajo! Has comprendido muy bien el contenido." :
    percentage >= 50 ? "Buen esfuerzo. Sigue repasando el documento." :
    "Puedes volver a revisar el documento e intentarlo nuevamente.";

  renderHome();
}

function resetQuiz() {
  state.quiz = null;
  $("#quizResults").classList.add("hidden");
  $("#quizGame").classList.add("hidden");
  $("#quizIntro").classList.remove("hidden");
  updateQuizHint();
}

/* ==========================================================
   COMPARACIÓN DE DOCUMENTOS
   ========================================================== */

function renderCompareOptions() {
  const options = state.documents.map(doc =>
    `<option value="${doc.id}">${escapeHTML(doc.name)}</option>`
  ).join("");

  $("#compareA").innerHTML = `<option value="">Selecciona un documento</option>${options}`;
  $("#compareB").innerHTML = `<option value="">Selecciona un documento</option>${options}`;

  $("#compareEmpty").classList.toggle("hidden", state.documents.length >= 2);
}

function compareDocuments() {
  const a = state.documents.find(doc => doc.id === $("#compareA").value);
  const b = state.documents.find(doc => doc.id === $("#compareB").value);

  if (!a || !b) return toast("Selecciona los dos documentos.", "error");
  if (a.id === b.id) return toast("Selecciona dos documentos diferentes.", "error");

  const wordsA = new Set(contentWords(a.text));
  const wordsB = new Set(contentWords(b.text));

  let common = 0;
  wordsA.forEach(word => {
    if (wordsB.has(word)) common++;
  });

  const union = new Set([...wordsA, ...wordsB]).size;
  const similarity = union ? Math.round(common / union * 100) : 0;

  const onlyA = [...wordsA].filter(word => !wordsB.has(word)).slice(0, 20);
  const onlyB = [...wordsB].filter(word => !wordsA.has(word)).slice(0, 20);
  const shared = [...wordsA].filter(word => wordsB.has(word)).slice(0, 25);

  $("#compareResults").innerHTML = `
    <span class="eyebrow">RESULTADO COMPARATIVO</span>
    <h3>${escapeHTML(a.name)} <span style="color:var(--muted)">vs.</span> ${escapeHTML(b.name)}</h3>
    <div class="compare-score">${similarity}%</div>
    <p style="color:var(--muted);font-size:12px">Similitud léxica aproximada mediante coincidencia de vocabulario.</p>
    <div class="result-metrics">
      <div class="metric"><span>Palabras compartidas</span><strong>${common}</strong></div>
      <div class="metric"><span>Palabras exclusivas A</span><strong>${wordsA.size - common}</strong></div>
      <div class="metric"><span>Palabras exclusivas B</span><strong>${wordsB.size - common}</strong></div>
    </div>
    <h3>Conceptos en común</h3>
    <div class="keyword-list">${shared.map(word => `<span class="keyword">${escapeHTML(word)}</span>`).join("") || "Sin coincidencias"}</div>
    <h3 style="margin-top:24px">Conceptos exclusivos del documento A</h3>
    <div class="keyword-list">${onlyA.map(word => `<span class="keyword">${escapeHTML(word)}</span>`).join("") || "Ninguno"}</div>
    <h3 style="margin-top:24px">Conceptos exclusivos del documento B</h3>
    <div class="keyword-list">${onlyB.map(word => `<span class="keyword">${escapeHTML(word)}</span>`).join("") || "Ninguno"}</div>
  `;

  $("#compareResults").classList.remove("hidden");
}

/* ==========================================================
   TEMA
   ========================================================== */

function applyTheme(theme) {
  const selected = theme === "light" ? "light" : "dark";

  document.documentElement.dataset.theme = selected;
  state.settings.theme = selected;

  const selector = $("#themeSelect");
  if (selector) selector.value = selected;
}

function toggleTheme() {
  const next = state.settings.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  saveSettings();
}

/* ==========================================================
   LIMPIEZA DE DATOS
   ========================================================== */

function clearAllData() {
  state.documents = [];
  state.activeId = null;
  state.questions = 0;
  state.quizzes = 0;
  state.bestQuiz = 0;
  state.chat = [];
  state.currentReport = null;
  state.quiz = null;

  localStorage.removeItem(STORAGE_KEY);

  $("#modalBackdrop").classList.add("hidden");
  $("#resultsContainer").classList.add("hidden");

  renderHome();
  renderLibrary();
  renderHistory();
  renderCompareOptions();
  renderChatDocument();
  resetQuiz();

  toast("Se eliminaron los datos locales.");
}

/* ==========================================================
   EVENTOS
   ========================================================== */

function bindEvents() {
  // Navegación
  $$(".nav-link").forEach(button => {
    button.addEventListener("click", () => navigate(button.dataset.view));
  });

  $$("[data-go]").forEach(button => {
    button.addEventListener("click", () => navigate(button.dataset.go));
  });

  // Menú móvil
  $("#menuBtn").addEventListener("click", () => {
    $("#sidebar").classList.toggle("open");
    $("#sidebarOverlay").classList.toggle("show");
  });

  $("#sidebarOverlay").addEventListener("click", () => {
    $("#sidebar").classList.remove("open");
    $("#sidebarOverlay").classList.remove("show");
  });

  // Tema
  $("#themeBtn").addEventListener("click", toggleTheme);

  $("#themeSelect").addEventListener("change", event => {
    applyTheme(event.target.value);
    saveSettings();
  });

  // Archivos
  $("#browseBtn").addEventListener("click", () => $("#fileInput").click());

  $("#dropzone").addEventListener("click", event => {
    if (event.target.closest("button")) return;
    $("#fileInput").click();
  });

  $("#dropzone").addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      $("#fileInput").click();
    }
  });

  $("#fileInput").addEventListener("change", event => {
    selectFile(event.target.files[0]);
  });

  $("#removeFileBtn").addEventListener("click", removeSelectedFile);
  $("#analyzeBtn").addEventListener("click", startAnalysis);
  $("#exportReportBtn").addEventListener("click", exportReport);

  // Arrastrar y soltar
  const dropzone = $("#dropzone");

  ["dragenter", "dragover"].forEach(type => {
    dropzone.addEventListener(type, event => {
      event.preventDefault();
      dropzone.classList.add("dragover");
    });
  });

  ["dragleave", "drop"].forEach(type => {
    dropzone.addEventListener(type, event => {
      event.preventDefault();
      dropzone.classList.remove("dragover");
    });
  });

  dropzone.addEventListener("drop", event => {
    selectFile(event.dataTransfer.files[0]);
  });

  // Biblioteca e historial
  $("#librarySearch").addEventListener("input", renderLibrary);
  $("#libraryFilter").addEventListener("change", renderLibrary);
  $("#historySearch").addEventListener("input", renderHistory);
  $("#exportHistoryBtn").addEventListener("click", exportHistory);

  // Acciones sobre documentos
  document.addEventListener("click", event => {
    const openButton = event.target.closest("[data-open-doc]");
    const deleteButton = event.target.closest("[data-delete-doc]");

    if (openButton) openDocument(openButton.dataset.openDoc);
    if (deleteButton) deleteDocument(deleteButton.dataset.deleteDoc);
  });

  // Chat
  $("#chatForm").addEventListener("submit", event => {
    event.preventDefault();

    const input = $("#chatInput");
    const question = input.value.trim();

    if (!question) return;

    input.value = "";
    sendQuestion(question);
  });

  $$("[data-prompt]").forEach(button => {
    button.addEventListener("click", () => sendQuestion(button.dataset.prompt));
  });

  $("#clearChatBtn").addEventListener("click", clearChat);

  $("#chatInput").addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#chatForm").requestSubmit();
    }
  });

  // Cuestionario
  $("#startQuizBtn").addEventListener("click", startQuiz);
  $("#nextQuestionBtn").addEventListener("click", nextQuizQuestion);
  $("#retryQuizBtn").addEventListener("click", resetQuiz);

  $("#quizOptions").addEventListener("click", event => {
    const button = event.target.closest("[data-answer]");
    if (button) answerQuiz(Number(button.dataset.answer));
  });

  // Comparación
  $("#compareBtn").addEventListener("click", compareDocuments);

  // Eliminar datos
  $("#clearDataBtn").addEventListener("click", () => {
    $("#modalBackdrop").classList.remove("hidden");
  });

  $("#cancelClear").addEventListener("click", () => {
    $("#modalBackdrop").classList.add("hidden");
  });

  $("#confirmClear").addEventListener("click", clearAllData);

  $("#modalBackdrop").addEventListener("click", event => {
    if (event.target.id === "modalBackdrop") {
      $("#modalBackdrop").classList.add("hidden");
    }
  });
}

/* ==========================================================
   INICIALIZACIÓN
   ========================================================== */

function initializeApp() {
  loadState();
  bindEvents();

  renderHome();
  renderLibrary();
  renderHistory();
  renderCompareOptions();
  renderChatDocument();
  updateQuizHint();
  updateStorage();

  const initialPage = location.hash.replace("#", "");
  navigate(pageNames[initialPage] ? initialPage : "home");

  refreshIcons();
}

document.addEventListener("DOMContentLoaded", initializeApp);