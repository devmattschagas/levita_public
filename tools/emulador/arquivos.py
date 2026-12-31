"""Gera arquivos de exemplo para importar no emulador: um PPTX com imagem de
fundo e um PDF de letra. Uso: python3 arquivos.py <pasta-de-saida>"""
import sys
from pathlib import Path

from fpdf import FPDF
from PIL import Image, ImageDraw
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.util import Inches, Pt

saida = Path(sys.argv[1])
saida.mkdir(parents=True, exist_ok=True)

LETRA = [
    ("Grande é o Senhor", ""),
    ("Grande é o Senhor", "Grande é o Senhor e mui digno de louvor\nNa cidade do nosso Deus"),
    ("", "Seu santo monte, alegria de toda a terra\nGrande é o Senhor"),
    ("", "Em quem nós temos a vitória\nE que nos ajuda contra o inimigo"),
    ("", "Por isso diante d'Ele nos prostramos\nQueremos o Teu nome engrandecer"),
]

fundo = saida / "fundo.png"
img = Image.new("RGB", (1280, 720), (18, 32, 64))
desenho = ImageDraw.Draw(img)
for y in range(0, 720, 8):
    desenho.rectangle([0, y, 1280, y + 8], fill=(18 + y // 12, 32 + y // 20, 64 + y // 10))
img.save(fundo)

apresentacao = Presentation()
apresentacao.slide_width, apresentacao.slide_height = Inches(13.333), Inches(7.5)
for i, (titulo, texto) in enumerate(LETRA):
    slide = apresentacao.slides.add_slide(apresentacao.slide_layouts[6])
    if i in (0, 3):
        slide.shapes.add_picture(str(fundo), 0, 0, apresentacao.slide_width, apresentacao.slide_height)
    caixa = slide.shapes.add_textbox(Inches(0.8), Inches(1.5), Inches(11.7), Inches(4.5))
    quadro = caixa.text_frame
    quadro.word_wrap = True
    for j, linha in enumerate(filter(None, [titulo, *texto.split("\n")])):
        p = quadro.paragraphs[0] if j == 0 else quadro.add_paragraph()
        p.text = linha
        p.font.size = Pt(54 if i == 0 else 40)
        p.font.bold = i == 0
        p.font.color.rgb = RGBColor(255, 255, 255) if i in (0, 3) else RGBColor(20, 20, 20)
apresentacao.save(saida / "Grande e o Senhor.pptx")

pdf = FPDF(orientation="L", format="A4")
pdf.add_font("DejaVu", "", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
for titulo, texto in LETRA[1:]:
    pdf.add_page()
    pdf.set_font("DejaVu", size=30)
    pdf.multi_cell(0, 16, texto, align="C")
pdf.output(str(saida / "Grande e o Senhor.pdf"))
print("ok:", ", ".join(p.name for p in saida.iterdir()))
