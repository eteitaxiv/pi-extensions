#!/bin/sh
# Creates the e2e test fixtures under /tmp — fully self-contained.
# Usage: ./tests/make-fixtures.sh
#
# Generates a synthetic Turkish scan (rendered via headless Chromium,
# wrapped into an image-only PDF), a header/footer PDF, and digital
# fixtures. No external scanned document is needed.

set -e
OUT="${FIXTURE_DIR:-/tmp}"

# ---------- 1. scan source: HTML with Turkish text, a table, an image ----------
python3 - "$OUT" <<'EOF'
import base64, struct, sys, zlib
out = sys.argv[1]

# small photo-like PNG (gradient + noise) to embed in the scan
W, H = 260, 180
rows = bytearray()
for y in range(H):
    rows.append(0)  # filter: none
    for x in range(W):
        r = (x * 255) // W
        g = (y * 255) // H
        b = ((x + y) * 127) // (W + H)
        rows += bytes((r, g, b))
def chunk(tag, data):
    c = struct.pack(">I", len(data)) + tag + data
    return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
png = (b"\x89PNG\r\n\x1a\n"
       + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0))
       + chunk(b"IDAT", zlib.compress(bytes(rows), 9))
       + chunk(b"IEND", b""))
img_b64 = base64.b64encode(png).decode()
open(f"{out}/fixture-img.png", "wb").write(png)

html = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body {{ font-family: 'DejaVu Sans', sans-serif; margin: 60px; background: #fff; color: #000; width: 1155px; }}
h1 {{ font-size: 34px; }}
p {{ font-size: 18px; line-height: 1.5; }}
table {{ border-collapse: collapse; font-size: 16px; margin-top: 20px; }}
td, th {{ border: 1px solid #333; padding: 6px 14px; }}
img {{ margin-top: 20px; }}
</style></head><body>
<h1>TEDARİK SÖZLEŞMESİ TEST</h1>
<p>Bu belge taraflar arasında gizlilik ve tedarik sözleşmesidir. İstanbul Büyükşehir Belediyesi, Atatürk Mah. No:7.</p>
<p>Türkiye Cumhuriyeti adına noter onaylıdır. Sözleşme No: 2026/123.</p>
<table><tr><th>Taraf</th><th>Rol</th><th>Ülke</th></tr>
<tr><td>AŞ Şirketi</td><td>Tedarikçi</td><td>Türkiye</td></tr>
<tr><td>B Ltd. Şti.</td><td>Alıcı</td><td>Almanya</td></tr></table>
<img src="data:image/png;base64,{img_b64}" width="260" height="180">
<p>Page 1 content ends here.</p>
</body></html>"""
open(f"{out}/scan.html", "w").write(html)
EOF

# ---------- 2. render -> scan.png / ocrpage-1.png ----------
chromium --headless=new --disable-gpu --no-sandbox --hide-scrollbars \
  --window-size=1275,1650 --screenshot="$OUT/scan.png" "file://$OUT/scan.html" >/dev/null 2>&1
cp "$OUT/scan.png" "$OUT/ocrpage-1.png"

# ---------- 3. image-only PDF (scan.pdf), 2-page variant (scan2.pdf) ----------
ffmpeg -y -loglevel error -i "$OUT/scan.png" -q:v 2 "$OUT/scan.jpg"
python3 - "$OUT" <<'EOF'
import sys
out = sys.argv[1]
jpg = open(f"{out}/scan.jpg", "rb").read()
# parse JPEG SOF0 for dimensions
i = 2
while i < len(jpg):
    if jpg[i] != 0xFF: i += 1; continue
    marker = jpg[i+1]
    if marker in (0xC0, 0xC1, 0xC2):
        h = int.from_bytes(jpg[i+5:i+7], "big")
        w = int.from_bytes(jpg[i+7:i+9], "big")
        break
    seglen = int.from_bytes(jpg[i+2:i+4], "big")
    i += 2 + seglen
content = b"q 612 0 0 792 0 0 cm /Im1 Do Q"
objs = [
    b"<< /Type /Catalog /Pages 2 0 R >>",
    b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >>",
    b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream",
    b"<< /Type /XObject /Subtype /Image /Width " + str(w).encode() + b" /Height " + str(h).encode()
    + b" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + str(len(jpg)).encode()
    + b" >>\nstream\n" + jpg + b"\nendstream",
]
pdf = bytearray(b"%PDF-1.4\n")
offsets = []
for n, o in enumerate(objs, 1):
    offsets.append(len(pdf))
    pdf += f"{n} 0 obj ".encode() + o + b" endobj\n"
xref = len(pdf)
pdf += b"xref\n0 " + str(len(objs)+1).encode() + b"\n0000000000 65535 f \n"
for off in offsets:
    pdf += f"{off:010d} 00000 n \n".encode()
pdf += b"trailer << /Size " + str(len(objs)+1).encode() + b" /Root 1 0 R >>\nstartxref\n" + str(xref).encode() + b"\n%%EOF\n"
open(f"{out}/scan.pdf", "wb").write(bytes(pdf))
EOF
pdfunite "$OUT/scan.pdf" "$OUT/scan.pdf" "$OUT/scan2.pdf"

# ---------- 4. header/footer PDF (digital, for extract_header/footer) ----------
python3 - "$OUT" <<'EOF'
import sys
out = sys.argv[1]
content = (b"BT /F1 10 Tf 50 780 Td (HEADER TEST LINE) Tj ET\n"
           b"BT /F1 12 Tf 50 700 Td (Body content with Turkish: TEDARIK SOZLESMESI) Tj ET\n"
           b"BT /F1 8 Tf 50 30 Td (footer page 1) Tj ET")
objs = [
    b"<< /Type /Catalog /Pages 2 0 R >>",
    b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>",
    b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream",
]
pdf = bytearray(b"%PDF-1.4\n")
offsets = []
for n, o in enumerate(objs, 1):
    offsets.append(len(pdf))
    pdf += f"{n} 0 obj ".encode() + o + b" endobj\n"
xref = len(pdf)
pdf += b"xref\n0 " + str(len(objs)+1).encode() + b"\n0000000000 65535 f \n"
for off in offsets:
    pdf += f"{off:010d} 00000 n \n".encode()
pdf += b"trailer << /Size " + str(len(objs)+1).encode() + b" /Root 1 0 R >>\nstartxref\n" + str(xref).encode() + b"\n%%EOF\n"
open(f"{out}/hdrfooter.pdf", "wb").write(bytes(pdf))
EOF

# ---------- 5. digital.pdf ----------
python3 - <<'EOF'
objs = [
    b"<< /Type /Catalog /Pages 2 0 R >>",
    b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
]
content = b"BT /F1 12 Tf 72 720 Td (Hello digital world, this PDF has a real text layer.) Tj ET"
objs.append(b"<< /Length " + str(len(content)).encode() + b" >>\nstream\n" + content + b"\nendstream")
objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
out = bytearray(b"%PDF-1.4\n")
offsets = []
for i, o in enumerate(objs, 1):
    offsets.append(len(out))
    out += f"{i} 0 obj ".encode() + o + b" endobj\n"
xref = len(out)
out += b"xref\n0 " + str(len(objs)+1).encode() + b"\n0000000000 65535 f \n"
for off in offsets:
    out += f"{off:010d} 00000 n \n".encode()
out += b"trailer << /Size " + str(len(objs)+1).encode() + b" /Root 1 0 R >>\nstartxref\n" + str(xref).encode() + b"\n%%EOF\n"
import os
os.environ.get("FIXTURE_DIR")
d = os.environ.get("FIXTURE_DIR", "/tmp")
open(f"{d}/digital.pdf", "wb").write(bytes(out))
EOF

# ---------- 6. docx / html / txt ----------
python3 - "$OUT" <<'EOF'
import sys, zipfile
out = sys.argv[1]
doc = '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>This is a digital DOCX contract draft with Turkish words: sözleşme, hüküm, taraflar.</w:t></w:r></w:p></w:body></w:document>'
ct = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
with zipfile.ZipFile(f'{out}/test.docx', 'w') as z:
    z.writestr('[Content_Types].xml', ct)
    z.writestr('_rels/.rels', rels)
    z.writestr('word/document.xml', doc)
EOF
printf '<html><body><h1>Digital HTML Note</h1><p>Taraflar arasında gizlilik sözleşmesi.</p></body></html>' > "$OUT/test.html"
printf 'Plain text file with Turkish: vekaletname, noter.\n' > "$OUT/test.txt"

echo "fixtures ready in $OUT"
