import os
import json
import uuid

from flask import Flask, render_template, request, jsonify, send_from_directory
from werkzeug.utils import secure_filename
from dotenv import load_dotenv
import google.generativeai as genai
import PyPDF2
from PIL import Image

load_dotenv()

app = Flask(__name__)

UPLOAD_FOLDER = os.path.join(os.path.dirname(__file__), "uploads")
OUTPUT_FOLDER = os.path.join(os.path.dirname(__file__), "outputs")
MAX_CONTENT_LENGTH = 16 * 1024 * 1024  # 16 MB

app.config["UPLOAD_FOLDER"] = UPLOAD_FOLDER
app.config["OUTPUT_FOLDER"] = OUTPUT_FOLDER
app.config["MAX_CONTENT_LENGTH"] = MAX_CONTENT_LENGTH

os.makedirs(UPLOAD_FOLDER, exist_ok=True)
os.makedirs(OUTPUT_FOLDER, exist_ok=True)

ALLOWED_EXTENSIONS = {"pdf", "png", "jpg", "jpeg", "bmp", "tiff", "webp"}

_gemini_configured = False


def _configure_gemini():
    global _gemini_configured
    if not _gemini_configured:
        api_key = os.getenv("GEMINI_API_KEY", "")
        if not api_key:
            raise ValueError(
                "GEMINI_API_KEY is not set. Add it to your .env file."
            )
        genai.configure(api_key=api_key)
        _gemini_configured = True


def allowed_file(filename: str) -> bool:
    return (
        "." in filename
        and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS
    )


def safe_join_upload(filename: str) -> str:
    """Return a safe absolute path inside the upload folder."""
    safe_name = secure_filename(filename)
    real_upload = os.path.realpath(UPLOAD_FOLDER)
    abs_path = os.path.realpath(os.path.join(real_upload, safe_name))
    if os.path.commonpath([abs_path, real_upload]) != real_upload:
        raise ValueError("Invalid filename – path traversal detected.")
    return abs_path


def extract_pdf_text(filepath: str) -> str:
    """Extract all text from a PDF file."""
    text_parts = []
    with open(filepath, "rb") as fh:
        reader = PyPDF2.PdfReader(fh)
        for page in reader.pages:
            page_text = page.extract_text()
            if page_text:
                text_parts.append(page_text)
    return "\n".join(text_parts)


def analyze_with_gemini(filepath: str, query: str) -> str:
    """Send the document to Gemini and return the analysis text."""
    _configure_gemini()

    ext = filepath.rsplit(".", 1)[-1].lower()

    if ext == "pdf":
        doc_text = extract_pdf_text(filepath)
        if not doc_text.strip():
            return (
                "Could not extract text from this PDF. "
                "It may be a scanned image-based PDF. "
                "Please upload the page as an image (PNG/JPG) instead."
            )
        model = genai.GenerativeModel("gemini-1.5-flash")
        prompt = (
            f"{query}\n\n"
            "--- BEGIN MEDICAL DOCUMENT ---\n"
            f"{doc_text}\n"
            "--- END MEDICAL DOCUMENT ---"
        )
        response = model.generate_content(prompt)
    else:
        img = Image.open(filepath)
        model = genai.GenerativeModel("gemini-1.5-flash")
        response = model.generate_content([query, img])

    return response.text


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/upload", methods=["POST"])
def upload_file():
    if "file" not in request.files:
        return jsonify({"error": "No file part in the request."}), 400

    file = request.files["file"]
    if not file or file.filename == "":
        return jsonify({"error": "No file selected."}), 400

    if not allowed_file(file.filename):
        return jsonify(
            {
                "error": (
                    "Unsupported file type. "
                    "Please upload a PDF or image file (PNG, JPG, BMP, TIFF, WEBP)."
                )
            }
        ), 400

    original_name = secure_filename(file.filename)
    name, ext = os.path.splitext(original_name)
    unique_name = f"{name}_{uuid.uuid4().hex[:8]}{ext}"
    save_path = os.path.join(UPLOAD_FOLDER, unique_name)
    file.save(save_path)

    return jsonify({"success": True, "filename": unique_name, "original": original_name})


@app.route("/analyze", methods=["POST"])
def analyze():
    data = request.get_json(silent=True) or {}
    filename = data.get("filename", "").strip()
    query = data.get("query", "").strip()

    if not filename:
        return jsonify({"error": "filename is required."}), 400

    if not query:
        query = (
            "You are a helpful medical assistant. "
            "Analyze this medical document and provide:\n"
            "1. A brief summary\n"
            "2. Key findings or diagnoses\n"
            "3. Medications or treatments mentioned\n"
            "4. Any abnormal test results\n"
            "5. Recommended follow-up actions (if any)\n"
            "Use clear, plain language that a patient can understand."
        )

    try:
        filepath = safe_join_upload(filename)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not os.path.exists(filepath):
        return jsonify({"error": "File not found. Please upload it again."}), 404

    try:
        analysis = analyze_with_gemini(filepath, query)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 500
    except Exception as exc:
        return jsonify({"error": f"Analysis failed: {exc}"}), 500

    # Persist the analysis result
    output_name = f"{os.path.splitext(filename)[0]}_analysis.txt"
    output_path = os.path.join(OUTPUT_FOLDER, output_name)
    with open(output_path, "w", encoding="utf-8") as fh:
        fh.write(analysis)

    return jsonify({"success": True, "analysis": analysis, "output_file": output_name})


@app.route("/download/<path:filename>")
def download_output(filename):
    safe_name = secure_filename(filename)
    return send_from_directory(OUTPUT_FOLDER, safe_name, as_attachment=True)


if __name__ == "__main__":
    debug = os.getenv("FLASK_DEBUG", "0").strip() in ("1", "true", "True", "yes")
    app.run(debug=debug)
