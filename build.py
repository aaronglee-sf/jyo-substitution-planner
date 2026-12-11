"""Builds index.html by inlining src/engine.js into src/ui.html. Run: python3 build.py"""
from pathlib import Path
root = Path(__file__).parent
ui = (root / "src/ui.html").read_text()
engine = (root / "src/engine.js").read_text()
(root / "index.html").write_text(ui.replace("/*ENGINE*/", engine))
print("index.html built")
