/**
 * Medical Doc Reader – frontend logic
 *
 * Flow:
 *  1. User drops / selects a file  →  preview shown
 *  2. User clicks "Analyze"        →  POST /upload  →  store server filename
 *  3.                              →  POST /analyze →  render results
 */

(function () {
  "use strict";

  /* ── DOM refs ─────────────────────────────────────────────────── */
  const dropZone       = document.getElementById("dropZone");
  const fileInput      = document.getElementById("fileInput");
  const filePreview    = document.getElementById("filePreview");
  const fileName       = document.getElementById("fileName");
  const fileSize       = document.getElementById("fileSize");
  const removeFileBtn  = document.getElementById("removeFile");

  const queryInput     = document.getElementById("queryInput");
  const chips          = document.querySelectorAll(".chip");

  const uploadProgress = document.getElementById("uploadProgress");
  const progressFill   = document.getElementById("progressFill");
  const progressLabel  = document.getElementById("progressLabel");

  const analyzeBtn     = document.getElementById("analyzeBtn");
  const clearBtn       = document.getElementById("clearBtn");
  const btnText        = analyzeBtn.querySelector(".btn-text");
  const btnSpinner     = analyzeBtn.querySelector(".btn-spinner");
  const errorBanner    = document.getElementById("errorBanner");

  const resultsPlaceholder = document.getElementById("resultsPlaceholder");
  const resultsSkeleton    = document.getElementById("resultsSkeleton");
  const resultsContent     = document.getElementById("resultsContent");
  const downloadBtn        = document.getElementById("downloadBtn");

  /* ── State ────────────────────────────────────────────────────── */
  let selectedFile    = null;   // File object chosen by user
  let uploadedName    = null;   // Server-side unique filename after /upload
  let outputFilename  = null;   // Filename returned by /analyze for download

  /* ─────────────────────────────────────────────────────────────── */
  /* Drag-and-drop & file selection                                  */
  /* ─────────────────────────────────────────────────────────────── */

  dropZone.addEventListener("click", () => fileInput.click());
  dropZone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); }
  });

  dropZone.addEventListener("dragenter", (e) => { e.preventDefault(); dropZone.classList.add("drag-over"); });
  dropZone.addEventListener("dragover",  (e) => { e.preventDefault(); dropZone.classList.add("drag-over"); });
  dropZone.addEventListener("dragleave", ()  => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    const file = e.dataTransfer.files[0];
    if (file) setFile(file);
  });

  fileInput.addEventListener("change", () => {
    if (fileInput.files[0]) setFile(fileInput.files[0]);
  });

  removeFileBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    resetFile();
  });

  /* ─────────────────────────────────────────────────────────────── */
  /* Quick-prompt chips                                              */
  /* ─────────────────────────────────────────────────────────────── */

  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      chips.forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      queryInput.value = chip.dataset.prompt;
    });
  });

  /* ─────────────────────────────────────────────────────────────── */
  /* Analyze & Clear buttons                                         */
  /* ─────────────────────────────────────────────────────────────── */

  analyzeBtn.addEventListener("click", handleAnalyze);
  clearBtn.addEventListener("click", resetAll);

  /* ─────────────────────────────────────────────────────────────── */
  /* Download button                                                 */
  /* ─────────────────────────────────────────────────────────────── */

  downloadBtn.addEventListener("click", () => {
    if (outputFilename) {
      window.location.href = `/download/${encodeURIComponent(outputFilename)}`;
    }
  });

  /* ─────────────────────────────────────────────────────────────── */
  /* Core handlers                                                   */
  /* ─────────────────────────────────────────────────────────────── */

  function setFile(file) {
    const allowedTypes = [
      "application/pdf",
      "image/png", "image/jpeg", "image/bmp",
      "image/tiff", "image/webp",
    ];
    const allowedExts = /\.(pdf|png|jpe?g|bmp|tiff?|webp)$/i;

    if (!allowedTypes.includes(file.type) || !allowedExts.test(file.name)) {
      showError("Unsupported file type. Please upload a PDF or image file.");
      return;
    }
    if (file.size > 16 * 1024 * 1024) {
      showError("File is too large. Maximum size is 16 MB.");
      return;
    }

    selectedFile = file;
    uploadedName = null;  // reset any prior upload

    fileName.textContent = file.name;
    fileSize.textContent = formatBytes(file.size);
    filePreview.classList.remove("hidden");
    analyzeBtn.disabled = false;
    hideError();
    resetResults();
  }

  function resetFile() {
    selectedFile = null;
    uploadedName = null;
    fileInput.value = "";
    filePreview.classList.add("hidden");
    analyzeBtn.disabled = true;
  }

  function resetAll() {
    resetFile();
    queryInput.value = "";
    chips.forEach((c) => c.classList.remove("active"));
    hideError();
    resetResults();
    hideProgress();
  }

  async function handleAnalyze() {
    if (!selectedFile) { showError("Please select a file first."); return; }
    hideError();
    setAnalyzing(true);
    resetResults();

    try {
      /* Step 1 – Upload */
      showProgress("Uploading…", 10);
      uploadedName = await uploadFile(selectedFile);
      showProgress("Analyzing…", 50);

      /* Step 2 – Analyze */
      showSkeleton();
      const query = queryInput.value.trim();
      const analysis = await analyzeDocument(uploadedName, query);
      showProgress("Done", 100);

      setTimeout(() => hideProgress(), 700);

      renderResults(analysis.analysis, analysis.output_file);
    } catch (err) {
      hideProgress();
      hideSkeleton();
      showError(err.message || "An unexpected error occurred.");
    } finally {
      setAnalyzing(false);
    }
  }

  /* ─────────────────────────────────────────────────────────────── */
  /* API calls                                                       */
  /* ─────────────────────────────────────────────────────────────── */

  async function uploadFile(file) {
    const formData = new FormData();
    formData.append("file", file);

    const res = await fetch("/upload", { method: "POST", body: formData });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || "Upload failed.");
    return data.filename;
  }

  async function analyzeDocument(filename, query) {
    const res = await fetch("/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename, query }),
    });
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || "Analysis failed.");
    return data;
  }

  /* ─────────────────────────────────────────────────────────────── */
  /* UI helpers                                                      */
  /* ─────────────────────────────────────────────────────────────── */

  function setAnalyzing(active) {
    analyzeBtn.disabled = active;
    btnText.classList.toggle("hidden", active);
    btnSpinner.classList.toggle("hidden", !active);
  }

  function showProgress(label, pct) {
    uploadProgress.classList.remove("hidden");
    progressFill.style.width = `${pct}%`;
    progressLabel.textContent = label;
  }

  function hideProgress() {
    uploadProgress.classList.add("hidden");
    progressFill.style.width = "0%";
  }

  function showError(msg) {
    errorBanner.textContent = msg;
    errorBanner.classList.remove("hidden");
  }

  function hideError() {
    errorBanner.classList.add("hidden");
    errorBanner.textContent = "";
  }

  function showSkeleton() {
    resultsPlaceholder.classList.add("hidden");
    resultsSkeleton.classList.remove("hidden");
    resultsContent.classList.add("hidden");
  }

  function hideSkeleton() {
    resultsSkeleton.classList.add("hidden");
  }

  function resetResults() {
    resultsSkeleton.classList.add("hidden");
    resultsContent.classList.add("hidden");
    resultsContent.innerHTML = "";
    resultsPlaceholder.classList.remove("hidden");
    downloadBtn.classList.add("hidden");
    outputFilename = null;
  }

  function renderResults(text, outFile) {
    hideSkeleton();
    resultsPlaceholder.classList.add("hidden");
    resultsContent.innerHTML = markdownToHtml(text);
    resultsContent.classList.remove("hidden");

    if (outFile) {
      outputFilename = outFile;
      downloadBtn.classList.remove("hidden");
    }
  }

  /* ─────────────────────────────────────────────────────────────── */
  /* Minimal markdown → HTML renderer                               */
  /* (handles headings, bold, bullet lists, newlines)               */
  /* ─────────────────────────────────────────────────────────────── */

  function markdownToHtml(text) {
    if (!text) return "";

    // Escape HTML entities first
    let html = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

    // ### heading → <h3>
    html = html.replace(/^###\s+(.+)$/gm, "<h3>$1</h3>");
    // ## heading → <h3>
    html = html.replace(/^##\s+(.+)$/gm, "<h3>$1</h3>");
    // # heading → <h3>
    html = html.replace(/^#\s+(.+)$/gm, "<h3>$1</h3>");

    // **bold** → <strong>
    html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

    // bullet lists (* item or - item) → group consecutive items in one <ul>
    const lines = html.split("\n");
    const processedLines = [];
    let inList = false;
    for (const line of lines) {
      const listMatch = line.match(/^[\*\-]\s+(.+)$/);
      if (listMatch) {
        if (!inList) { processedLines.push("<ul>"); inList = true; }
        processedLines.push(`<li>${listMatch[1]}</li>`);
      } else {
        if (inList) { processedLines.push("</ul>"); inList = false; }
        processedLines.push(line);
      }
    }
    if (inList) processedLines.push("</ul>");
    html = processedLines.join("\n");

    // Paragraphs: blank line → </p><p>
    html = "<p>" + html.replace(/\n{2,}/g, "</p><p>") + "</p>";

    // Single newlines → <br> (outside block elements)
    html = html.replace(/([^>])\n([^<])/g, "$1<br/>$2");

    return html;
  }

  /* ─────────────────────────────────────────────────────────────── */
  /* Utilities                                                       */
  /* ─────────────────────────────────────────────────────────────── */

  function formatBytes(bytes) {
    if (bytes < 1024)       return `${bytes} B`;
    if (bytes < 1048576)    return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }
})();
